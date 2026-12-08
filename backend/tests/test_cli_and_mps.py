"""Tests for backend CLI (`serve`/`setup`/`doctor`) and Apple Silicon MPS safety."""

from __future__ import annotations

import importlib.machinery
import io
import json
import os
import sys
import types
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from lyricslide_backend import cli
from lyricslide_backend import main as backend_main
from lyricslide_backend.aligners.stable_ts import _resolve_device as stable_ts_resolve_device
from lyricslide_backend.schemas import HealthResponse
from lyricslide_backend.workers import demucs_worker


def _make_fake_env(
    tmp_path: Path,
    *,
    device: str = "cpu",
    gpu_name: str | None = None,
    torch_available: bool = True,
    cuda_available: bool = False,
    mps_available: bool = False,
    stable_whisper_available: bool = True,
    demucs_available: bool = True,
    ffmpeg_available: bool = True,
) -> cli.EnvironmentInfo:
    whisper_dir = tmp_path / "whisper"
    demucs_dir = tmp_path / "torch_hub" / "checkpoints"
    vad_dir = tmp_path / "torch_hub"
    return cli.EnvironmentInfo(
        python_version="3.12.14",
        ffmpeg_available=ffmpeg_available,
        ffmpeg_path="/usr/bin/ffmpeg" if ffmpeg_available else None,
        torch_available=torch_available,
        torch_version="2.10.0" if torch_available else None,
        cuda_available=cuda_available,
        mps_available=mps_available,
        device=device,  # type: ignore[arg-type]
        gpu_name=gpu_name,
        demucs_available=demucs_available,
        stable_whisper_available=stable_whisper_available,
        whisper_cache_dir=whisper_dir,
        cached_whisper_models=[
            cli.CachedModelFile(
                name="large-v3-turbo",
                path=whisper_dir / "large-v3-turbo.pt",
                size_bytes=1_500_000_000,
            )
        ],
        demucs_cache_dir=demucs_dir,
        demucs_cached_files=[demucs_dir / "955717e8-8726e21a.th"],
        silero_vad_cache_dir=vad_dir,
        silero_vad_cached_dirs=[vad_dir / "snakers4_silero-vad_master"],
    )


# ---------------------------------------------------------------------------
# CLI argument parsing & subcommands
# ---------------------------------------------------------------------------


def test_cli_no_args_defaults_to_serve_backward_compat() -> None:
    parsed = cli.parse_args([])
    assert parsed.command == "serve"
    assert parsed.host is None
    assert parsed.port is None

    called: list[tuple[str, int]] = []
    exit_code = cli.main([], server_runner=lambda h, p: called.append((h, p)))
    assert exit_code == 0
    assert called == [("127.0.0.1", 8765)]


def test_cli_serve_custom_host_and_port() -> None:
    parsed = cli.parse_args(["serve", "--port", "9000"])
    assert parsed.command == "serve"
    assert parsed.port == 9000

    called: list[tuple[str, int]] = []
    exit_code = cli.main(
        ["serve", "--host", "0.0.0.0", "--port", "9000"],
        server_runner=lambda h, p: called.append((h, p)),
    )
    assert exit_code == 0
    assert called == [("0.0.0.0", 9000)]


def test_backend_main_run_enforces_single_worker(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}

    def fake_uvicorn_run(app: str, **kwargs: Any) -> None:
        captured["app"] = app
        captured.update(kwargs)

    monkeypatch.setattr(backend_main.uvicorn, "run", fake_uvicorn_run)
    backend_main.run(host="127.0.0.1", port=9123)
    assert captured == {
        "app": "lyricslide_backend.main:app",
        "host": "127.0.0.1",
        "port": 9123,
        "workers": 1,
    }


def test_cli_setup_parsing_and_mock_loaders_order(tmp_path: Path) -> None:
    parsed = cli.parse_args(["setup", "--model", "small", "--no-demucs"])
    assert parsed.command == "setup"
    assert parsed.models_append == ["small"]
    assert parsed.no_demucs is True
    assert parsed.no_vad is False
    assert parsed.check_only is False

    events: list[tuple[str, str]] = []
    loaders = cli.SetupLoaders(
        whisper=lambda name: events.append(("whisper", name)),
        demucs=lambda name: events.append(("demucs", name)),
        silero_vad=lambda: events.append(("vad", "silero_vad")),
    )
    stdout = io.StringIO()
    stderr = io.StringIO()
    env = _make_fake_env(tmp_path, device="mps", gpu_name="Apple Silicon (MPS)", mps_available=True)

    exit_code = cli.main(
        ["setup", "--model", "small", "--model", "large-v3-turbo", "--no-demucs"],
        setup_loaders=loaders,
        env_info=env,
        out=stdout,
        err_out=stderr,
    )
    assert exit_code == 0
    assert events == [
        ("whisper", "small"),
        ("whisper", "large-v3-turbo"),
        ("vad", "silero_vad"),
    ]
    output = stdout.getvalue()
    assert "Apple Silicon (MPS)" in output
    assert "Setup complete!" in output
    assert stderr.getvalue() == ""


