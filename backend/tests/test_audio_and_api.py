"""Tests for audio upload, SHA-256 deduplication, FFmpeg transcoding, and HTTP Range streaming."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from lyricslide_backend.audio import AudioStore
from lyricslide_backend.config import Settings
from lyricslide_backend.main import create_app


def _ffmpeg_generate_wav(output_path: Path, duration_sec: float = 2.0) -> None:
    cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        f"sine=frequency=440:sample_rate=44100:duration={duration_sec}",
        "-ac",
        "2",
        "-ar",
        "44100",
        "-c:a",
        "pcm_s16le",
        str(output_path),
    ]
    subprocess.run(cmd, check=True)


def _ffmpeg_generate_mp4_video(output_path: Path, duration_sec: float = 1.5) -> None:
    cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        f"color=c=black:s=64x64:r=10:d={duration_sec}",
        "-f",
        "lavfi",
        "-i",
        f"sine=frequency=330:sample_rate=44100:duration={duration_sec}",
        "-c:v",
        "mpeg4",
        "-c:a",
        "aac",
        "-shortest",
        str(output_path),
    ]
    subprocess.run(cmd, check=True)


@pytest.fixture
def isolated_client(tmp_path: Path) -> tuple[TestClient, AudioStore]:
    settings = Settings(cache_dir=tmp_path / "cache")
    store = AudioStore(settings.cache_dir)
    app = create_app(settings, audio_store=store)
    return TestClient(app), store


def test_upload_wav_dedup_cache_and_range_streaming(
    isolated_client: tuple[TestClient, AudioStore],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, store = isolated_client
    wav_path = tmp_path / "sample.wav"
    _ffmpeg_generate_wav(wav_path, duration_sec=2.0)
    raw_bytes = wav_path.read_bytes()

    with client:
        resp1 = client.post(
            "/api/audio/upload",
            files={"file": ("sample.wav", raw_bytes, "audio/wav")},
        )
        assert resp1.status_code == 200
        body1 = resp1.json()
        assert body1["filename"] == "sample.wav"
        assert body1["sampleRate"] == 44100
        assert body1["channels"] == 2
        assert 1900 <= body1["durationMs"] <= 2100
        assert body1["needsTranscode"] is False
        audio_id = body1["audioId"]
        assert body1["sourceUrl"] == f"/api/audio/{audio_id}/source"

        # Upload identical bytes again -> SHA-256 deduplication must skip ffprobe!
        def fail_if_called(_path: Path) -> object:
            raise AssertionError("probe_audio should not be called on SHA-256 cache hit")

        monkeypatch.setattr("lyricslide_backend.audio.probe_audio", fail_if_called)
        resp2 = client.post(
            "/api/audio/upload",
            files={"file": ("duplicate.wav", raw_bytes, "audio/wav")},
        )
        assert resp2.status_code == 200
        assert resp2.json()["audioId"] == audio_id

        # Full GET /source
        full_resp = client.get(f"/api/audio/{audio_id}/source")
        assert full_resp.status_code == 200
        assert full_resp.headers.get("accept-ranges") == "bytes"
        assert full_resp.content == raw_bytes

        # HTTP Range request (206 Partial Content)
        range_resp = client.get(
            f"/api/audio/{audio_id}/source",
            headers={"Range": "bytes=0-1023"},
        )
        assert range_resp.status_code == 206
        assert range_resp.headers.get("accept-ranges") == "bytes"
        assert range_resp.headers.get("content-range") == f"bytes 0-1023/{len(raw_bytes)}"
        assert len(range_resp.content) == 1024
        assert range_resp.content == raw_bytes[:1024]

        # Mid-file Range request
        mid_resp = client.get(
            f"/api/audio/{audio_id}/source",
            headers={"Range": "bytes=1024-2047"},
        )
        assert mid_resp.status_code == 206
        assert mid_resp.content == raw_bytes[1024:2048]

        # Vocals endpoint returns 404 before Demucs separation
        vocals_missing = client.get(f"/api/audio/{audio_id}/vocals")
        assert vocals_missing.status_code == 404

        # Once vocals.wav exists in cache, /vocals serves it with Range support
        vocals_path = store.vocals_cache_path(audio_id)
        vocals_path.write_bytes(raw_bytes)
        vocals_range = client.get(
            f"/api/audio/{audio_id}/vocals",
            headers={"Range": "bytes=0-511"},
        )
        assert vocals_range.status_code == 206
        assert vocals_range.headers.get("accept-ranges") == "bytes"
        assert vocals_range.content == raw_bytes[:512]


def test_upload_video_triggers_transcode_to_web_audio(
    isolated_client: tuple[TestClient, AudioStore],
    tmp_path: Path,
) -> None:
    client, _store = isolated_client
    mp4_path = tmp_path / "clip.mp4"
    _ffmpeg_generate_mp4_video(mp4_path, duration_sec=1.5)

    with client:
        resp = client.post(
            "/api/audio/upload",
            files={"file": ("clip.mp4", mp4_path.read_bytes(), "video/mp4")},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["needsTranscode"] is True
        assert body["durationMs"] >= 1000
        audio_id = body["audioId"]

        source_resp = client.get(
            f"/api/audio/{audio_id}/source",
            headers={"Range": "bytes=0-255"},
        )
        assert source_resp.status_code == 206
        assert "audio/mp4" in source_resp.headers.get("content-type", "")
        assert len(source_resp.content) == 256


def test_missing_or_invalid_audio_id_returns_404_and_empty_upload_returns_400(
    isolated_client: tuple[TestClient, AudioStore],
) -> None:
    client, _store = isolated_client
    unknown_id = "0" * 64

    with client:
        assert client.get(f"/api/audio/{unknown_id}/source").status_code == 404
        assert client.get(f"/api/audio/{unknown_id}/vocals").status_code == 404
        assert client.get("/api/audio/not-a-valid-id/source").status_code == 404
        assert (
            client.post("/api/align", json={"audioId": unknown_id}).status_code == 404
        )

        empty_resp = client.post(
            "/api/audio/upload",
            files={"file": ("empty.wav", b"", "audio/wav")},
        )
        assert empty_resp.status_code == 400
