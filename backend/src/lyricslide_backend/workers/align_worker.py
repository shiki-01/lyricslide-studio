"""Isolated Stage 2 subprocess worker: stable-ts forced alignment / transcription.

Run via:
    python -m lyricslide_backend.workers.align_worker --request <req.json> --output <res.json>

Emits JSON Lines progress events (`align_loading`, `align_running`, `postprocessing`)
to stdout, writes the serialized `AlignResult` JSON atomically to `--output`, and
exits so the OS/CUDA driver releases 100% of VRAM.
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

from lyricslide_backend.aligners.stable_ts import StableTsAligner
from lyricslide_backend.postprocess import resolve_input_lines
from lyricslide_backend.schemas import AlignLineInput


def _handle_sigterm(signum: int, _frame: FrameType | None) -> None:
    raise SystemExit(128 + signum)


def _install_signal_handlers() -> None:
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_sigterm)


def _emit_json(stream: TextIO, payload: dict[str, Any]) -> None:
    stream.write(json.dumps(payload, ensure_ascii=False) + "\n")
    stream.flush()


def run_alignment_worker(
    request_path: Path,
    output_path: Path,
    *,
    event_stream: TextIO | None = None,
) -> dict[str, Any]:
    out_stream = event_stream or sys.stdout
    req_data = json.loads(request_path.read_text(encoding="utf-8"))

    audio_path = Path(req_data["audioPath"])
    raw_lines = req_data.get("lines")
    parsed_lines = (
        [AlignLineInput.model_validate(item) for item in raw_lines]
        if raw_lines is not None
        else None
    )
    lyrics_text = req_data.get("lyricsText")
    input_lines = resolve_input_lines(parsed_lines, lyrics_text)

    language = str(req_data.get("language", "ja"))
    model_name = str(req_data.get("model", "large-v3-turbo"))
    mode = str(req_data.get("mode", "full"))
    granularity = str(req_data.get("granularity", "word"))
    if mode not in ("full", "words-only"):
        raise ValueError(f"Unsupported align mode: {mode}")
    if granularity not in ("word", "char"):
        raise ValueError(f"Unsupported word granularity: {granularity}")
    use_vad = bool(req_data.get("useVad", True))
    end_timestamp_mode = req_data.get("endTimestampMode", "gap")
    gap_threshold_ms = int(req_data.get("gapThresholdMs", 1500))
    duration_ms = int(req_data.get("durationMs", 0))
    has_vocals = bool(req_data.get("hasVocals", False))
    vocals_url = req_data.get("vocalsUrl")
    device = str(req_data.get("device", "auto"))

    def on_progress(stage: str, progress: float, message: str) -> None:
        _emit_json(
            out_stream,
            {
                "type": "progress",
                "stage": stage,
                "progress": round(progress, 4),
                "message": message,
            },
        )

    aligner = StableTsAligner(device=device)
    with contextlib.redirect_stdout(sys.stderr):
        result = aligner.align(
            audio_path,
            input_lines,
            language=language,
            model=model_name,
            use_vad=use_vad,
            end_timestamp_mode=end_timestamp_mode,
            gap_threshold_ms=gap_threshold_ms,
            mode=mode,  # type: ignore[arg-type]
            granularity=granularity,  # type: ignore[arg-type]
            progress_callback=on_progress,
            duration_ms=duration_ms,
            has_vocals=has_vocals,
            vocals_url=vocals_url,
        )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_name(f".{output_path.stem}.{os.getpid()}.tmp.json")
    try:
        tmp_path.write_text(
            json.dumps(result.model_dump(by_alias=True), ensure_ascii=False),
            encoding="utf-8",
        )
        os.replace(tmp_path, output_path)
    finally:
        tmp_path.unlink(missing_ok=True)

    return {
        "outputPath": str(output_path),
        "lineCount": len(result.lines),
    }


def main(argv: list[str] | None = None) -> int:
    _install_signal_handlers()
    parser = argparse.ArgumentParser(description="LyricSlide alignment worker")
    parser.add_argument("--request", type=Path, required=True, help="Request JSON path")
    parser.add_argument("--output", type=Path, required=True, help="Result JSON path")
    args = parser.parse_args(argv)

    real_stdout = sys.stdout
    try:
        summary = run_alignment_worker(
            args.request,
            args.output,
            event_stream=real_stdout,
        )
        _emit_json(real_stdout, {"type": "result", **summary})
        return 0
    except Exception as exc:
        _emit_json(real_stdout, {"type": "error", "message": str(exc)})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