def test_cli_setup_downloads_all_three_by_default_and_supports_models_flag(tmp_path: Path) -> None:
    events: list[tuple[str, str]] = []
    loaders = cli.SetupLoaders(
        whisper=lambda name: events.append(("whisper", name)),
        demucs=lambda name: events.append(("demucs", name)),
        silero_vad=lambda: events.append(("vad", "silero_vad")),
    )
    stdout = io.StringIO()
    stderr = io.StringIO()
    env = _make_fake_env(tmp_path)

    exit_code = cli.main(
        ["setup", "--models", "tiny,small", "small"],
        setup_loaders=loaders,
        env_info=env,
        out=stdout,
        err_out=stderr,
    )
    assert exit_code == 0
    assert events == [
        ("whisper", "tiny"),
        ("whisper", "small"),
        ("demucs", "htdemucs"),
        ("vad", "silero_vad"),
    ]


def test_cli_setup_check_only_does_not_invoke_loaders(tmp_path: Path) -> None:
    called: list[str] = []
    loaders = cli.SetupLoaders(
        whisper=lambda name: called.append(f"whisper:{name}"),
        demucs=lambda name: called.append(f"demucs:{name}"),
        silero_vad=lambda: called.append("vad"),
    )
    stdout = io.StringIO()
    stderr = io.StringIO()
    env = _make_fake_env(tmp_path)

    exit_code = cli.main(
        ["setup", "--check-only"],
        setup_loaders=loaders,
        env_info=env,
        out=stdout,
        err_out=stderr,
    )
    assert exit_code == 0
    assert called == []
    assert "Check-only mode complete" in stdout.getvalue()


def test_cli_setup_missing_ai_deps_returns_exit_code_1_with_guide(tmp_path: Path) -> None:
    stdout = io.StringIO()
    stderr = io.StringIO()
    env = _make_fake_env(
        tmp_path,
        torch_available=False,
        stable_whisper_available=False,
        demucs_available=False,
    )

    exit_code = cli.main(
        ["setup"],
        env_info=env,
        out=stdout,
        err_out=stderr,
    )
    assert exit_code == 1
    err_text = stderr.getvalue()
    assert "Missing required AI dependencies" in err_text
    assert "--extra ai" in err_text


def test_cli_setup_loader_import_error_and_runtime_error_handling(tmp_path: Path) -> None:
    env = _make_fake_env(tmp_path)

    # ModuleNotFoundError -> friendly [ai] guide and exit code 1
    err_import = io.StringIO()
    code_import = cli.main(
        ["setup", "--no-demucs", "--no-vad"],
        setup_loaders=cli.SetupLoaders(
            whisper=lambda _name: (_ for _ in ()).throw(ModuleNotFoundError("No module named 'stable_whisper'"))
        ),
        env_info=env,
        out=io.StringIO(),
        err_out=err_import,
    )
    assert code_import == 1
    assert "--extra ai" in err_import.getvalue()

    # RuntimeError -> error message and exit code 1
    err_runtime = io.StringIO()
    code_runtime = cli.main(
        ["setup", "--no-demucs", "--no-vad"],
        setup_loaders=cli.SetupLoaders(
            whisper=lambda _name: (_ for _ in ()).throw(RuntimeError("checksum mismatch"))
        ),
        env_info=env,
        out=io.StringIO(),
        err_out=err_runtime,
    )
    assert code_runtime == 1
    assert "checksum mismatch" in err_runtime.getvalue()


def test_cli_doctor_and_cache_inspection(tmp_path: Path) -> None:
    whisper_dir = tmp_path / "whisper_cache"
    whisper_dir.mkdir()
    (whisper_dir / "small.pt").write_bytes(b"123456")

    hub_dir = tmp_path / "torch_hub"
    (hub_dir / "checkpoints").mkdir(parents=True)
    (hub_dir / "checkpoints" / "htdemucs.th").write_bytes(b"abc")
    (hub_dir / "snakers4_silero-vad_master").mkdir(parents=True)

    env = cli.inspect_environment(whisper_cache_dir=whisper_dir, torch_hub_dir=hub_dir)
    assert [m.name for m in env.cached_whisper_models] == ["small"]
    assert env.demucs_cached is True
    assert env.silero_vad_cached is True

    stdout = io.StringIO()
    exit_code = cli.main(["doctor"], env_info=env, out=stdout)
    assert exit_code == 0
    text = stdout.getvalue()
    assert "LyricSlide Backend Doctor" in text
    assert "FFmpeg:" in text
    assert "PyTorch:" in text
    assert "CUDA:" in text
    assert "MPS:" in text
    assert "small (small.pt" in text
    assert "Demucs Cache:    cached (1 checkpoint file(s))" in text
    assert "Silero VAD:      cached (snakers4_silero-vad_master)" in text


