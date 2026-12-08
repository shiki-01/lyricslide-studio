"""Tests for /api/health, CORS + Chrome PNA middleware, OpenAPI, and API schemas."""

from __future__ import annotations

import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from lyricslide_backend.aligners.base import AlignerEngine
from lyricslide_backend.main import create_app
from lyricslide_backend.schemas import (
    AlignedLine,
    AlignedWord,
    AlignJobCreateResponse,
    AlignLineInput,
    AlignRequest,
    AlignResult,
    AudioUploadResponse,
    EndTimestampMode,
    HealthResponse,
    JobEvent,
    VadSegment,
)


@pytest.fixture
def client() -> TestClient:
    return TestClient(create_app())


def test_health_endpoint_returns_camel_case_keys(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200

    payload = response.json()
    expected_keys = {
        "status",
        "version",
        "device",
        "gpuName",
        "ffmpegAvailable",
        "demucsAvailable",
        "availableEngines",
    }
    assert set(payload.keys()) == expected_keys
    assert payload["status"] == "ok"
    assert payload["device"] in ("cuda", "mps", "cpu")
    assert isinstance(payload["ffmpegAvailable"], bool)
    assert isinstance(payload["demucsAvailable"], bool)
    assert isinstance(payload["availableEngines"], list)

    parsed = HealthResponse.model_validate(payload)
    assert parsed.status == "ok"


@pytest.mark.parametrize(
    "origin",
    [
        "https://example.pages.dev",
        "https://preview-abc123.lyricslide-studio.pages.dev",
        "http://localhost:5173",
        "http://127.0.0.1:4173",
    ],
)
def test_pna_preflight_options_for_allowed_origins(
    client: TestClient, origin: str
) -> None:
    response = client.options(
        "/api/health",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Private-Network": "true",
        },
    )
    assert response.status_code == 200
    assert response.headers.get("access-control-allow-origin") == origin
    assert response.headers.get("access-control-allow-private-network") == "true"
    assert "GET" in response.headers.get("access-control-allow-methods", "")
    assert "Access-Control-Request-Private-Network" in response.headers.get("vary", "")


def test_pna_header_on_normal_cross_origin_response(client: TestClient) -> None:
    origin = "https://example.pages.dev"
    response = client.get(
        "/api/health",
        headers={
            "Origin": origin,
            "Access-Control-Request-Private-Network": "true",
        },
    )
    assert response.status_code == 200
    assert response.headers.get("access-control-allow-origin") == origin
    assert response.headers.get("access-control-allow-private-network") == "true"


def test_pna_preflight_rejected_for_disallowed_origin(client: TestClient) -> None:
    response = client.options(
        "/api/health",
        headers={
            "Origin": "https://evil.example.com",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Private-Network": "true",
        },
    )
    assert response.status_code == 400
    assert "access-control-allow-origin" not in response.headers
    assert "access-control-allow-private-network" not in response.headers


def test_openapi_schema_generation(client: TestClient) -> None:
    response = client.get("/openapi.json")
    assert response.status_code == 200

    spec = response.json()
    assert "/api/health" in spec["paths"]
    health_schema = spec["components"]["schemas"]["HealthResponse"]
    assert "gpuName" in health_schema["properties"]
    assert "ffmpegAvailable" in health_schema["properties"]
    assert "demucsAvailable" in health_schema["properties"]
    assert "availableEngines" in health_schema["properties"]


def test_audio_upload_and_job_create_schema_serialization() -> None:
    upload = AudioUploadResponse(
        audio_id="aud_123",
        filename="song.flac",
        duration_ms=215000,
        sample_rate=44100,
        channels=2,
        needs_transcode=False,
        source_url="/api/audio/aud_123/source",
    )
    dumped = upload.model_dump(by_alias=True)
    assert dumped == {
        "audioId": "aud_123",
        "filename": "song.flac",
        "durationMs": 215000,
        "sampleRate": 44100,
        "channels": 2,
        "needsTranscode": False,
        "sourceUrl": "/api/audio/aud_123/source",
    }
    assert AudioUploadResponse.model_validate(dumped) == upload

    job = AlignJobCreateResponse(job_id="job_456", status="queued")
    assert job.model_dump(by_alias=True) == {"jobId": "job_456", "status": "queued"}


