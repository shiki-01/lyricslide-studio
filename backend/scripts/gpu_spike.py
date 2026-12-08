"""Two-stage GPU feasibility spike for LyricSlide Studio.

Validates on RTX 3060 Ti (8GB VRAM) that:
  1. Stage 1 (isolated subprocess): Demucs `htdemucs` extracts the vocal stem on CUDA
     and saves it via `soundfile` (bypassing `torchaudio.save` / `torchcodec`).
     Process exit releases 100% of VRAM.
  2. Stage 2 (isolated subprocess): `stable-ts` loads Whisper (`large-v3-turbo` by
     default) on CUDA and runs `model.align(..., language="ja", original_split=True,
     vad=True)` without OOM.

Usage:
    uv --directory backend run python scripts/gpu_spike.py
    uv --directory backend run python scripts/gpu_spike.py --model tiny
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

RESULT_MARKER = "__GPU_SPIKE_RESULT__:"
SAMPLE_LYRICS = "テストの歌詞です\n二行目の歌詞です"


def _mib(num_bytes: int) -> float:
    return round(num_bytes / (1024 * 1024), 2)


def generate_test_wav(output_path: Path, duration_sec: int = 10) -> None:
    """Generate a 10s 44.1kHz stereo 16-bit PCM test WAV using FFmpeg."""
    # Amplitude-modulated dual-tone signal with brief quiet intervals so both
    # Demucs and Silero VAD receive non-trivial audio waveforms.
    filter_expr = (
        "aevalsrc="
        "0.25*sin(2*PI*220*t)*(0.5+0.5*sin(2*PI*0.6*t))"
        "+0.15*sin(2*PI*440*t)*(0.5+0.5*cos(2*PI*1.1*t))"
        "|0.25*sin(2*PI*220*t)*(0.5+0.5*sin(2*PI*0.6*t))"
        "+0.15*sin(2*PI*330*t)*(0.5+0.5*cos(2*PI*0.9*t))"
        f":s=44100:d={duration_sec}"
    )
    cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        filter_expr,
        "-ac",
        "2",
        "-ar",
        "44100",
        "-c:a",
        "pcm_s16le",
        str(output_path),
    ]
    subprocess.run(cmd, check=True)


def run_stage_demucs(input_path: Path, vocals_path: Path) -> dict[str, Any]:
    """Stage 1: Run Demucs htdemucs on CUDA and write vocals WAV via soundfile."""
    import numpy as np
    import soundfile as sf
    import soxr
    import torch
    from demucs.apply import apply_model
    from demucs.pretrained import get_model

    if not torch.cuda.is_available():
        raise RuntimeError("CUDA is not available in Stage 1 (Demucs).")

    t0 = time.perf_counter()
    free_before, total_vram = torch.cuda.mem_get_info(0)
    torch.cuda.reset_peak_memory_stats(0)

    t_load0 = time.perf_counter()
    model = get_model("htdemucs")
    model.to("cuda")
    model.eval()
    load_sec = time.perf_counter() - t_load0

    # Load audio via soundfile (avoids torchaudio/torchcodec backend issues)
    wav_np, sr = sf.read(str(input_path), dtype="float32", always_2d=True)
    if sr != model.samplerate:
        wav_np = soxr.resample(wav_np, sr, model.samplerate)
        sr = model.samplerate

    # Ensure stereo (channels, samples)
    if wav_np.shape[1] == 1:
        wav_np = np.repeat(wav_np, 2, axis=1)
    elif wav_np.shape[1] > 2:
        wav_np = wav_np[:, :2]

    mix = torch.from_numpy(wav_np.T.copy()).unsqueeze(0)  # (1, 2, samples)

    t_infer0 = time.perf_counter()
    with torch.inference_mode():
        sources = apply_model(
            model,
            mix,
            device="cuda",
            shifts=1,
            split=True,
            overlap=0.25,
            progress=False,
        )
    torch.cuda.synchronize(0)
    infer_sec = time.perf_counter() - t_infer0

    vocals_idx = model.sources.index("vocals")
    vocals = sources[0, vocals_idx].detach().cpu().numpy().T  # (samples, channels)
    peak_amp = float(np.max(np.abs(vocals))) if vocals.size else 0.0
    if peak_amp > 1.0:
        vocals = vocals / peak_amp * 0.99

    sf.write(str(vocals_path), vocals, sr, subtype="PCM_16")

    peak_alloc = torch.cuda.max_memory_allocated(0)
    peak_reserved = torch.cuda.max_memory_reserved(0)
    free_after, _ = torch.cuda.mem_get_info(0)
    total_sec = time.perf_counter() - t0

    return {
        "stage": "demucs",
        "model": "htdemucs",
        "gpuName": torch.cuda.get_device_name(0),
        "sampleRate": sr,
        "vocalsPath": str(vocals_path),
        "vocalsBytes": vocals_path.stat().st_size,
        "vocalsDurationSec": round(vocals.shape[0] / sr, 3),
        "loadSec": round(load_sec, 3),
        "inferSec": round(infer_sec, 3),
        "totalSec": round(total_sec, 3),
        "vramTotalMiB": _mib(total_vram),
        "vramFreeBeforeMiB": _mib(free_before),
        "vramFreeAfterMiB": _mib(free_after),
        "peakAllocatedMiB": _mib(peak_alloc),
        "peakReservedMiB": _mib(peak_reserved),
    }


def run_stage_align(
    audio_path: Path,
    model_name: str,
    lyrics: str,
    language: str,
) -> dict[str, Any]:
    """Stage 2: Run stable-ts forced alignment on CUDA with VAD + original_split."""
    import stable_whisper
    import torch

    if not torch.cuda.is_available():
        raise RuntimeError("CUDA is not available in Stage 2 (stable-ts).")

    t0 = time.perf_counter()
    free_before, total_vram = torch.cuda.mem_get_info(0)
    torch.cuda.reset_peak_memory_stats(0)

    t_load0 = time.perf_counter()
    model = stable_whisper.load_model(model_name, device="cuda")
    torch.cuda.synchronize(0)
    load_sec = time.perf_counter() - t_load0

    t_align0 = time.perf_counter()
    result = model.align(
        str(audio_path),
        lyrics,
        language=language,
        original_split=True,
        vad=True,
    )
    torch.cuda.synchronize(0)
    align_sec = time.perf_counter() - t_align0

    peak_alloc = torch.cuda.max_memory_allocated(0)
    peak_reserved = torch.cuda.max_memory_reserved(0)
    free_after, _ = torch.cuda.mem_get_info(0)
    total_sec = time.perf_counter() - t0

    segments_summary: list[dict[str, Any]] = []
    if result is not None:
        for seg in result.segments:
            words_summary = [
                {
                    "word": w.word,
                    "start": round(float(w.start), 3),
                    "end": round(float(w.end), 3),
                    "probability": round(float(w.probability), 4),
                }
                for w in (seg.words or [])
            ]
            segments_summary.append(
                {
                    "text": seg.text,
                    "start": round(float(seg.start), 3),
                    "end": round(float(seg.end), 3),
                    "wordCount": len(words_summary),
                    "words": words_summary,
                }
            )

    return {
        "stage": "align",
        "model": model_name,
        "language": language,
        "gpuName": torch.cuda.get_device_name(0),
        "loadSec": round(load_sec, 3),
        "alignSec": round(align_sec, 3),
        "totalSec": round(total_sec, 3),
        "vramTotalMiB": _mib(total_vram),
        "vramFreeBeforeMiB": _mib(free_before),
        "vramFreeAfterMiB": _mib(free_after),
        "peakAllocatedMiB": _mib(peak_alloc),
        "peakReservedMiB": _mib(peak_reserved),
        "resultIsNone": result is None,
        "segmentCount": len(segments_summary),
        "segments": segments_summary,
    }


def _invoke_subprocess_stage(args: list[str]) -> dict[str, Any]:
    cmd = [sys.executable, str(Path(__file__).resolve()), *args]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(
            f"Subprocess failed (exit {proc.returncode}): {' '.join(cmd)}\n"
            f"--- STDOUT ---\n{proc.stdout}\n--- STDERR ---\n{proc.stderr}"
        )

    for line in reversed(proc.stdout.splitlines()):
        if line.startswith(RESULT_MARKER):
            return json.loads(line[len(RESULT_MARKER) :])

    raise RuntimeError(
        f"Subprocess did not emit result marker.\n"
        f"--- STDOUT ---\n{proc.stdout}\n--- STDERR ---\n{proc.stderr}"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="LyricSlide Studio GPU 2-stage spike")
    parser.add_argument(
        "--stage",
        choices=["all", "demucs", "align"],
        default="all",
        help="Execution mode (default: all, orchestrating two isolated subprocesses).",
    )
    parser.add_argument("--input", type=Path, help="Input WAV path (internal stage arg).")
    parser.add_argument("--output", type=Path, help="Output WAV path (internal stage arg).")
    parser.add_argument(
        "--model",
        default="large-v3-turbo",
        help="Whisper model name for stable-ts Stage 2 (default: large-v3-turbo).",
    )
    parser.add_argument("--language", default="ja", help="Language code for alignment.")
    parser.add_argument("--duration", type=int, default=10, help="Test WAV duration (sec).")
    args = parser.parse_args()

    if args.stage == "demucs":
        if not args.input or not args.output:
            raise SystemExit("--input and --output are required for --stage demucs")
        result = run_stage_demucs(args.input, args.output)
        print(f"{RESULT_MARKER}{json.dumps(result, ensure_ascii=False)}")
        return 0

    if args.stage == "align":
        if not args.input:
            raise SystemExit("--input is required for --stage align")
        result = run_stage_align(args.input, args.model, SAMPLE_LYRICS, args.language)
        print(f"{RESULT_MARKER}{json.dumps(result, ensure_ascii=False)}")
        return 0

    # Orchestrator mode: temp dir under /tmp, automatically deleted on exit.
    with tempfile.TemporaryDirectory(prefix="lyricslide_gpu_spike_", dir="/tmp") as tmp:
        tmp_dir = Path(tmp)
        input_wav = tmp_dir / "test_input_10s.wav"
        vocals_wav = tmp_dir / "vocals.wav"

        print(f"[Orchestrator] Generating {args.duration}s 44.1kHz stereo WAV in {tmp_dir}...")
        generate_test_wav(input_wav, duration_sec=args.duration)

        print("[Orchestrator] Starting Stage 1 subprocess: Demucs (htdemucs, CUDA)...")
        stage1 = _invoke_subprocess_stage(
            ["--stage", "demucs", "--input", str(input_wav), "--output", str(vocals_wav)]
        )
        print("[Stage 1 Complete]")
        print(json.dumps(stage1, ensure_ascii=False, indent=2))

        print(
            f"[Orchestrator] Starting Stage 2 subprocess: stable-ts ({args.model}, CUDA, vad=True, original_split=True)..."
        )
        stage2 = _invoke_subprocess_stage(
            [
                "--stage",
                "align",
                "--input",
                str(vocals_wav),
                "--model",
                args.model,
                "--language",
                args.language,
            ]
        )
        print("[Stage 2 Complete]")
        print(json.dumps(stage2, ensure_ascii=False, indent=2))

        summary = {
            "status": "ok",
            "stage1_demucs": {
                "totalSec": stage1["totalSec"],
                "loadSec": stage1["loadSec"],
                "inferSec": stage1["inferSec"],
                "peakAllocatedMiB": stage1["peakAllocatedMiB"],
                "peakReservedMiB": stage1["peakReservedMiB"],
            },
            "stage2_align": {
                "model": stage2["model"],
                "totalSec": stage2["totalSec"],
                "loadSec": stage2["loadSec"],
                "alignSec": stage2["alignSec"],
                "peakAllocatedMiB": stage2["peakAllocatedMiB"],
                "peakReservedMiB": stage2["peakReservedMiB"],
                "segmentCount": stage2["segmentCount"],
                "resultIsNone": stage2["resultIsNone"],
            },
        }
        print("[Summary]")
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
