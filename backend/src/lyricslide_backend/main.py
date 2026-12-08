"""FastAPI application entry point, CORS + PNA middleware, and API endpoints."""

from __future__ import annotations

import importlib.util
import inspect
import shutil
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from lyricslide_backend.audio import (
    AudioNotFoundError,
    AudioProcessingError,
    AudioStore,
    build_audio_file_response,
    cleanup_orphan_tmp_files,
)
from lyricslide_backend.config import Settings, get_settings
from lyricslide_backend.jobs import JobManager, JobNotFoundError
from lyricslide_backend.schemas import (
    AlignJobCreateResponse,
    AlignRequest,
    AudioUploadResponse,
    CamelModel,
    DeviceType,
    HealthResponse,
)


class JobCancelResponse(CamelModel):
    job_id: str
    status: str


def _append_vary_header(headers: MutableHeaders, value: str) -> None:
    existing = headers.get("vary")
    if not existing:
        headers["Vary"] = value
        return
    parts = [part.strip() for part in existing.split(",") if part.strip()]
    if value.lower() not in {part.lower() for part in parts}:
        parts.append(value)
        headers["Vary"] = ", ".join(parts)


class PrivateNetworkAccessMiddleware:
    """Pure ASGI middleware implementing Chrome Private Network Access (PNA).

    Adds `Access-Control-Allow-Private-Network: true` to CORS-approved preflight
    `OPTIONS` requests requesting PNA and to CORS-approved (or PNA-requested)
    normal responses so HTTPS frontends (e.g. Cloudflare Pages) can call the
    local backend at `http://127.0.0.1:8765`.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_headers = Headers(scope=scope)
        method = scope.get("method", "").upper()
        pna_requested = (
            request_headers.get("access-control-request-private-network", "").lower()
            == "true"
        )

        async def send_wrapper(message: Message) -> None:
            if message["type"] == "http.response.start":
                status = message.get("status", 200)
                headers = MutableHeaders(scope=message)
                has_cors_allow = "access-control-allow-origin" in headers

                if method == "OPTIONS":
                    if pna_requested and has_cors_allow and status < 400:
                        headers["Access-Control-Allow-Private-Network"] = "true"
                        _append_vary_header(
                            headers, "Access-Control-Request-Private-Network"
                        )
                    elif status >= 400 or not has_cors_allow:
                        if "access-control-allow-private-network" in headers:
                            del headers["access-control-allow-private-network"]
                elif has_cors_allow or (pna_requested and status < 400):
                    headers["Access-Control-Allow-Private-Network"] = "true"
                    if pna_requested:
                        _append_vary_header(
                            headers, "Access-Control-Request-Private-Network"
                        )

            await send(message)

        await self.app(scope, receive, send_wrapper)


def detect_device() -> tuple[DeviceType, str | None]:
    """Safely detect accelerator device (`cuda` -> `mps` -> `cpu`) without failing if torch is absent."""
    if importlib.util.find_spec("torch") is None:
        return "cpu", None
    try:
        import torch  # type: ignore[import-not-found]

        if torch.cuda.is_available():
            gpu_name = torch.cuda.get_device_name(0)
            return "cuda", gpu_name
        mps_backend = getattr(torch.backends, "mps", None)
        if mps_backend is not None and mps_backend.is_available():
            return "mps", "Apple Silicon (MPS)"
    except Exception:
        return "cpu", None
    return "cpu", None


def detect_cuda() -> tuple[DeviceType, str | None]:
    """Backward-compatible alias for `detect_device()`."""
    return detect_device()


def detect_ffmpeg() -> bool:
    """Return True if the `ffmpeg` binary is available in PATH."""
    return shutil.which("ffmpeg") is not None


def detect_demucs() -> bool:
    """Return True if the `demucs` Python package is importable."""
    return importlib.util.find_spec("demucs") is not None


def detect_available_engines() -> list[str]:
    """Return the list of installed alignment engine identifiers."""
    engines: list[str] = []
    if importlib.util.find_spec("stable_whisper") is not None:
        engines.append("stable-ts")
    if importlib.util.find_spec("ctc_forced_aligner") is not None:
        engines.append("ctc-forced-aligner")
    return engines


def create_app(
    settings: Settings | None = None,
    *,
    audio_store: AudioStore | None = None,
    job_manager: JobManager | None = None,
) -> FastAPI:
    """Create and configure the FastAPI application."""
    resolved_settings = settings or get_settings()
    resolved_audio_store = audio_store or AudioStore(resolved_settings.cache_dir)
    resolved_job_manager = job_manager or JobManager(
        resolved_audio_store,
        cancel_grace_seconds=resolved_settings.cancel_grace_seconds,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        cleanup_orphan_tmp_files(resolved_settings.cache_dir)
        if resolved_audio_store.cache_dir != resolved_settings.cache_dir:
            cleanup_orphan_tmp_files(resolved_audio_store.cache_dir)
        try:
            yield
        finally:
            await resolved_job_manager.shutdown()

    application = FastAPI(
        title=resolved_settings.app_name,
        version=resolved_settings.version,
        lifespan=lifespan,
    )
    application.state.settings = resolved_settings
    application.state.audio_store = resolved_audio_store
    application.state.job_manager = resolved_job_manager

    # Register CORSMiddleware first, then PrivateNetworkAccessMiddleware so PNA
    # wraps CORS and inspects CORS-approved response headers on the way out.
    cors_kwargs: dict[str, object] = {
        "allow_origins": resolved_settings.cors_allow_origins,
        "allow_origin_regex": resolved_settings.cors_allow_origin_regex,
        "allow_credentials": False,
        "allow_methods": ["*"],
        "allow_headers": ["*"],
    }
    if "allow_private_network" in inspect.signature(CORSMiddleware.__init__).parameters:
        cors_kwargs["allow_private_network"] = True

    application.add_middleware(CORSMiddleware, **cors_kwargs)
    application.add_middleware(PrivateNetworkAccessMiddleware)

    @application.get("/api/health", response_model=HealthResponse, tags=["system"])
    async def health() -> HealthResponse:
        device, gpu_name = detect_device()
        return HealthResponse(
            status="ok",
            version=resolved_settings.version,
            device=device,
            gpu_name=gpu_name,
            ffmpeg_available=detect_ffmpeg(),
            demucs_available=detect_demucs(),
            available_engines=detect_available_engines(),
        )

    @application.post(
        "/api/audio/upload",
        response_model=AudioUploadResponse,
        tags=["audio"],
    )
    async def upload_audio(file: UploadFile = File(...)) -> AudioUploadResponse:
        try:
            return await resolved_audio_store.save_upload(file)
        except AudioProcessingError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        finally:
            await file.close()

    @application.get("/api/audio/{audio_id}/source", tags=["audio"])
    async def get_audio_source(audio_id: str) -> FileResponse:
        try:
            source_path, media_type = resolved_audio_store.get_source_path(audio_id)
            record = resolved_audio_store.get_record(audio_id)
        except AudioNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return build_audio_file_response(
            source_path,
            media_type=media_type,
            filename=record.source_filename,
        )

    @application.get("/api/audio/{audio_id}/vocals", tags=["audio"])
    async def get_audio_vocals(audio_id: str) -> FileResponse:
        try:
            vocals_path = resolved_audio_store.get_vocals_path(audio_id)
        except AudioNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        if vocals_path is None:
            raise HTTPException(
                status_code=404,
                detail=f"Vocals stem not available yet for audioId={audio_id}",
            )
        return build_audio_file_response(
            vocals_path,
            media_type="audio/wav",
            filename="vocals.wav",
        )

    @application.post(
        "/api/align",
        response_model=AlignJobCreateResponse,
        tags=["alignment"],
    )
    async def create_alignment_job(request: AlignRequest) -> AlignJobCreateResponse:
        if request.engine != "stable-ts":
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported alignment engine: {request.engine}",
            )
        try:
            job = await resolved_job_manager.submit_job(request)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except AudioNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return AlignJobCreateResponse(job_id=job.job_id, status=job.status)

    @application.get("/api/jobs/{job_id}/events", tags=["jobs"])
    async def stream_job_events(job_id: str) -> StreamingResponse:
        try:
            resolved_job_manager.get_job(job_id)
        except JobNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

        async def event_generator() -> AsyncIterator[str]:
            async for event in resolved_job_manager.subscribe(job_id):
                yield f"data: {event.model_dump_json(by_alias=True)}\n\n"

        return StreamingResponse(
            event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @application.post(
        "/api/jobs/{job_id}/cancel",
        response_model=JobCancelResponse,
        tags=["jobs"],
    )
    async def cancel_alignment_job(job_id: str) -> JobCancelResponse:
        try:
            job = await resolved_job_manager.cancel_job(job_id)
        except JobNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return JobCancelResponse(job_id=job.job_id, status=job.status)

    return application


app = create_app()


def run(host: str | None = None, port: int | None = None) -> None:
    """Run the local backend HTTP server (single worker process)."""
    settings = get_settings()
    uvicorn.run(
        "lyricslide_backend.main:app",
        host=host if host is not None else settings.host,
        port=port if port is not None else settings.port,
        workers=1,
    )