def test_align_request_defaults_and_camel_case_roundtrip() -> None:
    req = AlignRequest.model_validate(
        {
            "audioId": "aud_001",
            "lines": [{"id": "line-1", "text": "夜空を見上げて"}],
            "useDemucs": False,
            "endTimestampMode": "always",
            "gapThresholdMs": 2000,
        }
    )
    assert req.audio_id == "aud_001"
    assert req.lines == [AlignLineInput(id="line-1", text="夜空を見上げて")]
    assert req.lyrics_text is None
    assert req.language == "ja"
    assert req.model == "large-v3-turbo"
    assert req.engine == "stable-ts"
    assert req.use_demucs is False
    assert req.use_vad is True
    assert req.end_timestamp_mode == "always"
    assert req.gap_threshold_ms == 2000

    dumped = req.model_dump(by_alias=True)
    assert dumped["audioId"] == "aud_001"
    assert dumped["useDemucs"] is False
    assert dumped["useVad"] is True
    assert dumped["endTimestampMode"] == "always"
    assert dumped["gapThresholdMs"] == 2000


def test_align_result_and_job_event_serialization() -> None:
    result = AlignResult(
        lines=[
            AlignedLine(
                index=0,
                id="line-1",
                timestamp=1200,
                end_timestamp=4500,
                text="夜空を見上げて",
                confidence=0.94,
                words=[
                    AlignedWord(
                        text="夜空を",
                        start_ms=1200,
                        end_ms=2600,
                        confidence=0.95,
                    ),
                    AlignedWord(
                        text="見上げて",
                        start_ms=2600,
                        end_ms=4500,
                        confidence=0.93,
                    ),
                ],
            ),
            AlignedLine(
                index=1,
                id=None,
                timestamp=4800,
                end_timestamp=None,
                text="星が光る",
                confidence=0.88,
                words=[],
            ),
        ],
        vad_segments=[VadSegment(start_ms=1000, end_ms=9000)],
        has_vocals=True,
        vocals_url="/api/audio/aud_001/vocals",
        engine="stable-ts",
        model="large-v3-turbo",
        duration_ms=215000,
    )
    event = JobEvent(
        job_id="job_789",
        type="completed",
        stage="done",
        progress=1.0,
        message="Alignment completed",
        result=result,
        error=None,
    )

    dumped = event.model_dump(by_alias=True)
    assert dumped["jobId"] == "job_789"
    assert dumped["type"] == "completed"
    assert dumped["result"]["hasVocals"] is True
    assert dumped["result"]["vocalsUrl"] == "/api/audio/aud_001/vocals"
    assert dumped["result"]["durationMs"] == 215000
    assert dumped["result"]["vadSegments"] == [{"startMs": 1000, "endMs": 9000}]
    assert dumped["result"]["lines"][0]["endTimestamp"] == 4500
    assert dumped["result"]["lines"][0]["words"][0]["startMs"] == 1200
    assert dumped["result"]["lines"][1]["endTimestamp"] is None

    assert JobEvent.model_validate(dumped) == event


def test_aligner_engine_abc_contract() -> None:
    with pytest.raises(TypeError):
        AlignerEngine()  # type: ignore[abstract]

    class DummyAligner(AlignerEngine):
        @property
        def name(self) -> str:
            return "dummy"

        def is_available(self) -> bool:
            return True

        def align(
            self,
            audio_path: Path,
            lines: list[AlignLineInput],
            *,
            language: str = "ja",
            model: str = "large-v3-turbo",
            use_vad: bool = True,
            end_timestamp_mode: EndTimestampMode = "gap",
            gap_threshold_ms: int = 1500,
            progress_callback=None,
            cancel_event: threading.Event | None = None,
        ) -> AlignResult:
            return AlignResult(
                lines=[],
                vad_segments=[],
                has_vocals=False,
                vocals_url=None,
                engine=self.name,
                model=model,
                duration_ms=0,
            )

    engine = DummyAligner()
    assert engine.name == "dummy"
    assert engine.is_available() is True
    res = engine.align(Path("dummy.wav"), [])
    assert res.engine == "dummy"
