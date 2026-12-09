"""Unit tests for postprocess.py and StableTsAligner."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from lyricslide_backend.aligners.stable_ts import StableTsAligner
from lyricslide_backend.postprocess import (
    extract_vad_segments,
    normalize_for_lyricslide,
    prepare_lines_for_alignment,
    rebind_aligned_lines,
)
from lyricslide_backend.schemas import AlignedLine, AlignedWord, AlignLineInput


def test_prepare_lines_flattens_internal_newlines_and_skips_blanks() -> None:
    lines = [
        AlignLineInput(id="l1", text="一行目\n二行目"),
        AlignLineInput(id="blank", text="   \n  "),
        AlignLineInput(id="l2", text="三行目"),
    ]
    non_empty, prepared = prepare_lines_for_alignment(lines)
    assert [(idx, item.id) for idx, item in non_empty] == [(0, "l1"), (2, "l2")]
    assert prepared == "一行目 二行目\n三行目"


def test_rebind_aligned_lines_preserves_multiline_text_and_computes_confidence() -> None:
    input_lines = [
        AlignLineInput(id="slide-1", text="夜空を見上げて\n星を数える"),
        AlignLineInput(id="blank", text="   "),
        AlignLineInput(id="slide-2", text="朝焼けの空"),
    ]
    raw_segments = [
        {
            "text": "夜空を見上げて 星を数える",
            "start": 1.25,
            "end": 4.5,
            "words": [
                {"word": "夜空を見上げて", "start": 1.25, "end": 2.8, "probability": 0.9},
                {"word": "星を数える", "start": 2.8, "end": 4.5, "probability": 0.7},
            ],
        },
        {
            "text": "朝焼け の 空",
            "start": 6.0,
            "end": 8.2,
            "words": [
                {"word": "朝焼けの空", "start": 6.0, "end": 8.2, "probability": 1.2},
            ],
        },
    ]

    rebound = rebind_aligned_lines(input_lines, raw_segments)
    assert len(rebound) == 2
    assert rebound[0].index == 0
    assert rebound[0].id == "slide-1"
    # Must preserve original internal newline, NOT seg["text"]
    assert rebound[0].text == "夜空を見上げて\n星を数える"
    assert rebound[0].timestamp == 1250
    assert rebound[0].end_timestamp == 4500
    assert rebound[0].confidence == 0.8
    assert len(rebound[0].words) == 2

    assert rebound[1].index == 2
    assert rebound[1].id == "slide-2"
    assert rebound[1].text == "朝焼けの空"
    assert rebound[1].confidence == 1.0  # clamped to <= 1.0


def test_rebind_aligned_lines_handles_segment_count_mismatch_safely() -> None:
    input_lines = [
        AlignLineInput(id="a", text="一段目\nつづき"),
        AlignLineInput(id="b", text="二段目"),
        AlignLineInput(id="c", text="三段目"),
    ]

    # Case 1: zero segments
    zero = rebind_aligned_lines(input_lines, [])
    assert [line.text for line in zero] == ["一段目\nつづき", "二段目", "三段目"]
    assert [line.id for line in zero] == ["a", "b", "c"]

    # Case 2: more segments than lines (5 segments for 3 lines)
    more_segs = [
        {
            "text": f"seg{i}",
            "start": float(i),
            "end": float(i + 0.8),
            "words": [
                {"word": f"w{i}", "start": float(i), "end": float(i + 0.8), "probability": 0.85}
            ],
        }
        for i in range(5)
    ]
    from_more = rebind_aligned_lines(input_lines, more_segs)
    assert len(from_more) == 3
    assert [line.text for line in from_more] == ["一段目\nつづき", "二段目", "三段目"]
    assert sum(len(line.words) for line in from_more) == 5

    # Case 3: fewer segments than lines (1 merged segment with 4 words)
    fewer_with_words = [
        {
            "text": "merged",
            "start": 1.0,
            "end": 9.0,
            "words": [
                {"word": "w0", "start": 1.0, "end": 3.0, "probability": 0.9},
                {"word": "w1", "start": 3.0, "end": 5.0, "probability": 0.8},
                {"word": "w2", "start": 5.0, "end": 7.0, "probability": 0.7},
                {"word": "w3", "start": 7.0, "end": 9.0, "probability": 0.6},
            ],
        }
    ]
    from_fewer_words = rebind_aligned_lines(input_lines, fewer_with_words)
    assert len(from_fewer_words) == 3
    assert [line.text for line in from_fewer_words] == ["一段目\nつづき", "二段目", "三段目"]
    assert from_fewer_words[0].timestamp == 1000
    assert from_fewer_words[-1].end_timestamp == 9000

    # Case 4: fewer segments and no words -> interpolation fallback
    fewer_no_words = [{"text": "merged", "start": 2.0, "end": 8.0, "words": []}]
    from_interp = rebind_aligned_lines(input_lines, fewer_no_words)
    assert len(from_interp) == 3
    assert [line.text for line in from_interp] == ["一段目\nつづき", "二段目", "三段目"]
    assert from_interp[0].timestamp == 2000
    assert from_interp[-1].end_timestamp == 8000


def test_rebind_transcription_mode_with_empty_input_lines() -> None:
    raw_segments = [
        {"text": " こんにちは ", "start": 0.5, "end": 1.5, "words": []},
        {"text": "   ", "start": 1.5, "end": 2.0, "words": []},
        {"text": "世界", "start": 2.0, "end": 3.0, "words": []},
    ]
    result = rebind_aligned_lines([], raw_segments)
    assert len(result) == 2
    assert [line.text for line in result] == ["こんにちは", "世界"]
    assert [line.index for line in result] == [0, 1]


def test_normalize_resolves_duplicates_sorts_and_clamps() -> None:
    raw = [
        AlignedLine(
            index=1,
            id="b",
            timestamp=2000,
            end_timestamp=3500,
            text="second",
            confidence=0.9,
            words=[
                AlignedWord(text="w", start_ms=1500, end_ms=1800, confidence=0.9),
            ],
        ),
        AlignedLine(
            index=0,
            id="a",
            timestamp=2000,
            end_timestamp=3000,
            text="first-dup",
            confidence=0.8,
            words=[],
        ),
        AlignedLine(
            index=2,
            id="c",
            timestamp=15000,  # exceeds duration_ms=10000
            end_timestamp=16000,
            text="clamped-end",
            confidence=0.7,
            words=[
                AlignedWord(text="late", start_ms=14000, end_ms=16000, confidence=0.7)
            ],
        ),
        AlignedLine(
            index=3,
            id="d",
            timestamp=500,
            end_timestamp=1200,
            text="earliest",
            confidence=0.95,
            words=[],
        ),
    ]

    normalized = normalize_for_lyricslide(
        raw,
        duration_ms=10000,
        end_timestamp_mode="always",
        gap_threshold_ms=1500,
    )

    assert [line.id for line in normalized] == ["d", "b", "a", "c"]
    # Strictly increasing timestamps (duplicate 2000 -> 2000, 2001)
    timestamps = [line.timestamp for line in normalized]
    assert timestamps == [500, 2000, 2001, 10000]
    assert all(timestamps[i] < timestamps[i + 1] for i in range(len(timestamps) - 1))

    # For "b": next.timestamp is 2001, raw_end was 3500 -> clamped to min(3500, 2001) = 2001
    assert normalized[1].end_timestamp == 2001
    # Words in "b" had start_ms=1500 < line.timestamp=2000 -> clamped to >= 2000 and <= end_timestamp=2001
    assert normalized[1].words[0].start_ms >= normalized[1].timestamp
    assert normalized[1].words[0].end_ms >= normalized[1].words[0].start_ms
    assert normalized[1].words[0].end_ms <= 2001

    # For "c": raw_end clamped to 10000 == timestamp 10000 -> end_timestamp becomes None
    assert normalized[3].end_timestamp is None
    assert normalized[3].words[0].start_ms >= normalized[3].timestamp
    assert normalized[3].words[0].end_ms >= normalized[3].words[0].start_ms


def test_normalize_dedupes_word_starts_and_strips_phantom_spaces() -> None:
    raw = [
        AlignedLine(
            index=0,
            id="w-dup",
            timestamp=1000,
            end_timestamp=3000,
            text="君と見た空",
            confidence=0.9,
            words=[
                AlignedWord(text=" ", start_ms=900, end_ms=950, confidence=0.4),
                AlignedWord(text=" 君と", start_ms=950, end_ms=1000, confidence=0.9),
                AlignedWord(text=" 見た", start_ms=1000, end_ms=1000, confidence=0.85),
                AlignedWord(text=" 空", start_ms=1000, end_ms=2000, confidence=0.8),
            ],
        )
    ]
    normalized = normalize_for_lyricslide(raw, 5000, "always", 1500)
    words = normalized[0].words
    assert [w.text for w in words] == ["君と", "見た", "空"]
    assert [w.start_ms for w in words] == [1000, 1001, 1002]
    assert all(words[i].start_ms > words[i - 1].start_ms for i in range(1, len(words)))
    assert all(w.end_ms > w.start_ms for w in words)


def test_normalize_end_timestamp_modes_always_gap_never() -> None:
    base_lines = [
        AlignedLine(
            index=0,
            id="l0",
            timestamp=1000,
            end_timestamp=2000,  # gap to l1 (2500) is 500ms < 1500ms
            text="line 0",
            confidence=0.9,
            words=[],
        ),
        AlignedLine(
            index=1,
            id="l1",
            timestamp=2500,
            end_timestamp=4000,  # gap to l2 (7000) is 3000ms >= 1500ms
            text="line 1",
            confidence=0.9,
            words=[],
        ),
        AlignedLine(
            index=2,
            id="l2",
            timestamp=7000,
            end_timestamp=9000,  # final line
            text="line 2",
            confidence=0.9,
            words=[],
        ),
    ]

    always = normalize_for_lyricslide(base_lines, 12000, "always", 1500)
    assert [line.end_timestamp for line in always] == [2000, 4000, 9000]

    gap = normalize_for_lyricslide(base_lines, 12000, "gap", 1500)
    assert [line.end_timestamp for line in gap] == [None, 4000, 9000]

    never = normalize_for_lyricslide(base_lines, 12000, "never", 1500)
    assert [line.end_timestamp for line in never] == [None, None, None]


def test_extract_vad_segments_from_nonspeech_and_fallback() -> None:
    vad = extract_vad_segments(
        nonspeech_sections=[
            {"start": 0.0, "end": 1.0},
            {"start": 4.0, "end": 6.0},
            {"start": 9.0, "end": 10.0},
        ],
        raw_segments=[],
        duration_ms=10000,
        use_vad=True,
    )
    assert [(s.start_ms, s.end_ms) for s in vad] == [(1000, 4000), (6000, 9000)]

    fallback = extract_vad_segments(
        nonspeech_sections=[],
        raw_segments=[
            {"start": 1.0, "end": 2.0, "words": []},
            {"start": 2.1, "end": 3.5, "words": []},
            {"start": 6.0, "end": 7.5, "words": []},
        ],
        duration_ms=10000,
        use_vad=False,
    )
    assert [(s.start_ms, s.end_ms) for s in fallback] == [(1000, 3500), (6000, 7500)]


def test_stable_ts_aligner_with_mock_model() -> None:
    calls: list[tuple[str, tuple[object, ...], dict[str, object]]] = []

    class FakeModel:
        def align(self, audio_path: str, text: str, **kwargs: object) -> object:
            calls.append(("align", (audio_path, text), kwargs))
            return SimpleNamespace(
                segments=[
                    SimpleNamespace(
                        text="上段 下段",
                        start=1.0,
                        end=3.0,
                        words=[
                            SimpleNamespace(word="上段", start=1.0, end=2.0, probability=0.9),
                            SimpleNamespace(word="下段", start=2.0, end=3.0, probability=0.8),
                        ],
                    )
                ],
                nonspeech_sections=[{"start": 0.0, "end": 0.8}, {"start": 3.2, "end": 5.0}],
            )

        def transcribe(self, audio_path: str, **kwargs: object) -> object:
            calls.append(("transcribe", (audio_path,), kwargs))
            return SimpleNamespace(
                segments=[
                    SimpleNamespace(text="自動書き起こし", start=0.5, end=2.5, words=[])
                ],
                nonspeech_sections=[],
            )

    progress_events: list[tuple[str, float, str]] = []
    aligner = StableTsAligner(
        device="cpu",
        model_loader=lambda _model, _dev: FakeModel(),
    )

    res = aligner.align(
        Path("fake.wav"),
        [AlignLineInput(id="row-1", text="上段\n下段")],
        language="ja",
        model="tiny",
        use_vad=True,
        end_timestamp_mode="gap",
        gap_threshold_ms=1500,
        progress_callback=lambda s, p, m: progress_events.append((s, p, m)),
        duration_ms=5000,
        has_vocals=True,
        vocals_url="/api/audio/abc/vocals",
    )
    assert calls[0][0] == "align"
    assert calls[0][1][1] == "上段 下段"
    assert calls[0][2]["original_split"] is True
    assert res.lines[0].text == "上段\n下段"
    assert res.lines[0].id == "row-1"
    assert res.has_vocals is True
    assert res.vocals_url == "/api/audio/abc/vocals"
    assert [(v.start_ms, v.end_ms) for v in res.vad_segments] == [(800, 3200)]
    stages = [s for s, _, _ in progress_events]
    assert "align_loading" in stages
    assert "align_running" in stages
    assert "postprocessing" in stages

    # Empty lines -> transcription mode
    res_tx = aligner.align(Path("fake.wav"), [], language="ja", model="tiny", duration_ms=5000)
    assert calls[1][0] == "transcribe"
    assert res_tx.lines[0].text == "自動書き起こし"
