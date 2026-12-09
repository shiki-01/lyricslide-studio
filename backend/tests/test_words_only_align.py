"""Tests for S11a line-locked word alignment (`words-only`) and character granularity (`char`)."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient

from lyricslide_backend.aligners.stable_ts import (
    SLICE_PAD_MS,
    TARGET_SAMPLE_RATE,
    StableTsAligner,
    _default_audio_loader_16k,
)
from lyricslide_backend.audio import AudioStore
from lyricslide_backend.config import Settings
from lyricslide_backend.jobs import JobManager
from lyricslide_backend.main import create_app
from lyricslide_backend.postprocess import (
    clamp_words_to_range,
    ensure_unique_word_starts,
    fallback_even_words,
    sanitize_words_for_line,
    split_words_to_chars,
)
from lyricslide_backend.schemas import AlignedWord, AlignLineInput, AlignRequest
from lyricslide_backend.workers.align_worker import run_alignment_worker


def _make_test_wav(path: Path, duration_sec: float = 1.5) -> Path:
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
        str(path),
    ]
    subprocess.run(cmd, check=True)
    return path


def _parse_sse_events(client: TestClient, job_id: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    with client.stream("GET", f"/api/jobs/{job_id}/events") as resp:
        assert resp.status_code == 200
        for line in resp.iter_lines():
            if line.startswith("data: "):
                events.append(json.loads(line[len("data: ") :]))
    return events


# ---------------------------------------------------------------------------
# Schema tests
# ---------------------------------------------------------------------------


def test_schema_words_only_and_granularity_roundtrip() -> None:
    req = AlignRequest.model_validate(
        {
            "audioId": "aud_123",
            "mode": "words-only",
            "granularity": "char",
            "lines": [
                {
                    "id": "l1",
                    "text": "夜空を",
                    "timestamp": 1000,
                    "endTimestamp": 3000,
                },
                {
                    "id": "l2",
                    "text": "見上げて",
                    "timestamp": 5000,
                    "endTimestamp": None,
                    "sliceEndTimestamp": 8500,
                },
            ],
        }
    )
    assert req.mode == "words-only"
    assert req.granularity == "char"
    assert req.lines is not None
    assert req.lines[0].timestamp == 1000
    assert req.lines[0].end_timestamp == 3000
    assert req.lines[0].slice_end_timestamp is None
    assert req.lines[1].end_timestamp is None
    assert req.lines[1].slice_end_timestamp == 8500

    dumped = req.model_dump(by_alias=True)
    assert dumped["mode"] == "words-only"
    assert dumped["granularity"] == "char"
    assert dumped["lines"][1]["endTimestamp"] is None
    assert dumped["lines"][1]["sliceEndTimestamp"] == 8500

    # Default backward compatibility
    default_req = AlignRequest.model_validate({"audioId": "aud_123"})
    assert default_req.mode == "full"
    assert default_req.granularity == "word"


# ---------------------------------------------------------------------------
# Postprocess: split_words_to_chars, clamp_words_to_range, fallback_even_words
# ---------------------------------------------------------------------------


def test_split_words_to_chars_japanese_english_mixed_and_rounding() -> None:
    assert split_words_to_chars([]) == []

    words = [
        AlignedWord(text="夜空を", start_ms=1000, end_ms=1010, confidence=0.9),
        AlignedWord(text=" ", start_ms=1010, end_ms=1020, confidence=0.8),
        AlignedWord(text=" Hello", start_ms=1020, end_ms=1520, confidence=0.85),
        AlignedWord(text="a b", start_ms=1520, end_ms=1920, confidence=0.75),
    ]
    chars = split_words_to_chars(words)

    # Exact text concatenation preservation with zero standalone whitespace-only tokens
    assert "".join(c.text for c in chars) == "".join(w.text for w in words)
    assert all(not c.text.isspace() for c in chars)

    # First word ("夜空を") absorbs trailing whitespace-only word & next leading space on "を"
    jp_chars = chars[:3]
    assert [c.text for c in jp_chars] == ["夜", "空", "を  "]
    assert jp_chars[0].start_ms == 1000
    assert jp_chars[-1].end_ms == 1010

    # 5 letters of " Hello" evenly split 500ms -> 100ms each (no 0ms standalone space token)
    en_chars = chars[3:8]
    assert [c.text for c in en_chars] == ["H", "e", "l", "l", "o"]
    assert [(c.start_ms, c.end_ms) for c in en_chars] == [
        (1020, 1120),
        (1120, 1220),
        (1220, 1320),
        (1320, 1420),
        (1420, 1520),
    ]

    # Internal space in "a b" attaches to "a " instead of creating a 0ms standalone space token
    ab_chars = chars[8:]
    assert [c.text for c in ab_chars] == ["a ", "b"]
    assert ab_chars[0].start_ms == 1520 and ab_chars[0].end_ms == 1720
    assert ab_chars[1].start_ms == 1720 and ab_chars[1].end_ms == 1920

    # Strict monotonicity (no two tokens share the same start_ms) and valid bounds
    for idx, ch in enumerate(chars):
        assert ch.start_ms <= ch.end_ms
        if idx > 0:
            assert ch.start_ms > chars[idx - 1].start_ms


def test_split_words_to_chars_zero_duration_word_dedupes_starts() -> None:
    chars = split_words_to_chars(
        [AlignedWord(text="星々", start_ms=500, end_ms=500, confidence=0.5)]
    )
    assert [c.text for c in chars] == ["星", "々"]
    assert chars[0].start_ms == 500 and chars[0].end_ms == 501
    assert chars[1].start_ms == 501 and chars[1].end_ms == 502


def test_sanitize_words_for_line_strips_phantom_whisper_spaces() -> None:
    # Japanese line with no spaces at all: Whisper leading/inter-word spaces are stripped
    jp_words = [
        AlignedWord(text=" ", start_ms=1000, end_ms=1000, confidence=0.5),
        AlignedWord(text=" 夜空を", start_ms=1000, end_ms=1500, confidence=0.9),
        AlignedWord(text=" 見上げて", start_ms=1500, end_ms=2000, confidence=0.8),
    ]
    cleaned_jp = sanitize_words_for_line(jp_words, "夜空を見上げて")
    assert [w.text for w in cleaned_jp] == ["夜空を", "見上げて"]

    # Line with one real space: phantom leading/internal spaces dropped, real space kept (attached)
    mixed_words = [
        AlignedWord(text=" 星", start_ms=1000, end_ms=1300, confidence=0.9),
        AlignedWord(text=" 空", start_ms=1300, end_ms=1600, confidence=0.9),
        AlignedWord(text=" ", start_ms=1600, end_ms=1600, confidence=0.5),
        AlignedWord(text=" Sky", start_ms=1600, end_ms=2200, confidence=0.85),
    ]
    cleaned_mixed = sanitize_words_for_line(mixed_words, "星空 Sky")
    assert "".join(w.text for w in cleaned_mixed) == "星空 Sky"
    assert all(not w.text.isspace() for w in cleaned_mixed)
    assert [w.text for w in cleaned_mixed] == ["星", "空 ", "Sky"]


def test_clamp_words_to_range_strict_bounds_and_monotonicity() -> None:
    assert clamp_words_to_range([], 1000, 2000) == []

    raw = [
        AlignedWord(text="before", start_ms=800, end_ms=1100, confidence=0.9),
        AlignedWord(text="middle", start_ms=1500, end_ms=1800, confidence=0.8),
        AlignedWord(text="backwards", start_ms=1300, end_ms=1900, confidence=0.7),
        AlignedWord(text="overflow", start_ms=1950, end_ms=2400, confidence=0.6),
    ]
    clamped = clamp_words_to_range(raw, 1000, 2000)
    assert len(clamped) == 4
    assert clamped[0].start_ms == 1000 and clamped[0].end_ms == 1100
    assert clamped[1].start_ms == 1500 and clamped[1].end_ms == 1501
    # Out-of-order start_ms strictly incremented past previous start_ms (1500 -> 1501)
    assert clamped[2].start_ms == 1501 and clamped[2].end_ms == 1900
    assert clamped[3].start_ms == 1950 and clamped[3].end_ms == 2000

    for i, w in enumerate(clamped):
        assert 1000 <= w.start_ms < w.end_ms <= 2000
        if i > 0:
            assert w.start_ms > clamped[i - 1].start_ms

    # Words piled up at the upper bound are shifted back to stay strictly increasing inside [lo, hi]
    piled_end = [
        AlignedWord(text="a", start_ms=2000, end_ms=2000, confidence=0.9),
        AlignedWord(text="b", start_ms=2000, end_ms=2000, confidence=0.9),
        AlignedWord(text="c", start_ms=2000, end_ms=2000, confidence=0.9),
    ]
    deduped_end = ensure_unique_word_starts(piled_end, min_start_ms=1000, max_end_ms=2000)
    assert [(w.start_ms, w.end_ms) for w in deduped_end] == [
        (1997, 1998),
        (1998, 1999),
        (1999, 2000),
    ]

    # Degenerate range (end_ms <= start_ms) does not crash
    collapsed = clamp_words_to_range(raw, 1500, 1200)
    assert len(collapsed) == 4
    assert all(w.start_ms == 1500 and w.end_ms == 1500 for w in collapsed)


def test_fallback_even_words_word_and_char_granularity() -> None:
    assert fallback_even_words("   \n  ", 1000, 2000, "word") == []

    words = fallback_even_words("Hello\nworld", 1000, 2000, "word")
    assert "".join(w.text for w in words) == "Hello world"
    assert len(words) == 2
    assert words[0].start_ms == 1000 and words[-1].end_ms == 2000
    assert all(w.confidence == 0.0 for w in words)

    chars = fallback_even_words("夜空", 1000, 1400, "char")
    assert [c.text for c in chars] == ["夜", "空"]
    assert chars[0].start_ms == 1000 and chars[0].end_ms == 1200
    assert chars[1].start_ms == 1200 and chars[1].end_ms == 1400
    assert all(c.confidence == 0.0 for c in chars)


# ---------------------------------------------------------------------------
# Audio loader test
# ---------------------------------------------------------------------------


def test_default_audio_loader_16k_resamples_stereo_44k_to_mono_16k_float32(
    tmp_path: Path,
) -> None:
    wav_path = _make_test_wav(tmp_path / "stereo44k.wav", duration_sec=1.5)
    audio = _default_audio_loader_16k(wav_path)
    assert isinstance(audio, np.ndarray)
    assert audio.ndim == 1
    assert audio.dtype == np.float32
    assert audio.flags["C_CONTIGUOUS"]
    # 1.5s @ 16kHz == 24000 samples (allow small resampling tolerance)
    assert abs(len(audio) - int(1.5 * TARGET_SAMPLE_RATE)) <= 32


# ---------------------------------------------------------------------------
# StableTsAligner words-only & char granularity tests
# ---------------------------------------------------------------------------


def test_stable_ts_words_only_preserves_timestamps_slices_offsets_and_clamps() -> None:
    # 20 seconds of synthetic 16kHz mono float32 audio
    audio_16k = np.linspace(-0.5, 0.5, TARGET_SAMPLE_RATE * 20, dtype=np.float32)
    audio_load_calls = 0
    model_load_calls = 0
    align_calls: list[dict[str, Any]] = []

    def fake_audio_loader(_path: Path) -> np.ndarray:
        nonlocal audio_load_calls
        audio_load_calls += 1
        return audio_16k

    class FakeModel:
        def align(
            self,
            audio: np.ndarray,
            text: str,
            *,
            language: str,
            original_split: bool,
            vad: bool,
        ) -> Any:
            align_calls.append(
                {
                    "audio_len": len(audio),
                    "audio_dtype": audio.dtype,
                    "text": text,
                    "language": language,
                    "original_split": original_split,
                    "vad": vad,
                }
            )
            # Return words that intentionally spill into the 150ms padding on both ends
            dur_s = len(audio) / TARGET_SAMPLE_RATE
            if "夜空" in text:
                return SimpleNamespace(
                    segments=[
                        SimpleNamespace(
                            text=text,
                            start=0.02,
                            end=dur_s - 0.02,
                            words=[
                                SimpleNamespace(
                                    word="夜空を",
                                    start=0.02,  # 20ms into slice (inside leading pad!)
                                    end=1.15,
                                    probability=0.92,
                                ),
                                SimpleNamespace(
                                    word="見上げて",
                                    start=1.15,
                                    end=dur_s - 0.01,  # inside trailing pad!
                                    probability=0.88,
                                ),
                            ],
                        )
                    ],
                    nonspeech_sections=[],
                )
            if "最初の行" in text:
                return SimpleNamespace(
                    segments=[
                        SimpleNamespace(
                            text=text,
                            start=0.05,
                            end=0.90,
                            words=[
                                SimpleNamespace(
                                    word="最初の行",
                                    start=0.05,
                                    end=0.90,
                                    probability=0.95,
                                )
                            ],
                        )
                    ],
                    nonspeech_sections=[],
                )
            return SimpleNamespace(
                segments=[
                    SimpleNamespace(
                        text=text,
                        start=0.15,
                        end=1.80,
                        words=[
                            SimpleNamespace(
                                word="最後の星",
                                start=0.15,
                                end=1.80,
                                probability=0.80,
                            )
                        ],
                    )
                ],
                nonspeech_sections=[],
            )

    def fake_model_loader(_name: str, _device: str) -> FakeModel:
        nonlocal model_load_calls
        model_load_calls += 1
        return FakeModel()

    aligner = StableTsAligner(
        device="cpu",
        model_loader=fake_model_loader,
        audio_loader=fake_audio_loader,
    )
    progress_events: list[tuple[str, float, str]] = []

    # Includes:
    # 0: line near start (< 150ms pad) with explicit end_timestamp
    # 1: non-contiguous open-ended line using slice_end_timestamp + internal \n
    # 2: non-contiguous open-ended line at 15000ms falling back to slice_end_timestamp
    input_lines = [
        AlignLineInput(id="l0", text="最初の行", timestamp=50, end_timestamp=950),
        AlignLineInput(
            id="l1",
            text="夜空を\n見上げて",
            timestamp=2000,
            end_timestamp=None,
            slice_end_timestamp=4000,
        ),
        AlignLineInput(
            id="l2",
            text="最後の星",
            timestamp=15000,
            end_timestamp=None,
            slice_end_timestamp=17500,
        ),
    ]

    result = aligner.align(
        Path("fake.wav"),
        input_lines,
        language="ja",
        model="tiny",
        use_vad=True,
        mode="words-only",
        granularity="word",
        progress_callback=lambda s, p, m: progress_events.append((s, p, m)),
        duration_ms=20000,
    )

    # Audio & model loaded strictly ONCE
    assert audio_load_calls == 1
    assert model_load_calls == 1
    assert len(align_calls) == 3

    # Verify per-line align_running progress notifications
    running_events = [e for e in progress_events if e[0] == "align_running"]
    assert len(running_events) == 3

    # Line 0: timestamp=50 (< PAD 150 -> slice_start_ms=0, slice_end_ms=1100 -> 1100ms slice)
    assert align_calls[0]["audio_len"] == 1100 * 16
    assert result.lines[0].index == 0
    assert result.lines[0].id == "l0"
    assert result.lines[0].timestamp == 50
    assert result.lines[0].end_timestamp == 950
    # Word start was 0.05s + 0ms = 50ms, end was 0.90s + 0ms = 900ms
    assert result.lines[0].words[0].start_ms == 50
    assert result.lines[0].words[0].end_ms == 900

    # Line 1: open-ended with slice_end_timestamp=4000 (next input line is 15000!)
    # slice is [1850ms, 4150ms] => 2300ms => 2300 * 16 samples
    assert align_calls[1]["audio_len"] == (4000 - 2000 + 2 * SLICE_PAD_MS) * 16
    assert align_calls[1]["text"] == "夜空を 見上げて"
    assert align_calls[1]["original_split"] is True
    l1 = result.lines[1]
    assert l1.index == 1
    assert l1.id == "l1"
    assert l1.timestamp == 2000  # unchanged
    assert l1.end_timestamp is None  # open-ended preserved, NOT polluted by slice_end_timestamp!
    assert l1.text == "夜空を\n見上げて"  # internal newline preserved verbatim
    assert l1.confidence == 0.9
    # Words offset by slice_start_ms=1850 and clamped to [2000, 4000]:
    # w0: 1850+20=1870 -> clamped to 2000; 1850+1150=3000
    # w1: 3000; 1850+2290=4140 -> clamped to 4000
    assert l1.words[0].start_ms == 2000
    assert l1.words[0].end_ms == 3000
    assert l1.words[1].start_ms == 3000
    assert l1.words[1].end_ms == 4000

    # Line 2: timestamp=15000, slice_end_timestamp=17500 -> slice_start_ms=14850
    assert align_calls[2]["audio_len"] == (17500 - 15000 + 2 * SLICE_PAD_MS) * 16
    l2 = result.lines[2]
    assert l2.timestamp == 15000
    assert l2.end_timestamp is None
    # w0: 14850 + 150 = 15000, 14850 + 1800 = 16650
    assert l2.words[0].start_ms == 15000
    assert l2.words[0].end_ms == 16650


def test_stable_ts_words_only_fallback_on_silence_exception_and_short_slice() -> None:
    # Only 2 seconds of audio so line at 5000ms has empty slice
    audio_16k = np.zeros(TARGET_SAMPLE_RATE * 2, dtype=np.float32)

    class FlakyModel:
        def align(self, _audio: np.ndarray, text: str, **_kwargs: Any) -> Any:
            if "無音" in text:
                return SimpleNamespace(segments=[], nonspeech_sections=[])
            if "例外" in text:
                raise RuntimeError("DTW alignment failed on silent slice")
            return SimpleNamespace(segments=[], nonspeech_sections=[])

    aligner = StableTsAligner(
        device="cpu",
        model_loader=lambda _m, _d: FlakyModel(),
        audio_loader=lambda _p: audio_16k,
    )

    lines = [
        AlignLineInput(id="s1", text="無音テスト", timestamp=200, end_timestamp=900),
        AlignLineInput(id="s2", text="例外テスト", timestamp=1000, end_timestamp=1800),
        AlignLineInput(id="s3", text="範囲外テスト", timestamp=5000, end_timestamp=None),
    ]
    res = aligner.align(
        Path("silent.wav"),
        lines,
        mode="words-only",
        granularity="char",
        duration_ms=2000,
    )
    assert len(res.lines) == 3

    # Line 0: empty result fallback -> char tokens in [200, 900], confidence=0.0
    assert res.lines[0].timestamp == 200
    assert res.lines[0].end_timestamp == 900
    assert res.lines[0].confidence == 0.0
    assert "".join(w.text for w in res.lines[0].words) == "無音テスト"
    assert res.lines[0].words[0].start_ms == 200
    assert res.lines[0].words[-1].end_ms == 900

    # Line 1: exception fallback -> char tokens in [1000, 1800], confidence=0.0
    assert res.lines[1].timestamp == 1000
    assert res.lines[1].end_timestamp == 1800
    assert res.lines[1].confidence == 0.0
    assert "".join(w.text for w in res.lines[1].words) == "例外テスト"
    assert res.lines[1].words[0].start_ms == 1000
    assert res.lines[1].words[-1].end_ms == 1800

    # Line 2: out-of-audio range -> clip_end_ms falls back to 5000 + 3000 = 8000, end_timestamp stays None
    assert res.lines[2].timestamp == 5000
    assert res.lines[2].end_timestamp is None
    assert res.lines[2].confidence == 0.0
    assert "".join(w.text for w in res.lines[2].words) == "範囲外テスト"
    assert res.lines[2].words[0].start_ms == 5000
    assert res.lines[2].words[-1].end_ms == 8000


def test_granularity_char_works_for_both_full_and_words_only_modes() -> None:
    audio_16k = np.zeros(TARGET_SAMPLE_RATE * 5, dtype=np.float32)

    class MockModel:
        def align(self, audio: Any, text: str, **_kwargs: Any) -> Any:
            if isinstance(audio, str):
                # full mode
                return SimpleNamespace(
                    segments=[
                        SimpleNamespace(
                            text=text,
                            start=1.0,
                            end=2.2,
                            words=[
                                SimpleNamespace(word="星空", start=1.0, end=1.6, probability=0.9),
                                SimpleNamespace(word=" Sky", start=1.6, end=2.2, probability=0.8),
                            ],
                        )
                    ],
                    nonspeech_sections=[],
                )
            # words-only mode (slice starts at 1000 - 150 = 850ms)
            return SimpleNamespace(
                segments=[
                    SimpleNamespace(
                        text=text,
                        start=0.15,
                        end=1.35,
                        words=[
                            SimpleNamespace(word="星空", start=0.15, end=0.75, probability=0.9),
                            SimpleNamespace(word=" Sky", start=0.75, end=1.35, probability=0.8),
                        ],
                    )
                ],
                nonspeech_sections=[],
            )

    aligner = StableTsAligner(
        device="cpu",
        model_loader=lambda _m, _d: MockModel(),
        audio_loader=lambda _p: audio_16k,
    )
    lines = [AlignLineInput(id="x1", text="星空 Sky", timestamp=1000, end_timestamp=2200)]

    full_res = aligner.align(
        Path("song.wav"),
        lines,
        mode="full",
        granularity="char",
        duration_ms=5000,
    )
    assert [w.text for w in full_res.lines[0].words] == ["星", "空 ", "S", "k", "y"]
    assert "".join(w.text for w in full_res.lines[0].words) == "星空 Sky"
    assert full_res.lines[0].words[0].start_ms == 1000
    assert full_res.lines[0].words[-1].end_ms == 2200
    assert all(
        full_res.lines[0].words[i].start_ms > full_res.lines[0].words[i - 1].start_ms
        for i in range(1, len(full_res.lines[0].words))
    )

    wo_res = aligner.align(
        Path("song.wav"),
        lines,
        mode="words-only",
        granularity="char",
        duration_ms=5000,
    )
    assert [w.text for w in wo_res.lines[0].words] == ["星", "空 ", "S", "k", "y"]
    assert "".join(w.text for w in wo_res.lines[0].words) == "星空 Sky"
    assert wo_res.lines[0].words[0].start_ms == 1000
    assert wo_res.lines[0].words[-1].end_ms == 2200
    assert all(
        wo_res.lines[0].words[i].start_ms > wo_res.lines[0].words[i - 1].start_ms
        for i in range(1, len(wo_res.lines[0].words))
    )


# ---------------------------------------------------------------------------
# API /api/align + SSE + align_worker tests
# ---------------------------------------------------------------------------


def test_api_align_words_only_validation_and_sse_completion(tmp_path: Path) -> None:
    captured_req_path = tmp_path / "captured_worker_req.json"
    mock_worker = tmp_path / "mock_words_only_worker.py"
    mock_worker.write_text(
        f"""
