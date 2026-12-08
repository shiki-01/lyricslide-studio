"""API contract schemas (single source of truth) using camelCase JSON aliases."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

DeviceType = Literal["cuda", "mps", "cpu"]
EngineType = Literal["stable-ts", "ctc-forced-aligner"]
EndTimestampMode = Literal["always", "gap", "never"]
AlignMode = Literal["full", "words-only"]
WordGranularity = Literal["word", "char"]
JobEventType = Literal[
    "queued",
    "stage",
    "progress",
    "completed",
    "cancelled",
    "error",
]


class CamelModel(BaseModel):
    """Base Pydantic v2 model with automatic camelCase JSON aliases."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
    )


class HealthResponse(CamelModel):
    status: Literal["ok"] = "ok"
    version: str
    device: DeviceType
    gpu_name: str | None = None
    ffmpeg_available: bool
    demucs_available: bool
    available_engines: list[str] = Field(default_factory=list)


class AudioUploadResponse(CamelModel):
    audio_id: str
    filename: str
    duration_ms: int = Field(ge=0)
    sample_rate: int = Field(gt=0)
    channels: int = Field(gt=0)
    needs_transcode: bool
    source_url: str


class AlignLineInput(CamelModel):
    id: str | None = None
    text: str
    timestamp: int | None = Field(default=None, ge=0)
    end_timestamp: int | None = Field(default=None, ge=0)
    slice_end_timestamp: int | None = Field(default=None, ge=0)


class AlignRequest(CamelModel):
    audio_id: str
    lines: list[AlignLineInput] | None = None
    lyrics_text: str | None = None
    language: str = "ja"
    model: str = "large-v3-turbo"
    engine: EngineType = "stable-ts"
    mode: AlignMode = "full"
    granularity: WordGranularity = "word"
    use_demucs: bool = True
    use_vad: bool = True
    end_timestamp_mode: EndTimestampMode = "gap"
    gap_threshold_ms: int = Field(default=1500, ge=0)


class AlignJobCreateResponse(CamelModel):
    job_id: str
    status: str = "queued"


class AlignedWord(CamelModel):
    text: str
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    confidence: float


class AlignedLine(CamelModel):
    index: int = Field(ge=0)
    id: str | None = None
    timestamp: int = Field(ge=0, description="Line start timestamp in milliseconds")
    end_timestamp: int | None = Field(
        default=None,
        ge=0,
        description="Optional line end timestamp in milliseconds",
    )
    text: str
    confidence: float
    words: list[AlignedWord] = Field(default_factory=list)


class VadSegment(CamelModel):
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)


class AlignResult(CamelModel):
    lines: list[AlignedLine]
    vad_segments: list[VadSegment] = Field(default_factory=list)
    has_vocals: bool
    vocals_url: str | None = None
    engine: str
    model: str
    duration_ms: int = Field(ge=0)


class JobEvent(CamelModel):
    job_id: str
    type: JobEventType
    stage: str | None = None
    progress: float = 0.0
    message: str = ""
    result: AlignResult | None = None
    error: str | None = None
