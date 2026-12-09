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
    _clamp_confidence,
    _extract_word,
    clamp_words_to_range,
    ensure_unique_word_starts,
    extract_vad_segments,
    fallback_even_words,
    normalize_for_lyricslide,
    prepare_lines_for_alignment,
    rebind_aligned_lines,
    sanitize_words_for_line,
    split_words_to_chars,
)
from lyricslide_backend.schemas import (
    AlignedLine,
    AlignedWord,
    AlignLineInput,
    AlignMode,
    AlignResult,
    EndTimestampMode,
    WordGranularity,
)

ModelLoader = Callable[[str, str], Any]
AudioLoader = Callable[[Path], Any]

TARGET_SAMPLE_RATE = 16000
SLICE_PAD_MS = 150
MIN_SLICE_SAMPLES = 320  # 20ms at 16kHz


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


def _default_audio_loader_16k(audio_path: Path) -> Any:
    """Load an audio file once as a 16kHz mono float32 contiguous NumPy array."""
    import numpy as np  # type: ignore[import-not-found]
    import soundfile as sf  # type: ignore[import-not-found]

    data, sr = sf.read(str(audio_path), dtype="float32", always_2d=False)
    audio = np.asarray(data, dtype=np.float32)
    if audio.ndim > 1:
        audio = audio.mean(axis=1, dtype=np.float32)
    if sr != TARGET_SAMPLE_RATE and audio.size > 0:
        import soxr  # type: ignore[import-not-found]

        audio = np.asarray(
            soxr.resample(audio, sr, TARGET_SAMPLE_RATE),
            dtype=np.float32,
        )
    return np.ascontiguousarray(audio, dtype=np.float32)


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
        audio_loader: AudioLoader | None = None,
    ) -> None:
        self._preferred_device = device
        self._model_loader = model_loader or _default_model_loader
        self._audio_loader = audio_loader or _default_audio_loader_16k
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
        mode: AlignMode = "full",
        granularity: WordGranularity = "word",
        progress_callback: ProgressCallback | None = None,
        cancel_event: threading.Event | None = None,
        duration_ms: int = 0,
        has_vocals: bool = False,
        vocals_url: str | None = None,
    ) -> AlignResult:
        if mode == "words-only":
            return self.align_words_only(
                audio_path,
                lines,
                language=language,
                model=model,
                use_vad=use_vad,
                granularity=granularity,
                progress_callback=progress_callback,
                cancel_event=cancel_event,
                duration_ms=duration_ms,
                has_vocals=has_vocals,
                vocals_url=vocals_url,
            )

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
        if granularity == "char":
            char_lines: list[AlignedLine] = []
            for idx, line in enumerate(normalized_lines):
                next_ts = (
                    normalized_lines[idx + 1].timestamp
                    if idx + 1 < len(normalized_lines)
                    else None
                )
                word_upper = (
                    line.end_timestamp
                    if line.end_timestamp is not None
                    else (
                        next_ts
                        if next_ts is not None
                        else (
                            max(resolved_duration_ms, line.timestamp)
                            if resolved_duration_ms > 0
                            else None
                        )
                    )
                )
                char_words = ensure_unique_word_starts(
                    split_words_to_chars(line.words),
                    min_start_ms=line.timestamp,
                    max_end_ms=word_upper,
                )
                char_lines.append(line.model_copy(update={"words": char_words}))
            normalized_lines = char_lines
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

    def align_words_only(
        self,
        audio_path: Path,
        lines: list[AlignLineInput],
        *,
        language: str = "ja",
        model: str = "large-v3-turbo",
        use_vad: bool = True,
        granularity: WordGranularity = "word",
        progress_callback: ProgressCallback | None = None,
        cancel_event: threading.Event | None = None,
        duration_ms: int = 0,
        has_vocals: bool = False,
        vocals_url: str | None = None,
    ) -> AlignResult:
        """Align word/char timings strictly inside fixed input line intervals.

        Preserves every input line's `timestamp`, `end_timestamp` (including `None` for
        open-ended lines), and verbatim `text` (including internal newlines).
        """
        self._check_cancel(cancel_event)
        if not self.is_available():
            raise AlignerUnavailableError("stable-ts (`stable_whisper`) is not installed.")
        if not lines or not any(line.timestamp is not None for line in lines):
            raise ValueError(
                "mode='words-only' requires non-empty lines with at least one timestamp."
            )

        self._emit(
            progress_callback,
            "align_loading",
            0.05,
            "Loading 16kHz mono audio for line-locked word alignment...",
        )
        raw_audio = self._audio_loader(audio_path)
        if importlib.util.find_spec("numpy") is not None:
            import numpy as np  # type: ignore[import-not-found]

            audio_16k = np.asarray(raw_audio, dtype=np.float32)
            if audio_16k.ndim > 1:
                audio_16k = audio_16k.mean(axis=1, dtype=np.float32)
            audio_16k = np.ascontiguousarray(audio_16k, dtype=np.float32)
        else:
            audio_16k = raw_audio

        audio_len = len(audio_16k)
        audio_total_ms = round(audio_len / TARGET_SAMPLE_RATE * 1000) if audio_len > 0 else 0
        resolved_duration_ms = duration_ms if duration_ms > 0 else audio_total_ms

        self._check_cancel(cancel_event)
        device = _resolve_device(self._preferred_device)
        self._emit(
            progress_callback,
            "align_loading",
            0.15,
            f"Loading Whisper model '{model}' on {device}...",
        )
        whisper_model = self._get_or_load_model(model, device)
        self._check_cancel(cancel_event)

        aligned_lines: list[AlignedLine] = []
        total_lines = len(lines)

        for i, line in enumerate(lines):
            self._check_cancel(cancel_event)
            progress = 0.20 + 0.70 * (i / max(1, total_lines))
            self._emit(
                progress_callback,
                "align_running",
                progress,
                f"Aligning words for line {i + 1}/{total_lines}...",
            )

            line_start_ms = line.timestamp if line.timestamp is not None else 0
            next_line_ts = lines[i + 1].timestamp if i + 1 < total_lines else None

            if line.end_timestamp is not None and line.end_timestamp > line_start_ms:
                clip_end_ms = line.end_timestamp
            elif line.slice_end_timestamp is not None and line.slice_end_timestamp > line_start_ms:
                clip_end_ms = line.slice_end_timestamp
            elif next_line_ts is not None and next_line_ts > line_start_ms:
                clip_end_ms = next_line_ts
            elif resolved_duration_ms > line_start_ms:
                clip_end_ms = resolved_duration_ms
            else:
                clip_end_ms = line_start_ms + 3000

            clean_parts = [part.strip() for part in line.text.splitlines() if part.strip()]
            clean_text = " ".join(clean_parts)

            if not clean_text:
                aligned_lines.append(
                    AlignedLine(
                        index=i,
                        id=line.id,
                        timestamp=line_start_ms,
                        end_timestamp=line.end_timestamp,
                        text=line.text,
                        confidence=0.0,
                        words=[],
                    )
                )
                continue

            slice_start_ms = max(0, line_start_ms - SLICE_PAD_MS)
            slice_end_ms = (
                min(audio_total_ms, clip_end_ms + SLICE_PAD_MS)
                if audio_total_ms > 0
                else clip_end_ms + SLICE_PAD_MS
            )
            start_sample = max(0, min(round(slice_start_ms * TARGET_SAMPLE_RATE / 1000), audio_len))
            end_sample = max(start_sample, min(round(slice_end_ms * TARGET_SAMPLE_RATE / 1000), audio_len))
            audio_slice = audio_16k[start_sample:end_sample]

            raw_words: list[AlignedWord] = []
            if len(audio_slice) >= MIN_SLICE_SAMPLES:
                try:
                    whisper_result = whisper_model.align(
                        audio_slice,
                        clean_text,
                        language=language,
                        original_split=True,
                        vad=use_vad,
                    )
                    raw_segments, _nonspeech = _serialize_whisper_result(whisper_result)
                    for seg in raw_segments:
                        for w_dict in seg.get("words") or []:
                            if not isinstance(w_dict, dict):
                                continue
                            w = _extract_word(w_dict)
                            raw_words.append(
                                AlignedWord(
                                    text=w.text,
                                    start_ms=w.start_ms + slice_start_ms,
                                    end_ms=w.end_ms + slice_start_ms,
                                    confidence=w.confidence,
                                )
                            )
                except AlignerCancelledError:
                    raise
                except Exception:
                    raw_words = []

            if raw_words:
                sanitized_words = sanitize_words_for_line(raw_words, line.text)
                clamped_words = clamp_words_to_range(sanitized_words, line_start_ms, clip_end_ms)
                if granularity == "char":
                    clamped_words = clamp_words_to_range(
                        split_words_to_chars(clamped_words),
                        line_start_ms,
                        clip_end_ms,
                    )
            else:
                clamped_words = []

            if not clamped_words:
                clamped_words = fallback_even_words(
                    line.text,
                    line_start_ms,
                    clip_end_ms,
                    granularity,
                )
                confidence = 0.0
            else:
                confidence = _clamp_confidence(
                    sum(w.confidence for w in clamped_words) / len(clamped_words)
                )

            aligned_lines.append(
                AlignedLine(
                    index=i,
                    id=line.id,
                    timestamp=line_start_ms,
                    end_timestamp=line.end_timestamp,
                    text=line.text,
                    confidence=confidence,
                    words=clamped_words,
                )
            )

        self._emit(
            progress_callback,
            "postprocessing",
            0.98,
            f"Finalized {len(aligned_lines)} line-locked aligned lines.",
        )

        return AlignResult(
            lines=aligned_lines,
            vad_segments=[],
            has_vocals=has_vocals,
            vocals_url=vocals_url,
            engine=self.name,
            model=model,
            duration_ms=resolved_duration_ms,
        )