import json, sys
from pathlib import Path

req_path = Path(sys.argv[1])
out_path = Path(sys.argv[2])
req = json.loads(req_path.read_text(encoding="utf-8"))
Path({str(captured_req_path)!r}).write_text(json.dumps(req, ensure_ascii=False), encoding="utf-8")

print(json.dumps({{"type": "progress", "stage": "align_loading", "progress": 0.1, "message": "loading"}}), flush=True)
lines_out = []
for i, line in enumerate(req.get("lines") or []):
    ts = line["timestamp"]
    end_ts = line.get("endTimestamp")
    clip_end = end_ts if end_ts is not None else (line.get("sliceEndTimestamp") or ts + 1000)
    print(json.dumps({{"type": "progress", "stage": "align_running", "progress": 0.2 + 0.6 * (i + 1) / len(req["lines"]), "message": f"line {{i+1}}"}}), flush=True)
    text = line["text"]
    words = (
        [{{"text": ch, "startMs": ts, "endMs": clip_end, "confidence": 0.9}} for ch in text]
        if req.get("granularity") == "char"
        else [{{"text": text, "startMs": ts, "endMs": clip_end, "confidence": 0.9}}]
    )
    lines_out.append({{
        "index": i,
        "id": line.get("id"),
        "timestamp": ts,
        "endTimestamp": end_ts,
        "text": text,
        "confidence": 0.9,
        "words": words,
    }})

