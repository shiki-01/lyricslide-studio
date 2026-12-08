"""Tests for serial job queue, SSE event streaming, Demucs cache reuse, and immediate subprocess cancellation."""

from __future__ import annotations

import json
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from lyricslide_backend.audio import AudioStore
from lyricslide_backend.config import Settings
from lyricslide_backend.jobs import JobManager
from lyricslide_backend.main import create_app


def _make_test_wav(path: Path) -> Path:
    cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=44100:duration=1.5",
        "-ac",
        "2",
        "-ar",
        "44100",
        "-c:a",
        "pcm_s16le",
        str(path),
    ]
    subprocess.run(cmd, check=True)
    return path


def _write_mock_workers(tmp_path: Path) -> tuple[Path, Path]:
    """Create fast deterministic mock worker scripts for Demucs and Alignment."""
    demucs_script = tmp_path / "mock_demucs_worker.py"
    demucs_script.write_text(
        """
import json, shutil, sys, time
from pathlib import Path

input_path = Path(sys.argv[1])
output_path = Path(sys.argv[2])
counter_file = Path(sys.argv[3])

count = int(counter_file.read_text()) if counter_file.exists() else 0
counter_file.write_text(str(count + 1))

print(json.dumps({"type": "progress", "stage": "demucs_loading", "progress": 0.2, "message": "loading"}), flush=True)
print(json.dumps({"type": "progress", "stage": "demucs_running", "progress": 0.6, "message": "running"}), flush=True)
print(json.dumps({"type": "progress", "stage": "demucs_running", "progress": 0.9, "message": "writing"}), flush=True)
shutil.copyfile(input_path, output_path)
print(json.dumps({"type": "result", "vocalsPath": str(output_path)}), flush=True)
""".strip(),
        encoding="utf-8",
    )

    align_script = tmp_path / "mock_align_worker.py"
    align_script.write_text(
        """
import json, signal, sys, time
from pathlib import Path

req_path = Path(sys.argv[1])
out_path = Path(sys.argv[2])
sleep_sec = float(sys.argv[3])
ignore_sigterm = sys.argv[4] == "1"
log_file = Path(sys.argv[5]) if len(sys.argv) > 5 and sys.argv[5] else None

if ignore_sigterm:
    signal.signal(signal.SIGTERM, signal.SIG_IGN)

req = json.loads(req_path.read_text(encoding="utf-8"))
start_ts = time.monotonic()

print(json.dumps({"type": "progress", "stage": "align_loading", "progress": 0.2, "message": "loading model"}), flush=True)
print(json.dumps({"type": "progress", "stage": "align_running", "progress": 0.5, "message": "aligning"}), flush=True)
if sleep_sec > 0:
    time.sleep(sleep_sec)
print(json.dumps({"type": "progress", "stage": "align_running", "progress": 0.85, "message": "almost done"}), flush=True)

end_ts = time.monotonic()
if log_file is not None:
    with log_file.open("a", encoding="utf-8") as fp:
        fp.write(json.dumps({"start": start_ts, "end": end_ts, "model": req["model"]}) + "\\n")

lines = req.get("lines") or [{"id": "t0", "text": "テスト歌詞"}]
result = {
    "lines": [
        {
            "index": i,
            "id": line.get("id"),
            "timestamp": 500 + i * 500,
            "endTimestamp": 900 + i * 500,
            "text": line["text"],
            "confidence": 0.92,
            "words": [],
        }
        for i, line in enumerate(lines)
    ],
    "vadSegments": [{"startMs": 400, "endMs": 1400}],
    "hasVocals": bool(req.get("hasVocals", False)),
    "vocalsUrl": req.get("vocalsUrl"),
    "engine": "stable-ts",
    "model": req.get("model", "tiny"),
    "durationMs": int(req.get("durationMs", 1500)),
}
out_path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
print(json.dumps({"type": "result", "outputPath": str(out_path)}), flush=True)
""".strip(),
        encoding="utf-8",
    )
    return demucs_script, align_script


