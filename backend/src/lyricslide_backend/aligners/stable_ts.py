"""stable-ts (Whisper forced alignment & transcription) engine implementation."""

from __future__ import annotations

import importlib.util
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

from lyricslide_backend.aligners.base import (
    AlignerCancelledError,
    AlignerEngine,
    AlignerUnavailableError,
    ProgressCallback,
)
from lyricslide_backend.postprocess import (
    extract_vad_segments,
    normalize_for_lyricslide,
    prepare_lines_for_alignment,
    rebind_aligned_lines,
)
from lyricslide_backend.schemas import (
    AlignLineInput,
    AlignResult,
    EndTimestampMode,
)

ModelLoader = Callable[[str, str], Any]


def _resolve_device(preferred: str = "auto") -> str:
    """Resolve alignment device.

    Explicit ``"cuda"`` or ``"cpu"`` preferences are respected directly.
    When ``preferred == "auto"``, only ``"cuda"`` -> ``"cpu"`` is selected:
    Apple Silicon MPS is intentionally skipped because ``stable-ts`` (OpenAI
    Whisper DTW alignment) frequently hits unimplemented MPS ops or produces
    NaN timestamps on PyTorch MPS.
    """
    if preferred in ("cuda", "cpu"):
        return preferred
    if importlib.util.find_spec("torch") is None:
        return "cpu"
    try:
        import torch  # type: ignore[import-not-found]

        # Intentionally resolve `auto` as `cuda` -> `cpu` (never `mps`):
        # Whisper DTW alignment in stable-ts is prone to unimplemented ops / NaNs on MPS.
        return "cuda" if torch.cuda.is_available() else "cpu"
    except Exception:
        return "cpu"


def _default_model_loader(model_name: str, device: str) -> Any:
    import stable_whisper  # type: ignore[import-not-found]

    return stable_whisper.load_model(model_name, device=device)


def _probe_duration_ms_fallback(audio_path: Path) -> int:
    try:
        import soundfile as sf  # type: ignore[import-not-found]

        info = sf.info(str(audio_path))
        if info.samplerate > 0:
            return max(0, round(info.frames / info.samplerate * 1000))
    except Exception:
        pass
    return 0