result = {{
    "lines": lines_out,
    "vadSegments": [],
    "hasVocals": bool(req.get("hasVocals", False)),
    "vocalsUrl": req.get("vocalsUrl"),
    "engine": "stable-ts",
    "model": req.get("model", "tiny"),
    "durationMs": int(req.get("durationMs", 1500)),
}}
out_path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
print(json.dumps({{"type": "result", "outputPath": str(out_path)}}), flush=True)
""".strip(),
        encoding="utf-8",
    )

    settings = Settings(cache_dir=tmp_path / "cache")
    store = AudioStore(settings.cache_dir)
    manager = JobManager(
        store,
        align_cmd_builder=lambda req, out: [
            sys.executable,
            str(mock_worker),
            str(req),
            str(out),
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

        # 400 when lines is missing/empty in words-only mode
        bad_empty = client.post(
            "/api/align",
            json={
                "audioId": audio_id,
                "mode": "words-only",
                "lines": [],
                "useDemucs": False,
            },
        )
        assert bad_empty.status_code == 400

        # 400 when no line has a timestamp in words-only mode
        bad_no_ts = client.post(
            "/api/align",
            json={
                "audioId": audio_id,
                "mode": "words-only",
                "lines": [{"id": "l1", "text": "タイムスタンプ無し"}],
                "useDemucs": False,
            },
        )
        assert bad_no_ts.status_code == 400

        # Valid words-only + char granularity request
        resp = client.post(
            "/api/align",
            json={
                "audioId": audio_id,
                "mode": "words-only",
                "granularity": "char",
                "useDemucs": False,
                "model": "tiny",
                "lines": [
                    {
                        "id": "l1",
                        "text": "星屑",
                        "timestamp": 200,
                        "endTimestamp": 700,
                    },
                    {
                        "id": "l2",
                        "text": "夜空",
                        "timestamp": 900,
                        "endTimestamp": None,
                        "sliceEndTimestamp": 1400,
                    },
                ],
            },
        )
        assert resp.status_code == 200
        job_id = resp.json()["jobId"]

        events = _parse_sse_events(client, job_id)
        assert events[0]["type"] == "queued"
        assert events[-1]["type"] == "completed"

        # Verify worker JSON forwarded mode, granularity, and all timestamp fields
        forwarded = json.loads(captured_req_path.read_text(encoding="utf-8"))
        assert forwarded["mode"] == "words-only"
        assert forwarded["granularity"] == "char"
        assert forwarded["lines"][0]["timestamp"] == 200
        assert forwarded["lines"][0]["endTimestamp"] == 700
        assert forwarded["lines"][1]["timestamp"] == 900
        assert forwarded["lines"][1]["endTimestamp"] is None
        assert forwarded["lines"][1]["sliceEndTimestamp"] == 1400

        # Verify final result
        result = events[-1]["result"]
        assert len(result["lines"]) == 2
        assert result["lines"][0]["timestamp"] == 200
        assert result["lines"][0]["endTimestamp"] == 700
        assert [w["text"] for w in result["lines"][0]["words"]] == ["星", "屑"]
        assert result["lines"][1]["timestamp"] == 900
        assert result["lines"][1]["endTimestamp"] is None
        assert [w["text"] for w in result["lines"][1]["words"]] == ["夜", "空"]


def test_align_worker_passes_mode_and_granularity_to_aligner(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify align_worker.py parses mode, granularity, and line timestamps accurately."""
    import io

    from lyricslide_backend.workers import align_worker as worker_mod

    recorded: dict[str, Any] = {}

    class StubAligner:
        def __init__(self, *, device: str = "auto") -> None:
            recorded["device"] = device

        def align(self, audio_path: Path, lines: list[AlignLineInput], **kwargs: Any) -> Any:
            recorded["audio_path"] = audio_path
            recorded["lines"] = lines
            recorded.update(kwargs)
            from lyricslide_backend.schemas import AlignedLine, AlignResult

            return AlignResult(
                lines=[
                    AlignedLine(
                        index=0,
                        id=lines[0].id,
                        timestamp=lines[0].timestamp or 0,
                        end_timestamp=lines[0].end_timestamp,
                        text=lines[0].text,
                        confidence=0.95,
                        words=[
                            AlignedWord(text="あ", start_ms=100, end_ms=300, confidence=0.95)
                        ],
                    )
                ],
                vad_segments=[],
                has_vocals=False,
                vocals_url=None,
                engine="stable-ts",
                model=kwargs["model"],
                duration_ms=1000,
            )

    monkeypatch.setattr(worker_mod, "StableTsAligner", StubAligner)

    req_path = tmp_path / "req.json"
    out_path = tmp_path / "out.json"
    req_path.write_text(
        json.dumps(
            {
                "audioPath": str(tmp_path / "dummy.wav"),
                "mode": "words-only",
                "granularity": "char",
                "model": "tiny",
                "language": "ja",
                "lines": [
                    {
                        "id": "line-9",
                        "text": "あ",
                        "timestamp": 100,
                        "endTimestamp": None,
                        "sliceEndTimestamp": 400,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )

    buf = io.StringIO()
    summary = run_alignment_worker(req_path, out_path, event_stream=buf)
    assert summary["lineCount"] == 1
    assert recorded["mode"] == "words-only"
    assert recorded["granularity"] == "char"
    assert recorded["lines"][0].timestamp == 100
    assert recorded["lines"][0].end_timestamp is None
    assert recorded["lines"][0].slice_end_timestamp == 400
    assert out_path.is_file()
