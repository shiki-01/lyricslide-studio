"""Abstract base interface for forced-alignment engines."""

from __future__ import annotations

import threading
from abc import ABC, abstractmethod
from collections.abc import Callable
from pathlib import Path

from lyricslide_backend.schemas import (
    AlignLineInput,
    AlignMode,
    AlignResult,
    EndTimestampMode,
    WordGranularity,
)

ProgressCallback = Callable[[str, float, str], None]


class AlignerUnavailableError(RuntimeError):
    """Raised when an aligner engine's runtime dependencies are not installed."""


class AlignerCancelledError(Exception):
    """Raised when an in-progress alignment job is cancelled."""


class AlignerEngine(ABC):
    """Abstract base class for pluggable alignment engines (e.g. stable-ts, ctc-forced-aligner)."""

    @property
    @abstractmethod
    def name(self) -> str:
        """Unique engine identifier (e.g. 'stable-ts', 'ctc-forced-aligner')."""

    @abstractmethod
    def is_available(self) -> bool:
        """Return True when the engine's runtime dependencies are importable."""

    @abstractmethod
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
    ) -> AlignResult:
        """Align lyric lines against an audio file and return structured timing results."""

    def preload(self, model: str) -> None:
        """Optionally warm up and cache model weights in memory."""

    def unload(self) -> None:
        """Optionally release cached model weights and GPU memory."""
