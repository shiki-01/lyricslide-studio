"""Isolated Stage 1 subprocess worker: Demucs vocal stem separation.

Run via:
    python -m lyricslide_backend.workers.demucs_worker --input <wav> --output <vocals.wav>

Emits JSON Lines progress events to stdout and exits immediately upon writing the
output WAV so the OS/CUDA driver releases 100% of VRAM before Stage 2 starts.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import signal
import sys
from pathlib import Path
from types import FrameType
from typing import Any, TextIO


def _handle_sigterm(signum: int, _frame: FrameType | None) -> None:
    raise SystemExit(128 + signum)


def _install_signal_handlers() -> None:
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_sigterm)


def _emit_json(stream: TextIO, payload: dict[str, Any]) -> None:
    stream.write(json.dumps(payload, ensure_ascii=False) + "\n")
    stream.flush()


def select_device(torch_module: Any, device_preference: str = "auto") -> str:
    """Resolve Demucs execution device (`cuda` -> `mps` -> `cpu` when `auto`)."""
    if device_preference in ("cuda", "mps", "cpu"):
        if device_preference == "mps":
            os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
        return device_preference

    if torch_module.cuda.is_available():
        return "cuda"

    mps_backend = getattr(getattr(torch_module, "backends", None), "mps", None)
    if mps_backend is not None and mps_backend.is_available():
        os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
        return "mps"

    return "cpu"


def run_demucs_separation(
    input_path: Path,
    output_path: Path,
    *,
    model_name: str = "htdemucs",
    device_preference: str = "auto",
    event_stream: TextIO | None = None,
) -> dict[str, Any]:
    """Separate vocals using Demucs + soundfile + soxr (proven S1c pipeline)."""
    out_stream = event_stream or sys.stdout

    def emit_progress(stage: str, progress: float, message: str) -> None:
        _emit_json(
            out_stream,
            {
                "type": "progress",
                "stage": stage,
                "progress": round(progress, 4),
                "message": message,
            },
        )

    emit_progress(
        "demucs_loading",
        0.05,
        f"Loading Demucs model '{model_name}'...",
    )

    if device_preference in ("auto", "mps"):
        # Enable CPU op fallback for unsupported MPS operators before PyTorch initializes MPS.
        os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

    with contextlib.redirect_stdout(sys.stderr):
        import numpy as np
        import soundfile as sf
        import soxr
        import torch
        from demucs.apply import apply_model
        from demucs.pretrained import get_model

        device = select_device(torch, device_preference)

        model = get_model(model_name)
        if device == "mps":
            try:
                model.to(device)
            except Exception as exc:
                emit_progress(
                    "demucs_loading",
                    0.15,
                    f"MPS model load failed ({exc}); falling back to cpu...",
                )
                device = "cpu"
                model.to(device)
        else:
            model.to(device)
        model.eval()

        emit_progress(
            "demucs_loading",
            0.20,
            f"Loaded '{model_name}' on {device}; preparing audio waveform...",
        )

        wav_np, sr = sf.read(str(input_path), dtype="float32", always_2d=True)
        if sr != model.samplerate:
            wav_np = soxr.resample(wav_np, sr, model.samplerate)
            sr = model.samplerate

        if wav_np.shape[1] == 1:
            wav_np = np.repeat(wav_np, 2, axis=1)
        elif wav_np.shape[1] > 2:
            wav_np = wav_np[:, :2]

        mix = torch.from_numpy(wav_np.T.copy()).unsqueeze(0)  # (1, 2, samples)

        emit_progress(
            "demucs_running",
            0.35,
            f"Separating vocals on {device}...",
        )

        def _run_apply(target_device: str) -> Any:
            with torch.inference_mode():
                out = apply_model(
                    model,
                    mix,
                    device=target_device,
                    shifts=1,
                    split=True,
                    overlap=0.25,
                    progress=False,
                )
            if target_device == "cuda":
                torch.cuda.synchronize(0)
            elif target_device == "mps":
                mps_mod = getattr(torch, "mps", None)
                if mps_mod is not None and hasattr(mps_mod, "synchronize"):
                    mps_mod.synchronize()
            return out

        if device == "mps":
            try:
                sources = _run_apply("mps")
            except Exception as exc:
                emit_progress(
                    "demucs_running",
                    0.40,
                    f"MPS separation failed ({exc}); falling back to cpu...",
                )
                device = "cpu"
                model.to("cpu")
                sources = _run_apply("cpu")
        else:
            sources = _run_apply(device)

        emit_progress(
            "demucs_running",
            0.90,
            "Writing vocal stem WAV...",
        )

        vocals_idx = model.sources.index("vocals")
        vocals = sources[0, vocals_idx].detach().cpu().numpy().T  # (samples, channels)
        peak_amp = float(np.max(np.abs(vocals))) if vocals.size else 0.0
        if peak_amp > 1.0:
            vocals = vocals / peak_amp * 0.99

        output_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = output_path.with_name(f".{output_path.stem}.{os.getpid()}.tmp.wav")
        try:
            sf.write(str(tmp_path), vocals, sr, subtype="PCM_16")
            os.replace(tmp_path, output_path)
        finally:
            tmp_path.unlink(missing_ok=True)

    duration_ms = max(0, round(vocals.shape[0] / sr * 1000)) if sr > 0 else 0
    return {
        "vocalsPath": str(output_path),
        "sampleRate": int(sr),
        "durationMs": duration_ms,
        "device": device,
        "model": model_name,
    }


def main(argv: list[str] | None = None) -> int:
    _install_signal_handlers()
    parser = argparse.ArgumentParser(description="LyricSlide Demucs vocal separation worker")
    parser.add_argument("--input", type=Path, required=True, help="Input WAV path")
    parser.add_argument("--output", type=Path, required=True, help="Output vocals WAV path")
    parser.add_argument("--model", default="htdemucs", help="Demucs model name")
    parser.add_argument(
        "--device",
        choices=["auto", "cuda", "mps", "cpu"],
        default="auto",
        help="Execution device preference",
    )
    args = parser.parse_args(argv)

    real_stdout = sys.stdout
    try:
        result = run_demucs_separation(
            args.input,
            args.output,
            model_name=args.model,
            device_preference=args.device,
            event_stream=real_stdout,
        )
        _emit_json(real_stdout, {"type": "result", **result})
        return 0
    except Exception as exc:
        _emit_json(real_stdout, {"type": "error", "message": str(exc)})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