# ---------------------------------------------------------------------------
# /api/health Apple Silicon MPS schema validation
# ---------------------------------------------------------------------------


def _make_fake_torch_module(*, cuda: bool, mps: bool, gpu_name: str = "Fake GPU") -> Any:
    fake_torch = types.ModuleType("torch")
    fake_torch.__spec__ = importlib.machinery.ModuleSpec("torch", loader=None)
    fake_cuda = types.SimpleNamespace(
        is_available=lambda: cuda,
        get_device_name=lambda _idx: gpu_name,
        synchronize=lambda _idx=0: None,
    )
    fake_mps_backend = types.SimpleNamespace(is_available=lambda: mps)
    fake_backends = types.SimpleNamespace(mps=fake_mps_backend)
    fake_torch.cuda = fake_cuda  # type: ignore[attr-defined]
    fake_torch.backends = fake_backends  # type: ignore[attr-defined]
    fake_torch.mps = types.SimpleNamespace(synchronize=lambda: None)  # type: ignore[attr-defined]
    return fake_torch


def test_health_endpoint_reports_mps_and_validates_schema(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_torch = _make_fake_torch_module(cuda=False, mps=True)
    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    monkeypatch.setattr(backend_main.importlib.util, "find_spec", lambda name: object() if name == "torch" else None)

    assert backend_main.detect_device() == ("mps", "Apple Silicon (MPS)")

    client = TestClient(backend_main.create_app())
    response = client.get("/api/health")
    assert response.status_code == 200
    payload = response.json()
    assert payload["device"] == "mps"
    assert payload["gpuName"] == "Apple Silicon (MPS)"

    validated = HealthResponse.model_validate(payload)
    assert validated.device == "mps"
    assert validated.gpu_name == "Apple Silicon (MPS)"


# ---------------------------------------------------------------------------
# stable-ts device resolution (intentionally skips MPS on auto)
# ---------------------------------------------------------------------------


def test_stable_ts_resolve_device_skips_mps_on_auto(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_torch = _make_fake_torch_module(cuda=False, mps=True)
    monkeypatch.setitem(sys.modules, "torch", fake_torch)

    assert stable_ts_resolve_device("auto") == "cpu"
    assert stable_ts_resolve_device("cpu") == "cpu"
    assert stable_ts_resolve_device("cuda") == "cuda"


# ---------------------------------------------------------------------------
# Demucs worker device selection & MPS -> CPU automatic fallback
# ---------------------------------------------------------------------------


def test_demucs_select_device_priority_and_mps_fallback_env(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("PYTORCH_ENABLE_MPS_FALLBACK", raising=False)

    torch_cuda = _make_fake_torch_module(cuda=True, mps=True)
    assert demucs_worker.select_device(torch_cuda, "auto") == "cuda"

    torch_mps = _make_fake_torch_module(cuda=False, mps=True)
    assert demucs_worker.select_device(torch_mps, "auto") == "mps"
    assert os.environ.get("PYTORCH_ENABLE_MPS_FALLBACK") == "1"

    torch_cpu = _make_fake_torch_module(cuda=False, mps=False)
    assert demucs_worker.select_device(torch_cpu, "auto") == "cpu"

    monkeypatch.delenv("PYTORCH_ENABLE_MPS_FALLBACK", raising=False)
    assert demucs_worker.select_device(torch_cpu, "mps") == "mps"
    assert os.environ.get("PYTORCH_ENABLE_MPS_FALLBACK") == "1"
    assert demucs_worker.select_device(torch_mps, "cpu") == "cpu"


class _FakeTensor:
    def __init__(self, array: np.ndarray) -> None:
        self._array = array

    def detach(self) -> _FakeTensor:
        return self

    def cpu(self) -> _FakeTensor:
        return self

    def numpy(self) -> np.ndarray:
        return self._array


class _FakeSources:
    def __init__(self, vocals: np.ndarray) -> None:
        self._vocals = vocals

    def __getitem__(self, key: tuple[int, int]) -> _FakeTensor:
        return _FakeTensor(self._vocals)


def _install_fake_demucs_stack(
    monkeypatch: pytest.MonkeyPatch,
    *,
    fail_model_to_mps: bool = False,
    fail_apply_on_mps: bool = False,
) -> dict[str, list[str]]:
    import contextlib

    calls: dict[str, list[str]] = {"model_to": [], "apply_device": []}

    class FakeModel:
        samplerate = 16000
        sources = ["drums", "bass", "other", "vocals"]

        def to(self, device: str) -> FakeModel:
            calls["model_to"].append(device)
            if fail_model_to_mps and device == "mps":
                raise RuntimeError("MPS backend failed to allocate tensor")
            return self

        def eval(self) -> FakeModel:
            return self

    fake_torch = _make_fake_torch_module(cuda=False, mps=True)
    fake_torch.from_numpy = lambda arr: types.SimpleNamespace(unsqueeze=lambda _dim: arr)
    fake_torch.inference_mode = contextlib.nullcontext

    def fake_apply_model(_model: Any, mix: np.ndarray, *, device: str, **_kwargs: Any) -> _FakeSources:
        calls["apply_device"].append(device)
        if fail_apply_on_mps and device == "mps":
            raise NotImplementedError("aten::complex_op not implemented for MPS")
        # mix has shape (2, samples)
        return _FakeSources(mix * 0.5)

    demucs_pkg = types.ModuleType("demucs")
    demucs_pretrained = types.ModuleType("demucs.pretrained")
    demucs_pretrained.get_model = lambda _name: FakeModel()  # type: ignore[attr-defined]
    demucs_apply = types.ModuleType("demucs.apply")
    demucs_apply.apply_model = fake_apply_model  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    monkeypatch.setitem(sys.modules, "demucs", demucs_pkg)
    monkeypatch.setitem(sys.modules, "demucs.pretrained", demucs_pretrained)
    monkeypatch.setitem(sys.modules, "demucs.apply", demucs_apply)
    return calls


def _write_test_wav(path: Path, samplerate: int = 16000, frames: int = 1600) -> None:
    audio = np.zeros((frames, 2), dtype=np.float32)
    audio[:, 0] = 0.25
    audio[:, 1] = -0.25
    sf.write(str(path), audio, samplerate, subtype="PCM_16")


def test_demucs_worker_falls_back_to_cpu_when_apply_model_fails_on_mps(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _install_fake_demucs_stack(monkeypatch, fail_apply_on_mps=True)
    input_wav = tmp_path / "input.wav"
    output_wav = tmp_path / "vocals.wav"
    _write_test_wav(input_wav)

    events_buf = io.StringIO()
    result = demucs_worker.run_demucs_separation(
        input_wav,
        output_wav,
        device_preference="auto",
        event_stream=events_buf,
    )

    assert result["device"] == "cpu"
    assert output_wav.exists()
    assert calls["model_to"] == ["mps", "cpu"]
    assert calls["apply_device"] == ["mps", "cpu"]

    emitted = [json.loads(line) for line in events_buf.getvalue().splitlines() if line.strip()]
    assert any("falling back to cpu" in ev["message"].lower() for ev in emitted)


def test_demucs_worker_falls_back_to_cpu_when_model_to_mps_fails(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _install_fake_demucs_stack(monkeypatch, fail_model_to_mps=True)
    input_wav = tmp_path / "input.wav"
    output_wav = tmp_path / "vocals.wav"
    _write_test_wav(input_wav)

    events_buf = io.StringIO()
    result = demucs_worker.run_demucs_separation(
        input_wav,
        output_wav,
        device_preference="mps",
        event_stream=events_buf,
    )

    assert result["device"] == "cpu"
    assert output_wav.exists()
    assert calls["model_to"] == ["mps", "cpu"]
    assert calls["apply_device"] == ["cpu"]

    emitted = [json.loads(line) for line in events_buf.getvalue().splitlines() if line.strip()]
    assert any("falling back to cpu" in ev["message"].lower() for ev in emitted)


def test_demucs_worker_runs_on_mps_when_no_error(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _install_fake_demucs_stack(monkeypatch)
    input_wav = tmp_path / "input.wav"
    output_wav = tmp_path / "vocals.wav"
    _write_test_wav(input_wav)

    result = demucs_worker.run_demucs_separation(
        input_wav,
        output_wav,
        device_preference="auto",
        event_stream=io.StringIO(),
    )

    assert result["device"] == "mps"
    assert output_wav.exists()
    assert calls["model_to"] == ["mps"]
    assert calls["apply_device"] == ["mps"]