def _serialize_whisper_result(
    result: Any,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if result is None:
        return [], []

    raw_segments: list[dict[str, Any]] = []
    for seg in getattr(result, "segments", None) or []:
        words_data: list[dict[str, Any]] = []
        for w in getattr(seg, "words", None) or []:
            words_data.append(
                {
                    "word": str(getattr(w, "word", "")),
                    "start": float(getattr(w, "start", 0.0)),
                    "end": float(getattr(w, "end", 0.0)),
                    "probability": float(getattr(w, "probability", 0.0)),
                }
            )
        raw_segments.append(
            {
                "text": str(getattr(seg, "text", "")),
                "start": float(getattr(seg, "start", 0.0)),
                "end": float(getattr(seg, "end", 0.0)),
                "words": words_data,
            }
        )

    nonspeech: list[dict[str, Any]] = []
    raw_nonspeech = getattr(result, "nonspeech_sections", None) or []
    for item in raw_nonspeech:
        if isinstance(item, dict) and "start" in item and "end" in item:
            nonspeech.append(
                {"start": float(item["start"]), "end": float(item["end"])}
            )
    return raw_segments, nonspeech


class StableTsAligner(AlignerEngine):
    """AlignerEngine backed by `stable-ts` (stable_whisper)."""

    def __init__(
        self,
        *,
        device: str = "auto",
        model_loader: ModelLoader | None = None,
    ) -> None:
        self._preferred_device = device
        self._model_loader = model_loader or _default_model_loader
        self._models: dict[tuple[str, str], Any] = {}

    @property
    def name(self) -> str:
        return "stable-ts"

    def is_available(self) -> bool:
        if self._model_loader is not _default_model_loader:
            return True
        return importlib.util.find_spec("stable_whisper") is not None

    def _check_cancel(self, cancel_event: threading.Event | None) -> None:
        if cancel_event is not None and cancel_event.is_set():
            raise AlignerCancelledError("Alignment job was cancelled.")

    def _emit(
        self,
        cb: ProgressCallback | None,
        stage: str,
        progress: float,
        message: str,
    ) -> None:
        if cb is not None:
            cb(stage, progress, message)

    def _get_or_load_model(self, model_name: str, device: str) -> Any:
        key = (model_name, device)
        if key not in self._models:
            self._models[key] = self._model_loader(model_name, device)
        return self._models[key]

    def preload(self, model: str) -> None:
        if not self.is_available():
            raise AlignerUnavailableError("stable-ts (`stable_whisper`) is not installed.")
        device = _resolve_device(self._preferred_device)
        self._get_or_load_model(model, device)

    def unload(self) -> None:
        self._models.clear()
        if importlib.util.find_spec("torch") is not None:
            try:
                import torch  # type: ignore[import-not-found]

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass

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
        progress_callback: ProgressCallback | None = None,
        cancel_event: threading.Event | None = None,
        duration_ms: int = 0,
        has_vocals: bool = False,
        vocals_url: str | None = None,
    ) -> AlignResult:
        self._check_cancel(cancel_event)
        if not self.is_available():
            raise AlignerUnavailableError("stable-ts (`stable_whisper`) is not installed.")

        device = _resolve_device(self._preferred_device)
        self._emit(
            progress_callback,
            "align_loading",
            0.1,
            f"Loading Whisper model '{model}' on {device}...",
        )
        whisper_model = self._get_or_load_model(model, device)
        self._check_cancel(cancel_event)

        non_empty, prepared_text = prepare_lines_for_alignment(lines)
        is_transcription = len(non_empty) == 0

        if is_transcription:
            self._emit(
                progress_callback,
                "align_running",
                0.35,
                f"Transcribing audio with '{model}' ({language})...",
            )
            whisper_result = whisper_model.transcribe(
                str(audio_path),
                language=language,
                vad=use_vad,
            )
        else:
            self._emit(
                progress_callback,
                "align_running",
                0.35,
                f"Aligning {len(non_empty)} lyric lines with '{model}' ({language})...",
            )
            whisper_result = whisper_model.align(
                str(audio_path),
                prepared_text,
                language=language,
                original_split=True,
                vad=use_vad,
            )

        self._check_cancel(cancel_event)
        self._emit(
            progress_callback,
            "postprocessing",
            0.85,
            "Post-processing alignment timestamps...",
        )

        raw_segments, nonspeech_sections = _serialize_whisper_result(whisper_result)
        resolved_duration_ms = duration_ms if duration_ms > 0 else _probe_duration_ms_fallback(audio_path)
        if resolved_duration_ms == 0 and raw_segments:
            resolved_duration_ms = max(
                0, round(max(seg["end"] for seg in raw_segments) * 1000)
            )

        rebound_lines = rebind_aligned_lines(lines, raw_segments)
        normalized_lines = normalize_for_lyricslide(
            rebound_lines,
            duration_ms=resolved_duration_ms,
            end_timestamp_mode=end_timestamp_mode,
            gap_threshold_ms=gap_threshold_ms,
        )
        vad_segments = extract_vad_segments(
            nonspeech_sections,
            raw_segments,
            duration_ms=resolved_duration_ms,
            use_vad=use_vad,
        )

        self._emit(
            progress_callback,
            "postprocessing",
            0.98,
            f"Finalized {len(normalized_lines)} aligned lines.",
        )

        return AlignResult(
            lines=normalized_lines,
            vad_segments=vad_segments,
            has_vocals=has_vocals,
            vocals_url=vocals_url,
            engine=self.name,
            model=model,
            duration_ms=resolved_duration_ms,
        )