def _parse_sse_events(client: TestClient, job_id: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    with client.stream("GET", f"/api/jobs/{job_id}/events") as resp:
        assert resp.status_code == 200
        assert "text/event-stream" in resp.headers.get("content-type", "")
        for line in resp.iter_lines():
            if line.startswith("data: "):
                events.append(json.loads(line[len("data: ") :]))
    return events


def test_sse_stream_lifecycle_and_demucs_cache_reuse(tmp_path: Path) -> None:
    demucs_script, align_script = _write_mock_workers(tmp_path)
    counter_file = tmp_path / "demucs_count.txt"

    settings = Settings(cache_dir=tmp_path / "cache")
    store = AudioStore(settings.cache_dir)
    manager = JobManager(
        store,
        demucs_cmd_builder=lambda inp, out: [
            sys.executable,
            str(demucs_script),
            str(inp),
            str(out),
            str(counter_file),
        ],
        align_cmd_builder=lambda req, out: [
            sys.executable,
            str(align_script),
            str(req),
            str(out),
            "0.0",
            "0",
            "",
        ],
    )
    app = create_app(settings, audio_store=store, job_manager=manager)
    wav_path = _make_test_wav(tmp_path / "song.wav")

    with TestClient(app) as client:
        upload = client.post(
            "/api/audio/upload",
            files={"file": ("song.wav", wav_path.read_bytes(), "audio/wav")},
        )
        assert upload.status_code == 200
        audio_id = upload.json()["audioId"]

        # Job 1: runs Demucs + Align
        job1_resp = client.post(
            "/api/align",
            json={
                "audioId": audio_id,
                "lines": [{"id": "l1", "text": "一行目\n二行目"}],
                "useDemucs": True,
                "model": "tiny",
            },
        )
        assert job1_resp.status_code == 200
        job1_id = job1_resp.json()["jobId"]

        events1 = _parse_sse_events(client, job1_id)
        types1 = [e["type"] for e in events1]
        assert types1[0] == "queued"
        assert "stage" in types1
        assert "progress" in types1
        assert types1[-1] == "completed"
        assert events1[-1]["result"]["hasVocals"] is True
        assert events1[-1]["result"]["vocalsUrl"] == f"/api/audio/{audio_id}/vocals"
        assert events1[-1]["result"]["lines"][0]["text"] == "一行目\n二行目"
        assert int(counter_file.read_text()) == 1

        # Job 2 on same audioId with useDemucs=True: MUST reuse vocals cache and skip Demucs!
        job2_resp = client.post(
            "/api/align",
            json={
                "audioId": audio_id,
                "lines": [{"id": "l1", "text": "再実行"}],
                "useDemucs": True,
                "model": "tiny",
            },
        )
        assert job2_resp.status_code == 200
        job2_id = job2_resp.json()["jobId"]

        events2 = _parse_sse_events(client, job2_id)
        assert events2[-1]["type"] == "completed"
        assert any(e.get("stage") == "demucs_cached" for e in events2)
        assert int(counter_file.read_text()) == 1  # Demucs did NOT run a second time!


def test_serial_queue_enforces_concurrency_one(tmp_path: Path) -> None:
    demucs_script, align_script = _write_mock_workers(tmp_path)
    timing_log = tmp_path / "timings.jsonl"

    settings = Settings(cache_dir=tmp_path / "cache")
    store = AudioStore(settings.cache_dir)
    manager = JobManager(
        store,
        demucs_cmd_builder=lambda inp, out: [sys.executable, str(demucs_script), str(inp), str(out), str(tmp_path / "c.txt")],
        align_cmd_builder=lambda req, out: [
            sys.executable,
            str(align_script),
            str(req),
            str(out),
            "0.25",
            "0",
            str(timing_log),
        ],
    )
    app = create_app(settings, audio_store=store, job_manager=manager)
    wav_path = _make_test_wav(tmp_path / "serial.wav")

    with TestClient(app) as client:
        audio_id = client.post(
            "/api/audio/upload",
            files={"file": ("serial.wav", wav_path.read_bytes(), "audio/wav")},
        ).json()["audioId"]

        j1 = client.post(
            "/api/align",
            json={"audioId": audio_id, "useDemucs": False, "model": "first"},
        ).json()["jobId"]
        j2 = client.post(
            "/api/align",
            json={"audioId": audio_id, "useDemucs": False, "model": "second"},
        ).json()["jobId"]

        events1 = _parse_sse_events(client, j1)
        events2 = _parse_sse_events(client, j2)
        assert events1[-1]["type"] == "completed"
        assert events2[-1]["type"] == "completed"

    entries = [json.loads(line) for line in timing_log.read_text(encoding="utf-8").splitlines()]
    assert len(entries) == 2
    assert entries[0]["model"] == "first"
    assert entries[1]["model"] == "second"
    # Second job must start strictly after first job ended (concurrency == 1)
    assert entries[1]["start"] >= entries[0]["end"]


def test_cancel_running_subprocess_immediately_via_sigterm(tmp_path: Path) -> None:
    demucs_script, align_script = _write_mock_workers(tmp_path)

    settings = Settings(cache_dir=tmp_path / "cache")
    store = AudioStore(settings.cache_dir)
    manager = JobManager(
        store,
        cancel_grace_seconds=2.0,
        demucs_cmd_builder=lambda inp, out: [sys.executable, str(demucs_script), str(inp), str(out), str(tmp_path / "c.txt")],
        align_cmd_builder=lambda req, out: [
            sys.executable,
            str(align_script),
            str(req),
            str(out),
            "30.0",  # long-running subprocess
            "0",
            "",
        ],
    )
    app = create_app(settings, audio_store=store, job_manager=manager)
    wav_path = _make_test_wav(tmp_path / "cancel.wav")

    with TestClient(app) as client:
        audio_id = client.post(
            "/api/audio/upload",
            files={"file": ("cancel.wav", wav_path.read_bytes(), "audio/wav")},
        ).json()["audioId"]

        job_id = client.post(
            "/api/align",
            json={"audioId": audio_id, "useDemucs": False, "model": "tiny"},
        ).json()["jobId"]

        received: list[dict[str, Any]] = []
        running_seen = threading.Event()

        def consume_sse() -> None:
            with client.stream("GET", f"/api/jobs/{job_id}/events") as resp:
                for line in resp.iter_lines():
                    if line.startswith("data: "):
                        ev = json.loads(line[len("data: ") :])
                        received.append(ev)
                        if ev.get("stage") == "align_running":
                            running_seen.set()

        reader = threading.Thread(target=consume_sse, daemon=True)
        reader.start()

        assert running_seen.wait(timeout=5.0), "Job never reached align_running stage"

        t0 = time.monotonic()
        cancel_resp = client.post(f"/api/jobs/{job_id}/cancel")
        elapsed = time.monotonic() - t0
        assert cancel_resp.status_code == 200
        assert cancel_resp.json()["jobId"] == job_id
        assert elapsed < 2.0, f"Cancellation took too long: {elapsed:.2f}s"

        reader.join(timeout=5.0)
        assert not reader.is_alive(), "SSE stream did not close after cancel"
        assert received[-1]["type"] == "cancelled"


def test_cancel_stubborn_subprocess_escalates_to_sigkill(tmp_path: Path) -> None:
    demucs_script, align_script = _write_mock_workers(tmp_path)

    settings = Settings(cache_dir=tmp_path / "cache")
    store = AudioStore(settings.cache_dir)
    manager = JobManager(
        store,
        cancel_grace_seconds=0.3,
        demucs_cmd_builder=lambda inp, out: [sys.executable, str(demucs_script), str(inp), str(out), str(tmp_path / "c.txt")],
        align_cmd_builder=lambda req, out: [
            sys.executable,
            str(align_script),
            str(req),
            str(out),
            "30.0",
            "1",  # ignores SIGTERM -> must escalate to SIGKILL
            "",
        ],
    )
    app = create_app(settings, audio_store=store, job_manager=manager)
    wav_path = _make_test_wav(tmp_path / "sigkill.wav")

    with TestClient(app) as client:
        audio_id = client.post(
            "/api/audio/upload",
            files={"file": ("sigkill.wav", wav_path.read_bytes(), "audio/wav")},
        ).json()["audioId"]

        job_id = client.post(
            "/api/align",
            json={"audioId": audio_id, "useDemucs": False, "model": "tiny"},
        ).json()["jobId"]

        received: list[dict[str, Any]] = []
        running_seen = threading.Event()

        def consume_sse() -> None:
            with client.stream("GET", f"/api/jobs/{job_id}/events") as resp:
                for line in resp.iter_lines():
                    if line.startswith("data: "):
                        ev = json.loads(line[len("data: ") :])
                        received.append(ev)
                        if ev.get("stage") == "align_running":
                            running_seen.set()

        reader = threading.Thread(target=consume_sse, daemon=True)
        reader.start()

        assert running_seen.wait(timeout=5.0)
        t0 = time.monotonic()
        cancel_resp = client.post(f"/api/jobs/{job_id}/cancel")
        elapsed = time.monotonic() - t0
        assert cancel_resp.status_code == 200
        assert 0.25 <= elapsed < 2.5

        reader.join(timeout=5.0)
        assert not reader.is_alive()
        assert received[-1]["type"] == "cancelled"


def test_cancel_queued_job_and_unknown_job_404(tmp_path: Path) -> None:
    demucs_script, align_script = _write_mock_workers(tmp_path)

    settings = Settings(cache_dir=tmp_path / "cache")
    store = AudioStore(settings.cache_dir)
    manager = JobManager(
        store,
        demucs_cmd_builder=lambda inp, out: [sys.executable, str(demucs_script), str(inp), str(out), str(tmp_path / "c.txt")],
        align_cmd_builder=lambda req, out: [
            sys.executable,
            str(align_script),
            str(req),
            str(out),
            "0.4",
            "0",
            "",
        ],
    )
    app = create_app(settings, audio_store=store, job_manager=manager)
    wav_path = _make_test_wav(tmp_path / "queued.wav")

    with TestClient(app) as client:
        assert client.get("/api/jobs/job_missing/events").status_code == 404
        assert client.post("/api/jobs/job_missing/cancel").status_code == 404

        audio_id = client.post(
            "/api/audio/upload",
            files={"file": ("queued.wav", wav_path.read_bytes(), "audio/wav")},
        ).json()["audioId"]

        j1 = client.post(
            "/api/align",
            json={"audioId": audio_id, "useDemucs": False, "model": "first"},
        ).json()["jobId"]
        j2 = client.post(
            "/api/align",
            json={"audioId": audio_id, "useDemucs": False, "model": "second"},
        ).json()["jobId"]

        # Cancel job 2 while job 1 is running
        cancel2 = client.post(f"/api/jobs/{j2}/cancel")
        assert cancel2.status_code == 200
        assert cancel2.json()["status"] == "cancelled"

        events2 = _parse_sse_events(client, j2)
        assert events2[-1]["type"] == "cancelled"

        # Job 1 still completes cleanly
        events1 = _parse_sse_events(client, j1)
        assert events1[-1]["type"] == "completed"


def test_cancel_cleans_up_orphan_tmp_files_even_after_sigkill(tmp_path: Path) -> None:
    """When a worker ignores SIGTERM and is SIGKILLed mid-write, orphan .*.tmp.* files are cleaned up."""
    _, align_script = _write_mock_workers(tmp_path)
    stubborn_demucs_script = tmp_path / "stubborn_demucs_worker.py"
    stubborn_demucs_script.write_text(
        """
import json, os, signal, sys, time
from pathlib import Path

signal.signal(signal.SIGTERM, signal.SIG_IGN)

output_path = Path(sys.argv[2])
tmp_file = output_path.with_name(f".{output_path.stem}.{os.getpid()}.tmp.wav")
output_path.parent.mkdir(parents=True, exist_ok=True)
tmp_file.write_bytes(b"RIFFpartial-orphan-data")

print(json.dumps({"type": "progress", "stage": "demucs_running", "progress": 0.5, "message": "writing tmp"}), flush=True)
time.sleep(30.0)
""".strip(),
        encoding="utf-8",
    )

    settings = Settings(cache_dir=tmp_path / "cache")
    store = AudioStore(settings.cache_dir)
    manager = JobManager(
        store,
        cancel_grace_seconds=0.25,
        demucs_cmd_builder=lambda inp, out: [
            sys.executable,
            str(stubborn_demucs_script),
            str(inp),
            str(out),
        ],
        align_cmd_builder=lambda req, out: [
            sys.executable,
            str(align_script),
            str(req),
            str(out),
            "0.0",
            "0",
            "",
        ],
    )
    app = create_app(settings, audio_store=store, job_manager=manager)
    wav_path = _make_test_wav(tmp_path / "orphan.wav")

    with TestClient(app) as client:
        audio_id = client.post(
            "/api/audio/upload",
            files={"file": ("orphan.wav", wav_path.read_bytes(), "audio/wav")},
        ).json()["audioId"]

        job_id = client.post(
            "/api/align",
            json={"audioId": audio_id, "useDemucs": True, "model": "tiny"},
        ).json()["jobId"]

        received: list[dict[str, Any]] = []
        demucs_running_seen = threading.Event()

        def consume_sse() -> None:
            with client.stream("GET", f"/api/jobs/{job_id}/events") as resp:
                for line in resp.iter_lines():
                    if line.startswith("data: "):
                        ev = json.loads(line[len("data: ") :])
                        received.append(ev)
                        if ev.get("stage") == "demucs_running":
                            demucs_running_seen.set()

        reader = threading.Thread(target=consume_sse, daemon=True)
        reader.start()

        assert demucs_running_seen.wait(timeout=5.0), "Job never reached demucs_running"

        entry_dir = store.get_entry_dir(audio_id)
        # Confirm the orphan tmp file exists while worker is alive
        assert list(entry_dir.glob(".*.tmp.*")), "Expected worker temp file before cancellation"

        cancel_resp = client.post(f"/api/jobs/{job_id}/cancel")
        assert cancel_resp.status_code == 200
        assert cancel_resp.json()["status"] == "cancelled"

        reader.join(timeout=5.0)
        assert not reader.is_alive()
        assert received[-1]["type"] == "cancelled"

        # Orphan .*.tmp.* files must be completely cleaned up after SIGKILL cancellation
        assert list(entry_dir.glob(".*.tmp.*")) == []
        assert not (entry_dir / "vocals.wav").exists()


def test_lifespan_startup_cleans_orphan_tmp_files_in_cache_dir(tmp_path: Path) -> None:
    """FastAPI lifespan startup sweeps any leftover .*.tmp.* files across settings.cache_dir."""
    settings = Settings(cache_dir=tmp_path / "cache")
    entry_dir = settings.cache_dir / "audio" / ("a" * 64)
    entry_dir.mkdir(parents=True, exist_ok=True)

    orphan_vocals = entry_dir / ".vocals.12345.tmp.wav"
    orphan_norm = entry_dir / ".normalized.67890.tmp.wav"
    orphan_result = settings.cache_dir / "jobs" / "job_old" / ".result.11111.tmp.json"
    orphan_result.parent.mkdir(parents=True, exist_ok=True)
    keep_file = entry_dir / "vocals.wav"

    orphan_vocals.write_bytes(b"partial")
    orphan_norm.write_bytes(b"partial")
    orphan_result.write_text("{", encoding="utf-8")
    keep_file.write_bytes(b"valid-audio")

    app = create_app(settings)
    with TestClient(app) as client:
        assert client.get("/api/health").status_code == 200
        assert not orphan_vocals.exists()
        assert not orphan_norm.exists()
        assert not orphan_result.exists()
        assert keep_file.is_file()


def test_cancel_during_ffmpeg_normalization_stage_cancels_immediately(tmp_path: Path) -> None:
    """Cancelling while FFmpeg normalization is running terminates immediately and cleans temp WAV."""
    demucs_script, align_script = _write_mock_workers(tmp_path)
    started_flag = tmp_path / "normalize_started.flag"
    mock_normalize_script = tmp_path / "mock_normalize.py"
    mock_normalize_script.write_text(
        """
import sys, time
from pathlib import Path

output_tmp_path = Path(sys.argv[2])
flag_path = Path(sys.argv[3])

output_tmp_path.parent.mkdir(parents=True, exist_ok=True)
output_tmp_path.write_bytes(b"RIFFpartial-normalized-wav")
flag_path.write_text("started", encoding="utf-8")

time.sleep(30.0)
""".strip(),
        encoding="utf-8",
    )

    settings = Settings(cache_dir=tmp_path / "cache")
    store = AudioStore(settings.cache_dir)
    manager = JobManager(
        store,
        cancel_grace_seconds=1.5,
        normalize_cmd_builder=lambda src, dst_tmp: [
            sys.executable,
            str(mock_normalize_script),
            str(src),
            str(dst_tmp),
            str(started_flag),
        ],
        demucs_cmd_builder=lambda inp, out: [
            sys.executable,
            str(demucs_script),
            str(inp),
            str(out),
            str(tmp_path / "c.txt"),
        ],
        align_cmd_builder=lambda req, out: [
            sys.executable,
            str(align_script),
            str(req),
            str(out),
            "0.0",
            "0",
            "",
        ],
    )
    app = create_app(settings, audio_store=store, job_manager=manager)
    wav_path = _make_test_wav(tmp_path / "normalize_cancel.wav")

    with TestClient(app) as client:
        audio_id = client.post(
            "/api/audio/upload",
            files={"file": ("normalize_cancel.wav", wav_path.read_bytes(), "audio/wav")},
        ).json()["audioId"]

        job_id = client.post(
            "/api/align",
            json={"audioId": audio_id, "useDemucs": False, "model": "tiny"},
        ).json()["jobId"]

        received: list[dict[str, Any]] = []
        preparing_seen = threading.Event()

        def consume_sse() -> None:
            with client.stream("GET", f"/api/jobs/{job_id}/events") as resp:
                for line in resp.iter_lines():
                    if line.startswith("data: "):
                        ev = json.loads(line[len("data: ") :])
                        received.append(ev)
                        if ev.get("stage") == "preparing_audio":
                            preparing_seen.set()

        reader = threading.Thread(target=consume_sse, daemon=True)
        reader.start()

        assert preparing_seen.wait(timeout=5.0), "Job never emitted preparing_audio stage"
        deadline = time.monotonic() + 5.0
        while not started_flag.exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        assert started_flag.exists(), "Mock normalize subprocess never started"

        entry_dir = store.get_entry_dir(audio_id)
        assert list(entry_dir.glob(".normalized.*.tmp.wav")), "Expected .normalized.*.tmp.wav during run"

        t0 = time.monotonic()
        cancel_resp = client.post(f"/api/jobs/{job_id}/cancel")
        elapsed = time.monotonic() - t0
        assert cancel_resp.status_code == 200
        assert cancel_resp.json()["jobId"] == job_id
        assert cancel_resp.json()["status"] == "cancelled"
        assert elapsed < 2.0, f"FFmpeg normalization cancel took too long: {elapsed:.2f}s"

        reader.join(timeout=5.0)
        assert not reader.is_alive(), "SSE stream did not close after normalization cancel"
        assert received[-1]["type"] == "cancelled"

        # Temp normalized file must be cleaned up and final normalized.wav must not exist
        assert list(entry_dir.glob(".*.tmp.*")) == []
        assert not (entry_dir / "normalized.wav").exists()


def test_normalized_wav_cache_reused_without_rerunning_ffmpeg(tmp_path: Path) -> None:
    """Once normalized.wav is cached, subsequent jobs skip normalize_cmd_builder."""
    demucs_script, align_script = _write_mock_workers(tmp_path)
    norm_counter = tmp_path / "norm_count.txt"
    mock_normalize_script = tmp_path / "mock_fast_normalize.py"
    mock_normalize_script.write_text(
        """
import shutil, sys
from pathlib import Path

src = Path(sys.argv[1])
dst_tmp = Path(sys.argv[2])
counter_file = Path(sys.argv[3])

count = int(counter_file.read_text()) if counter_file.exists() else 0
counter_file.write_text(str(count + 1))
shutil.copyfile(src, dst_tmp)
""".strip(),
        encoding="utf-8",
    )

    settings = Settings(cache_dir=tmp_path / "cache")
    store = AudioStore(settings.cache_dir)
    manager = JobManager(
        store,
        normalize_cmd_builder=lambda src, dst_tmp: [
            sys.executable,
            str(mock_normalize_script),
            str(src),
            str(dst_tmp),
            str(norm_counter),
        ],
        demucs_cmd_builder=lambda inp, out: [
            sys.executable,
            str(demucs_script),
            str(inp),
            str(out),
            str(tmp_path / "c.txt"),
        ],
        align_cmd_builder=lambda req, out: [
            sys.executable,
            str(align_script),
            str(req),
            str(out),
            "0.0",
            "0",
            "",
        ],
    )
    app = create_app(settings, audio_store=store, job_manager=manager)
    wav_path = _make_test_wav(tmp_path / "norm_cache.wav")

    with TestClient(app) as client:
        audio_id = client.post(
            "/api/audio/upload",
            files={"file": ("norm_cache.wav", wav_path.read_bytes(), "audio/wav")},
        ).json()["audioId"]

        j1 = client.post(
            "/api/align",
            json={"audioId": audio_id, "useDemucs": False, "model": "tiny"},
        ).json()["jobId"]
        events1 = _parse_sse_events(client, j1)
        assert events1[-1]["type"] == "completed"
        assert int(norm_counter.read_text()) == 1

        j2 = client.post(
            "/api/align",
            json={"audioId": audio_id, "useDemucs": False, "model": "tiny"},
        ).json()["jobId"]
        events2 = _parse_sse_events(client, j2)
        assert events2[-1]["type"] == "completed"
        assert int(norm_counter.read_text()) == 1
