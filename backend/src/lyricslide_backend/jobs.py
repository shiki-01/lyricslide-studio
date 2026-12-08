"""Serial alignment job queue, isolated subprocess orchestration, SSE broadcasting, and cancellation."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import shutil
import sys
import uuid
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from lyricslide_backend.audio import (
    AudioProcessingError,
    AudioStore,
    build_normalized_wav_command,
)
from lyricslide_backend.schemas import AlignRequest, AlignResult, JobEvent

JobStatus = Literal["queued", "running", "completed", "cancelled", "error"]

NormalizeCmdBuilder = Callable[[Path, Path], list[str]]
DemucsCmdBuilder = Callable[[Path, Path], list[str]]
AlignCmdBuilder = Callable[[Path, Path], list[str]]


class JobNotFoundError(KeyError):
    """Raised when a jobId is unknown."""


class _JobCancelled(Exception):
    """Internal control-flow signal when a running job was cancelled."""


def default_normalize_cmd_builder(input_path: Path, output_tmp_path: Path) -> list[str]:
    return build_normalized_wav_command(input_path, output_tmp_path)


def default_demucs_cmd_builder(input_wav: Path, vocals_wav: Path) -> list[str]:
    return [
        sys.executable,
        "-m",
        "lyricslide_backend.workers.demucs_worker",
        "--input",
        str(input_wav),
        "--output",
        str(vocals_wav),
    ]


def default_align_cmd_builder(request_json: Path, output_json: Path) -> list[str]:
    return [
        sys.executable,
        "-m",
        "lyricslide_backend.workers.align_worker",
        "--request",
        str(request_json),
        "--output",
        str(output_json),
    ]


@dataclass
class JobState:
    job_id: str
    request: AlignRequest
    status: JobStatus = "queued"
    events: list[JobEvent] = field(default_factory=list)
    subscribers: set[asyncio.Queue[JobEvent | None]] = field(default_factory=set)
    cancel_requested: bool = False
    current_process: asyncio.subprocess.Process | None = None
    last_stage: str | None = None
    last_progress: float = 0.0
    terminal_event_sent: bool = False
    _terminate_task: asyncio.Task[None] | None = None

    @property
    def is_terminal(self) -> bool:
        return self.status in ("completed", "cancelled", "error")


class JobManager:
    """Concurrency-1 serial job manager orchestrating Stage 1 (Demucs) and Stage 2 (Align) subprocesses."""

    def __init__(
        self,
        audio_store: AudioStore,
        *,
        cancel_grace_seconds: float = 3.0,
        normalize_cmd_builder: NormalizeCmdBuilder | None = None,
        demucs_cmd_builder: DemucsCmdBuilder | None = None,
        align_cmd_builder: AlignCmdBuilder | None = None,
    ) -> None:
        self.audio_store = audio_store
        self.cancel_grace_seconds = max(0.05, float(cancel_grace_seconds))
        self.normalize_cmd_builder = normalize_cmd_builder or default_normalize_cmd_builder
        self.demucs_cmd_builder = demucs_cmd_builder or default_demucs_cmd_builder
        self.align_cmd_builder = align_cmd_builder or default_align_cmd_builder

        self._jobs: dict[str, JobState] = {}
        self._queue: asyncio.Queue[str] | None = None
        self._worker_task: asyncio.Task[None] | None = None
        self._jobs_tmp_root = self.audio_store.cache_dir / "jobs"

    def _ensure_worker(self) -> asyncio.Queue[str]:
        if self._queue is None:
            self._queue = asyncio.Queue()
        if self._worker_task is None or self._worker_task.done():
            self._worker_task = asyncio.create_task(
                self._worker_loop(), name="lyricslide-job-worker"
            )
        return self._queue

    def get_job(self, job_id: str) -> JobState:
        job = self._jobs.get(job_id)
        if job is None:
            raise JobNotFoundError(f"Job not found: {job_id}")
        return job

    def _publish(self, job: JobState, event: JobEvent) -> None:
        if job.terminal_event_sent:
            return
        is_terminal = event.type in ("completed", "cancelled", "error")
        if is_terminal:
            job.terminal_event_sent = True
        job.last_progress = event.progress
        if event.stage is not None:
            job.last_stage = event.stage
        job.events.append(event)
        for subscriber in list(job.subscribers):
            subscriber.put_nowait(event)
            if is_terminal:
                subscriber.put_nowait(None)

    def _emit_stage_or_progress(
        self,
        job: JobState,
        *,
        stage: str,
        progress: float,
        message: str,
    ) -> None:
        clamped = round(min(0.99, max(0.0, progress)), 4)
        event_type = "stage" if stage != job.last_stage else "progress"
        self._publish(
            job,
            JobEvent(
                job_id=job.job_id,
                type=event_type,
                stage=stage,
                progress=clamped,
                message=message,
            ),
        )

    async def submit_job(self, request: AlignRequest) -> JobState:
        """Validate request and audio existence, enqueue a new alignment job, and emit initial queued event."""
        if request.mode == "words-only":
            if not request.lines:
                raise ValueError(
                    "mode='words-only' requires non-empty 'lines' with timestamps."
                )
            if not any(line.timestamp is not None for line in request.lines):
                raise ValueError(
                    "mode='words-only' requires at least one line with a 'timestamp'."
                )

        # Verify audio exists immediately before queueing
        self.audio_store.get_record(request.audio_id)

        job_id = f"job_{uuid.uuid4().hex[:16]}"
        job = JobState(job_id=job_id, request=request, status="queued")
        self._jobs[job_id] = job
        self._publish(
            job,
            JobEvent(
                job_id=job_id,
                type="queued",
                stage="queued",
                progress=0.0,
                message="Alignment job queued",
            ),
        )
        queue = self._ensure_worker()
        await queue.put(job_id)
        return job

    async def subscribe(self, job_id: str) -> AsyncIterator[JobEvent]:
        """Yield historical and live JobEvents for SSE clients until a terminal event."""
        job = self.get_job(job_id)
        past_events = list(job.events)
        if job.terminal_event_sent:
            for event in past_events:
                yield event
            return

        subscriber: asyncio.Queue[JobEvent | None] = asyncio.Queue()
        job.subscribers.add(subscriber)
        try:
            for event in past_events:
                yield event
            while True:
                item = await subscriber.get()
                if item is None:
                    break
                yield item
        finally:
            job.subscribers.discard(subscriber)

    async def _terminate_process_with_grace(
        self, proc: asyncio.subprocess.Process
    ) -> None:
        if proc.returncode is not None:
            return
        try:
            proc.terminate()
        except ProcessLookupError:
            return
        try:
            await asyncio.wait_for(proc.wait(), timeout=self.cancel_grace_seconds)
        except TimeoutError:
            if proc.returncode is None:
                try:
                    proc.kill()
                except ProcessLookupError:
                    return
                await proc.wait()

    async def cancel_job(self, job_id: str) -> JobState:
        """Cancel a queued or running job immediately (SIGTERM -> grace -> SIGKILL)."""
        job = self.get_job(job_id)
        if job.is_terminal:
            return job

        job.cancel_requested = True

        if job.status == "queued":
            job.status = "cancelled"
            self._publish(
                job,
                JobEvent(
                    job_id=job.job_id,
                    type="cancelled",
                    stage="cancelled",
                    progress=job.last_progress,
                    message="Job cancelled before execution",
                ),
            )
            return job

        # Terminate any active subprocess and wait briefly for worker loop to finalize
        deadline = asyncio.get_running_loop().time() + self.cancel_grace_seconds + 1.0
        while not job.is_terminal:
            proc = job.current_process
            if proc is not None and proc.returncode is None:
                if job._terminate_task is None or job._terminate_task.done():
                    job._terminate_task = asyncio.create_task(
                        self._terminate_process_with_grace(proc)
                    )
                await job._terminate_task
                continue
            if asyncio.get_running_loop().time() >= deadline:
                break
            await asyncio.sleep(0.01)

        if job.is_terminal:
            self._cleanup_audio_tmp(job.request.audio_id)

        return job

    def _cleanup_audio_tmp(self, audio_id: str) -> None:
        self.audio_store.cleanup_audio_tmp_files(audio_id)

    async def shutdown(self) -> None:
        """Gracefully terminate any active subprocess and stop the worker task."""
        for job in self._jobs.values():
            if not job.is_terminal:
                job.cancel_requested = True
                proc = job.current_process
                if proc is not None and proc.returncode is None:
                    await self._terminate_process_with_grace(proc)

        if self._worker_task is not None and not self._worker_task.done():
            self._worker_task.cancel()
            try:
                await self._worker_task
            except asyncio.CancelledError:
                pass
        self._worker_task = None
        self._queue = None

        for job in self._jobs.values():
            for subscriber in list(job.subscribers):
                subscriber.put_nowait(None)
            job.subscribers.clear()

    async def _worker_loop(self) -> None:
        assert self._queue is not None
        while True:
            job_id = await self._queue.get()
            try:
                job = self._jobs.get(job_id)
                if job is None or job.is_terminal or job.cancel_requested:
                    if job is not None and not job.is_terminal:
                        job.status = "cancelled"
                        self._publish(
                            job,
                            JobEvent(
                                job_id=job.job_id,
                                type="cancelled",
                                stage="cancelled",
                                progress=job.last_progress,
                                message="Job cancelled before execution",
                            ),
                        )
                    continue
                await self._execute_job(job)
            finally:
                self._queue.task_done()

    async def _run_subprocess(
        self,
        job: JobState,
        cmd: list[str],
        *,
        progress_min: float,
        progress_max: float,
    ) -> dict[str, Any]:
        if job.cancel_requested:
            raise _JobCancelled()

        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        job.current_process = proc

        assert proc.stdout is not None
        assert proc.stderr is not None

        stderr_task = asyncio.create_task(proc.stderr.read())
        result_payload: dict[str, Any] = {}
        worker_error: str | None = None

        try:
            if job.cancel_requested:
                await self._terminate_process_with_grace(proc)
                stderr_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await stderr_task
                raise _JobCancelled()

            while True:
                raw_line = await proc.stdout.readline()
                if not raw_line:
                    break
                if job.cancel_requested:
                    continue
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line or not line.startswith("{"):
                    continue
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(msg, dict):
                    continue
                msg_type = msg.get("type")
                if msg_type == "progress":
                    stage = str(msg.get("stage") or "running")
                    raw_prog = float(msg.get("progress") or 0.0)
                    raw_prog = min(1.0, max(0.0, raw_prog))
                    scaled = progress_min + (progress_max - progress_min) * raw_prog
                    message = str(msg.get("message") or "")
                    self._emit_stage_or_progress(
                        job,
                        stage=stage,
                        progress=scaled,
                        message=message,
                    )
                elif msg_type == "result":
                    result_payload = msg
                elif msg_type == "error":
                    worker_error = str(msg.get("message") or "Worker error")

            returncode = await proc.wait()
            stderr_bytes = await stderr_task
        except asyncio.CancelledError:
            await self._terminate_process_with_grace(proc)
            stderr_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await stderr_task
            raise
        finally:
            job.current_process = None
            job._terminate_task = None

        if job.cancel_requested:
            raise _JobCancelled()

        if returncode != 0:
            stderr_text = stderr_bytes.decode("utf-8", errors="replace").strip()
            detail = worker_error or (stderr_text[-800:] if stderr_text else f"exit code {returncode}")
            raise RuntimeError(f"Worker subprocess failed: {detail}")

        return result_payload

    async def _ensure_normalized_wav_async(self, job: JobState, audio_id: str) -> Path:
        """Ensure normalized 44.1kHz stereo PCM_16 WAV exists using a cancellable subprocess."""
        cached = self.audio_store.get_normalized_wav_path(audio_id)
        if cached is not None:
            return cached

        if job.cancel_requested:
            raise _JobCancelled()

        input_path = self.audio_store.get_normalization_input_path(audio_id)
        target_wav = self.audio_store.normalized_wav_path(audio_id)
        target_wav.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = target_wav.with_name(f".{target_wav.stem}.{os.getpid()}.tmp.wav")

        try:
            cmd = self.normalize_cmd_builder(input_path, tmp_path)
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            job.current_process = proc
            try:
                if job.cancel_requested:
                    await self._terminate_process_with_grace(proc)
                    raise _JobCancelled()

                _stdout_bytes, stderr_bytes = await proc.communicate()
            except asyncio.CancelledError:
                await self._terminate_process_with_grace(proc)
                raise
            finally:
                job.current_process = None
                job._terminate_task = None

            if job.cancel_requested:
                raise _JobCancelled()

            if proc.returncode != 0:
                stderr_text = stderr_bytes.decode("utf-8", errors="replace").strip()
                detail = stderr_text[-800:] if stderr_text else f"exit code {proc.returncode}"
                raise AudioProcessingError(f"FFmpeg WAV conversion failed: {detail}")

            if not tmp_path.is_file() or tmp_path.stat().st_size == 0:
                raise AudioProcessingError(
                    "FFmpeg WAV conversion finished without writing normalized WAV."
                )

            os.replace(tmp_path, target_wav)
            return target_wav
        finally:
            tmp_path.unlink(missing_ok=True)

    async def _execute_job(self, job: JobState) -> None:
        job.status = "running"
        req = job.request
        job_dir = self._jobs_tmp_root / job.job_id

        try:
            record = self.audio_store.get_record(req.audio_id)

            if job.cancel_requested:
                raise _JobCancelled()

            has_vocals = False
            vocals_url: str | None = None
            align_audio_path: Path

            if req.use_demucs:
                cached_vocals = self.audio_store.get_vocals_path(req.audio_id)
                if cached_vocals is not None:
                    self._emit_stage_or_progress(
                        job,
                        stage="demucs_cached",
                        progress=0.10,
                        message="Reusing cached Demucs vocal stem",
                    )
                    align_audio_path = cached_vocals
                    has_vocals = True
                    vocals_url = f"/api/audio/{req.audio_id}/vocals"
                    align_prog_min, align_prog_max = 0.12, 0.98
                else:
                    self._emit_stage_or_progress(
                        job,
                        stage="preparing_audio",
                        progress=0.02,
                        message="Preparing normalized WAV for vocal separation...",
                    )
                    normalized_wav = await self._ensure_normalized_wav_async(
                        job, req.audio_id
                    )
                    if job.cancel_requested:
                        raise _JobCancelled()

                    vocals_target = self.audio_store.vocals_cache_path(req.audio_id)
                    demucs_cmd = self.demucs_cmd_builder(normalized_wav, vocals_target)
                    await self._run_subprocess(
                        job,
                        demucs_cmd,
                        progress_min=0.05,
                        progress_max=0.45,
                    )
                    if not vocals_target.is_file() or vocals_target.stat().st_size == 0:
                        raise RuntimeError("Demucs worker finished without writing vocals WAV.")
                    align_audio_path = vocals_target
                    has_vocals = True
                    vocals_url = f"/api/audio/{req.audio_id}/vocals"
                    align_prog_min, align_prog_max = 0.46, 0.98
            else:
                self._emit_stage_or_progress(
                    job,
                    stage="preparing_audio",
                    progress=0.02,
                    message="Preparing normalized WAV for alignment...",
                )
                align_audio_path = await self._ensure_normalized_wav_async(
                    job, req.audio_id
                )
                cached_vocals = self.audio_store.get_vocals_path(req.audio_id)
                if cached_vocals is not None:
                    has_vocals = True
                    vocals_url = f"/api/audio/{req.audio_id}/vocals"
                align_prog_min, align_prog_max = 0.05, 0.98

            if job.cancel_requested:
                raise _JobCancelled()

            job_dir.mkdir(parents=True, exist_ok=True)
            request_json_path = job_dir / "request.json"
            output_json_path = job_dir / "result.json"

            worker_payload: dict[str, Any] = {
                "audioPath": str(align_audio_path),
                "lines": (
                    [line.model_dump(by_alias=True) for line in req.lines]
                    if req.lines is not None
                    else None
                ),
                "lyricsText": req.lyrics_text,
                "language": req.language,
                "model": req.model,
                "engine": req.engine,
                "mode": req.mode,
                "granularity": req.granularity,
                "useVad": req.use_vad,
                "endTimestampMode": req.end_timestamp_mode,
                "gapThresholdMs": req.gap_threshold_ms,
                "durationMs": record.duration_ms,
                "hasVocals": has_vocals,
                "vocalsUrl": vocals_url,
            }
            request_json_path.write_text(
                json.dumps(worker_payload, ensure_ascii=False),
                encoding="utf-8",
            )

            align_cmd = self.align_cmd_builder(request_json_path, output_json_path)
            await self._run_subprocess(
                job,
                align_cmd,
                progress_min=align_prog_min,
                progress_max=align_prog_max,
            )

            if job.cancel_requested:
                raise _JobCancelled()

            if not output_json_path.is_file():
                raise RuntimeError("Alignment worker finished without writing result JSON.")

            raw_result = json.loads(output_json_path.read_text(encoding="utf-8"))
            align_result = AlignResult.model_validate(raw_result)

            job.status = "completed"
            self._publish(
                job,
                JobEvent(
                    job_id=job.job_id,
                    type="completed",
                    stage="done",
                    progress=1.0,
                    message="Alignment completed",
                    result=align_result,
                ),
            )
        except _JobCancelled:
            job.status = "cancelled"
            self._publish(
                job,
                JobEvent(
                    job_id=job.job_id,
                    type="cancelled",
                    stage="cancelled",
                    progress=job.last_progress,
                    message="Job cancelled",
                ),
            )
        except asyncio.CancelledError:
            job.status = "cancelled"
            self._publish(
                job,
                JobEvent(
                    job_id=job.job_id,
                    type="cancelled",
                    stage="cancelled",
                    progress=job.last_progress,
                    message="Job cancelled during shutdown",
                ),
            )
            raise
        except Exception as exc:
            job.status = "error"
            self._publish(
                job,
                JobEvent(
                    job_id=job.job_id,
                    type="error",
                    stage="error",
                    progress=job.last_progress,
                    message=str(exc),
                    error=str(exc),
                ),
            )
        finally:
            self._cleanup_audio_tmp(req.audio_id)
            shutil.rmtree(job_dir, ignore_errors=True)
