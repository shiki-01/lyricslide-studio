"""Post-processing and LyricSlide compatibility normalization for alignment results."""

from __future__ import annotations

import math
from typing import Any

from lyricslide_backend.schemas import (
    AlignedLine,
    AlignedWord,
    AlignLineInput,
    EndTimestampMode,
    VadSegment,
    WordGranularity,
)


def _clamp_confidence(value: Any) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(num):
        return 0.0
    return round(min(1.0, max(0.0, num)), 4)


def _to_ms(value: Any, *, is_seconds: bool) -> int | None:
    if value is None:
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num):
        return None
    ms = round(num * 1000.0) if is_seconds else round(num)
    return max(0, int(ms))


def _extract_word(raw_word: dict[str, Any]) -> AlignedWord:
    text = str(raw_word.get("text") if "text" in raw_word else raw_word.get("word", ""))
    start_ms = (
        _to_ms(raw_word.get("startMs"), is_seconds=False)
        if "startMs" in raw_word
        else _to_ms(raw_word.get("start_ms"), is_seconds=False)
        if "start_ms" in raw_word
        else _to_ms(raw_word.get("start"), is_seconds=True)
    )
    end_ms = (
        _to_ms(raw_word.get("endMs"), is_seconds=False)
        if "endMs" in raw_word
        else _to_ms(raw_word.get("end_ms"), is_seconds=False)
        if "end_ms" in raw_word
        else _to_ms(raw_word.get("end"), is_seconds=True)
    )
    resolved_start = start_ms if start_ms is not None else 0
    resolved_end = end_ms if end_ms is not None else resolved_start
    if resolved_end < resolved_start:
        resolved_end = resolved_start

    raw_conf = (
        raw_word.get("confidence")
        if "confidence" in raw_word
        else raw_word.get("probability", 0.0)
    )
    return AlignedWord(
        text=text,
        start_ms=resolved_start,
        end_ms=resolved_end,
        confidence=_clamp_confidence(raw_conf),
    )


def _extract_segment_fields(
    seg: dict[str, Any],
) -> tuple[int, int | None, float, list[AlignedWord]]:
    raw_words = seg.get("words") or []
    words = [_extract_word(w) for w in raw_words if isinstance(w, dict)]

    seg_start = (
        _to_ms(seg.get("startMs"), is_seconds=False)
        if "startMs" in seg
        else _to_ms(seg.get("start_ms"), is_seconds=False)
        if "start_ms" in seg
        else _to_ms(seg.get("start"), is_seconds=True)
    )
    seg_end = (
        _to_ms(seg.get("endMs"), is_seconds=False)
        if "endMs" in seg
        else _to_ms(seg.get("end_ms"), is_seconds=False)
        if "end_ms" in seg
        else _to_ms(seg.get("end"), is_seconds=True)
    )

    if seg_start is None:
        seg_start = words[0].start_ms if words else 0
    if seg_end is None and words:
        seg_end = words[-1].end_ms

    if words:
        confidence = _clamp_confidence(sum(w.confidence for w in words) / len(words))
    elif "confidence" in seg:
        confidence = _clamp_confidence(seg.get("confidence"))
    elif "probability" in seg:
        confidence = _clamp_confidence(seg.get("probability"))
    else:
        confidence = 0.0

    return seg_start, seg_end, confidence, words


def _merge_segment_group(
    group: list[dict[str, Any]],
) -> tuple[int, int | None, float, list[AlignedWord]]:
    all_words: list[AlignedWord] = []
    starts: list[int] = []
    ends: list[int] = []
    confs: list[float] = []

    for seg in group:
        start_ms, end_ms, conf, words = _extract_segment_fields(seg)
        starts.append(start_ms)
        if end_ms is not None:
            ends.append(end_ms)
        all_words.extend(words)
        if not words and conf > 0.0:
            confs.append(conf)

    start_ms = min(starts) if starts else 0
    end_ms = max(ends) if ends else (all_words[-1].end_ms if all_words else None)
    if all_words:
        confidence = _clamp_confidence(
            sum(w.confidence for w in all_words) / len(all_words)
        )
    elif confs:
        confidence = _clamp_confidence(sum(confs) / len(confs))
    else:
        confidence = 0.0
    return start_ms, end_ms, confidence, all_words


def _partition_indices_by_weights(total_items: int, weights: list[int]) -> list[tuple[int, int]]:
    """Partition `total_items` (>= len(weights)) into len(weights) non-empty contiguous ranges."""
    n = len(weights)
    if n == 0:
        return []
    if total_items < n:
        raise ValueError("total_items must be >= len(weights)")

    safe_weights = [max(1, w) for w in weights]
    total_weight = sum(safe_weights)
    ranges: list[tuple[int, int]] = []
    cursor = 0
    cum_weight = 0

    for i, w in enumerate(safe_weights):
        remaining_buckets = n - i - 1
        if remaining_buckets == 0:
            end = total_items
        else:
            cum_weight += w
            ideal_end = round(total_items * (cum_weight / total_weight))
            min_end = cursor + 1
            max_end = total_items - remaining_buckets
            end = max(min_end, min(max_end, ideal_end))
        ranges.append((cursor, end))
        cursor = end

    return ranges


def resolve_input_lines(
    lines: list[AlignLineInput] | None,
    lyrics_text: str | None,
) -> list[AlignLineInput]:
    """Resolve `AlignRequest.lines` or `AlignRequest.lyrics_text` into a list of AlignLineInput."""
    if lines is not None:
        return list(lines)
    if lyrics_text is not None:
        return [AlignLineInput(id=None, text=line) for line in lyrics_text.splitlines()]
    return []


def prepare_lines_for_alignment(
    lines: list[AlignLineInput] | None,
    lyrics_text: str | None = None,
) -> tuple[list[tuple[int, AlignLineInput]], str]:
    """Flatten internal newlines within each non-empty line for stable-ts `original_split=True`.

    Returns:
        (indexed_non_empty_lines, prepared_text) where each line in `prepared_text`
        corresponds 1-to-1 with an entry in `indexed_non_empty_lines`.
    """
    resolved = resolve_input_lines(lines, lyrics_text)
    non_empty: list[tuple[int, AlignLineInput]] = []
    flattened_lines: list[str] = []

    for idx, item in enumerate(resolved):
        parts = [part.strip() for part in item.text.splitlines() if part.strip()]
        if not parts:
            continue
        non_empty.append((idx, item))
        flattened_lines.append(" ".join(parts))

    return non_empty, "\n".join(flattened_lines)


def rebind_aligned_lines(
    input_lines: list[AlignLineInput],
    raw_segments: list[dict[str, Any]],
) -> list[AlignedLine]:
    """Rebind stable-ts raw segments back to original AlignLineInput texts (preserving internal \\n).

    When `input_lines` contains no non-empty lines (transcription mode), segments are
    converted directly into `AlignedLine` objects.
    When `len(raw_segments) != len(non_empty_lines)`, falls back safely without crashing.
    """
    non_empty = [
        (idx, line) for idx, line in enumerate(input_lines) if line.text.strip()
    ]

    # Transcription mode (no reference lyric lines supplied)
    if not non_empty:
        transcribed: list[AlignedLine] = []
        for seg in raw_segments:
            text = str(seg.get("text") or "").strip()
            if not text:
                continue
            start_ms, end_ms, confidence, words = _extract_segment_fields(seg)
            transcribed.append(
                AlignedLine(
                    index=len(transcribed),
                    id=None,
                    timestamp=start_ms,
                    end_timestamp=end_ms,
                    text=text,
                    confidence=confidence,
                    words=words,
                )
            )
        return transcribed

    n_lines = len(non_empty)
    n_segs = len(raw_segments)

    # Ideal 1-to-1 match: preserve original line text (including internal \n) verbatim
    if n_segs == n_lines:
        rebound: list[AlignedLine] = []
        for (orig_idx, orig_line), seg in zip(non_empty, raw_segments):
            start_ms, end_ms, confidence, words = _extract_segment_fields(seg)
            rebound.append(
                AlignedLine(
                    index=orig_idx,
                    id=orig_line.id,
                    timestamp=start_ms,
                    end_timestamp=end_ms,
                    text=orig_line.text,
                    confidence=confidence,
                    words=words,
                )
            )
        return rebound

    # Defensive fallback 1: aligner returned zero segments
    if n_segs == 0:
        return [
            AlignedLine(
                index=orig_idx,
                id=orig_line.id,
                timestamp=pos,
                end_timestamp=None,
                text=orig_line.text,
                confidence=0.0,
                words=[],
            )
            for pos, (orig_idx, orig_line) in enumerate(non_empty)
        ]

    char_weights = [
        max(1, len("".join(line.text.split()))) for _, line in non_empty
    ]

    # Defensive fallback 2: more segments than input lines -> merge buckets proportionally
    if n_segs > n_lines:
        ranges = _partition_indices_by_weights(n_segs, char_weights)
        merged: list[AlignedLine] = []
        for (orig_idx, orig_line), (lo, hi) in zip(non_empty, ranges):
            start_ms, end_ms, confidence, words = _merge_segment_group(
                raw_segments[lo:hi]
            )
            merged.append(
                AlignedLine(
                    index=orig_idx,
                    id=orig_line.id,
                    timestamp=start_ms,
                    end_timestamp=end_ms,
                    text=orig_line.text,
                    confidence=confidence,
                    words=words,
                )
            )
        return merged

    # Defensive fallback 3: fewer segments than input lines
    # First try partitioning flattened word stream if enough words exist.
    flat_words: list[AlignedWord] = []
    seg_starts: list[int] = []
    seg_ends: list[int] = []
    seg_confs: list[float] = []
    for seg in raw_segments:
        s_ms, e_ms, conf, words = _extract_segment_fields(seg)
        seg_starts.append(s_ms)
        if e_ms is not None:
            seg_ends.append(e_ms)
        if conf > 0.0:
            seg_confs.append(conf)
        flat_words.extend(words)

    if len(flat_words) >= n_lines:
        word_ranges = _partition_indices_by_weights(len(flat_words), char_weights)
        rebound_from_words: list[AlignedLine] = []
        for (orig_idx, orig_line), (lo, hi) in zip(non_empty, word_ranges):
            chunk = flat_words[lo:hi]
            start_ms = chunk[0].start_ms
            end_ms = chunk[-1].end_ms
            confidence = _clamp_confidence(
                sum(w.confidence for w in chunk) / len(chunk)
            )
            rebound_from_words.append(
                AlignedLine(
                    index=orig_idx,
                    id=orig_line.id,
                    timestamp=start_ms,
                    end_timestamp=end_ms,
                    text=orig_line.text,
                    confidence=confidence,
                    words=chunk,
                )
            )
        return rebound_from_words

    # Otherwise interpolate timestamps across overall observed segment span.
    span_start = min(seg_starts) if seg_starts else 0
    span_end = max(seg_ends) if seg_ends else span_start + n_lines * 1000
    if span_end <= span_start:
        span_end = span_start + n_lines * 1000
    total_span = span_end - span_start
    total_weight = sum(char_weights)
    fallback_conf = _clamp_confidence(
        sum(seg_confs) / len(seg_confs) if seg_confs else 0.0
    )

    interpolated: list[AlignedLine] = []
    acc_weight = 0
    for (orig_idx, orig_line), w in zip(non_empty, char_weights):
        start_ms = span_start + round(total_span * (acc_weight / total_weight))
        acc_weight += w
        end_ms = span_start + round(total_span * (acc_weight / total_weight))
        interpolated.append(
            AlignedLine(
                index=orig_idx,
                id=orig_line.id,
                timestamp=start_ms,
                end_timestamp=max(start_ms, end_ms),
                text=orig_line.text,
                confidence=fallback_conf,
                words=[],
            )
        )
    return interpolated


def sanitize_words_for_line(
    words: list[AlignedWord],
    line_text: str | None = None,
) -> list[AlignedWord]:
    """Remove phantom Whisper whitespace and fold standalone whitespace tokens.

    - When `line_text` is provided and its non-whitespace characters match `words`,
      only whitespace that actually existed at the corresponding character boundary
      in `line_text` is kept (attached to the preceding word, never standalone).
    - When `line_text` contains no whitespace at all, all whitespace is stripped.
    - Otherwise, leading/trailing phantom whitespace (unless present in `line_text`)
      is stripped and any standalone whitespace-only tokens are folded into the
      preceding word so no single-space word tokens are emitted.
    """
    if not words:
        return []

    if line_text is not None and not any(ch.isspace() for ch in line_text):
        stripped: list[AlignedWord] = []
        for word in words:
            cleaned_text = "".join(ch for ch in word.text if not ch.isspace())
            if not cleaned_text:
                continue
            stripped.append(word.model_copy(update={"text": cleaned_text}))
        return stripped

    # Exact character-boundary correspondence against `line_text` (standard in forced alignment)
    if line_text is not None:
        ref_chars: list[str] = []
        allowed_space_before: set[int] = set()
        saw_ws = False
        for ch in line_text:
            if ch.isspace():
                saw_ws = True
            else:
                if saw_ws:
                    allowed_space_before.add(len(ref_chars))
                    saw_ws = False
                ref_chars.append(ch)
        if saw_ws:
            allowed_space_before.add(len(ref_chars))

        word_chars = [ch for w in words for ch in w.text if not ch.isspace()]
        if word_chars == ref_chars:
            cleaned: list[AlignedWord] = []
            char_cursor = 0
            pending_space = False

            for word in words:
                buf: list[str] = []
                for ch in word.text:
                    if ch.isspace():
                        pending_space = True
                        continue
                    if pending_space and char_cursor in allowed_space_before:
                        if buf:
                            buf.append(" ")
                        elif cleaned and not cleaned[-1].text.endswith(" "):
                            cleaned[-1] = cleaned[-1].model_copy(
                                update={"text": f"{cleaned[-1].text} "}
                            )
                    pending_space = False
                    buf.append(ch)
                    char_cursor += 1
                if buf:
                    cleaned.append(word.model_copy(update={"text": "".join(buf)}))

            return cleaned

    # Fallback when `line_text` is absent (transcription mode) or mismatched
    allow_leading = bool(line_text) and line_text[0].isspace()
    allow_trailing = bool(line_text) and line_text[-1].isspace()

    cleaned_fb: list[AlignedWord] = []
    for word in words:
        if not word.text:
            continue
        if word.text.isspace():
            if cleaned_fb and not cleaned_fb[-1].text[-1].isspace():
                cleaned_fb[-1] = cleaned_fb[-1].model_copy(
                    update={"text": f"{cleaned_fb[-1].text} "}
                )
            continue

        text = word.text
        if not cleaned_fb and not allow_leading:
            text = text.lstrip()
        elif cleaned_fb and text[0].isspace():
            # Attach inter-word leading space to the previous word instead of keeping
            # leading whitespace that later splits into a standalone space token.
            if not cleaned_fb[-1].text[-1].isspace():
                cleaned_fb[-1] = cleaned_fb[-1].model_copy(
                    update={"text": f"{cleaned_fb[-1].text} "}
                )
            text = text.lstrip()

        if text:
            cleaned_fb.append(word.model_copy(update={"text": text}))

    if cleaned_fb and not allow_trailing:
        last_text = cleaned_fb[-1].text.rstrip()
        if last_text:
            cleaned_fb[-1] = cleaned_fb[-1].model_copy(update={"text": last_text})
        else:
            cleaned_fb.pop()

    return cleaned_fb


def ensure_unique_word_starts(
    words: list[AlignedWord],
    *,
    min_start_ms: int = 0,
    max_end_ms: int | None = None,
) -> list[AlignedWord]:
    """Enforce strictly increasing `start_ms` across words in reading order.

    Guarantees (whenever `max_end_ms` is None or `max_end_ms - min_start_ms >= len(words) - 1`):
    - `start_ms >= min_start_ms`
    - `words[i].start_ms > words[i - 1].start_ms` (minimum +1ms separation)
    - `end_ms >= start_ms + 1` when span permits (`max_end_ms - min_start_ms >= len(words)`),
      otherwise `end_ms >= start_ms`
    - `end_ms <= next_word.start_ms` and `end_ms <= max_end_ms` (when `max_end_ms` is set)
    """
    if not words:
        return []

    n = len(words)
    lo = max(0, int(min_start_ms))
    hi = max(lo, int(max_end_ms)) if max_end_ms is not None else None

    if hi is not None and hi - lo < n - 1:
        # Degenerate range with fewer distinct integer ms than words: clamp safely into [lo, hi].
        result_deg: list[AlignedWord] = []
        prev_s = lo
        for word in words:
            w_start = max(prev_s, min(hi, max(lo, int(word.start_ms))))
            w_end = max(w_start, min(hi, int(word.end_ms)))
            result_deg.append(
                AlignedWord(
                    text=word.text,
                    start_ms=w_start,
                    end_ms=w_end,
                    confidence=_clamp_confidence(word.confidence),
                )
            )
            prev_s = w_start
        return result_deg

    has_full_duration_room = hi is None or (hi - lo >= n)

    starts: list[int] = []
    for i, word in enumerate(words):
        raw_s = max(lo, int(word.start_ms))
        if hi is not None:
            max_s = hi - (n - i) if has_full_duration_room else hi - (n - 1 - i)
            raw_s = min(raw_s, max_s)
        if i > 0 and raw_s <= starts[i - 1]:
            raw_s = starts[i - 1] + 1
        starts.append(raw_s)

    result: list[AlignedWord] = []
    for i, word in enumerate(words):
        w_start = starts[i]
        next_start = starts[i + 1] if i + 1 < n else None
        upper_end = next_start if next_start is not None else hi
        min_end = (
            w_start + 1
            if (upper_end is None or upper_end > w_start)
            else w_start
        )
        raw_end = int(word.end_ms)
        w_end = max(min_end, raw_end)
        if upper_end is not None:
            w_end = min(w_end, upper_end)
        w_end = max(w_start, w_end)

        result.append(
            AlignedWord(
                text=word.text,
                start_ms=w_start,
                end_ms=w_end,
                confidence=_clamp_confidence(word.confidence),
            )
        )

    return result


def normalize_for_lyricslide(
    lines: list[AlignedLine],
    duration_ms: int,
    end_timestamp_mode: EndTimestampMode,
    gap_threshold_ms: int,
) -> list[AlignedLine]:
    """Enforce LyricSlide strict timing invariants on aligned lines.

    Guarantees:
    - Non-negative timestamps clamped to `duration_ms` (when `duration_ms > 0`)
    - Ascending sort order
    - Strictly increasing timestamps (duplicate collision resolved with +1ms step)
    - `endTimestamp` controlled by `end_timestamp_mode` ("always" | "gap" | "never")
    - Word timestamps sanitized (no phantom/standalone spaces) and clamped with strictly
      increasing `startMs` (`startMs >= line.timestamp`, `endMs >= startMs`)
    """
    if not lines:
        return []

    max_ms = max(0, int(duration_ms))
    threshold_ms = max(0, int(gap_threshold_ms))

    # Step 1: clamp raw start/end and preserve original order for stable tie-breaking
    prepared: list[tuple[int, int, int | None, AlignedLine]] = []
    for pos, line in enumerate(lines):
        ts = max(0, int(line.timestamp))
        raw_end = (
            max(0, int(line.end_timestamp))
            if line.end_timestamp is not None
            else None
        )
        if max_ms > 0:
            ts = min(ts, max_ms)
            if raw_end is not None:
                raw_end = min(raw_end, max_ms)
        prepared.append((ts, pos, raw_end, line))

    # Step 2: ascending sort by timestamp (stable via original position)
    prepared.sort(key=lambda item: (item[0], item[1]))

    # Step 3: resolve duplicate / non-increasing timestamps (min 1ms spacing)
    adjusted_starts: list[int] = []
    for i, (ts, _pos, _raw_end, _line) in enumerate(prepared):
        if i > 0 and ts <= adjusted_starts[i - 1]:
            ts = adjusted_starts[i - 1] + 1
        adjusted_starts.append(ts)

    # Step 4 & 5: apply endTimestampMode and sanitize/clamp words with unique starts
    normalized: list[AlignedLine] = []
    count = len(prepared)
    for i, (_orig_ts, _pos, raw_end, line) in enumerate(prepared):
        start_ms = adjusted_starts[i]
        next_start_ms = adjusted_starts[i + 1] if i + 1 < count else None

        final_end: int | None
        if end_timestamp_mode == "never":
            final_end = None
        elif end_timestamp_mode == "always":
            if raw_end is None:
                final_end = None
            else:
                candidate = (
                    min(raw_end, next_start_ms)
                    if next_start_ms is not None
                    else raw_end
                )
                final_end = candidate if candidate > start_ms else None
        else:  # "gap"
            if raw_end is None:
                final_end = None
            elif next_start_ms is None:
                final_end = raw_end if raw_end > start_ms else None
            else:
                gap = next_start_ms - raw_end
                if gap >= threshold_ms:
                    candidate = min(raw_end, next_start_ms)
                    final_end = candidate if candidate > start_ms else None
                else:
                    final_end = None

        word_upper: int | None
        if final_end is not None:
            word_upper = final_end
        elif max_ms > 0:
            word_upper = max(max_ms, start_ms)
        else:
            word_upper = None

        sanitized_words = sanitize_words_for_line(line.words, line.text)
        clamped_words = ensure_unique_word_starts(
            sanitized_words,
            min_start_ms=start_ms,
            max_end_ms=word_upper,
        )

        normalized.append(
            AlignedLine(
                index=line.index,
                id=line.id,
                timestamp=start_ms,
                end_timestamp=final_end,
                text=line.text,
                confidence=_clamp_confidence(line.confidence),
                words=clamped_words,
            )
        )

    return normalized


def extract_vad_segments(
    nonspeech_sections: list[dict[str, Any]] | None,
    raw_segments: list[dict[str, Any]],
    duration_ms: int,
    use_vad: bool,
) -> list[VadSegment]:
    """Build speech VadSegment intervals from stable-ts nonspeech_sections or segment boundaries."""
    max_ms = max(0, int(duration_ms))
    if max_ms == 0:
        for seg in raw_segments:
            end_ms = _to_ms(seg.get("end"), is_seconds=True)
            if end_ms is not None and end_ms > max_ms:
                max_ms = end_ms

    # Primary: complement Silero VAD nonspeech_sections inside [0, max_ms]
    if use_vad and nonspeech_sections and max_ms > 0:
        silent_intervals: list[tuple[int, int]] = []
        for item in nonspeech_sections:
            if not isinstance(item, dict):
                continue
            s = _to_ms(item.get("start"), is_seconds=True)
            e = _to_ms(item.get("end"), is_seconds=True)
            if s is None or e is None:
                continue
            s = max(0, min(s, max_ms))
            e = max(s, min(e, max_ms))
            if e > s:
                silent_intervals.append((s, e))

        if silent_intervals:
            silent_intervals.sort()
            merged_silent: list[tuple[int, int]] = [silent_intervals[0]]
            for s, e in silent_intervals[1:]:
                prev_s, prev_e = merged_silent[-1]
                if s <= prev_e:
                    merged_silent[-1] = (prev_s, max(prev_e, e))
                else:
                    merged_silent.append((s, e))

            speech: list[VadSegment] = []
            cursor = 0
            for s, e in merged_silent:
                if s - cursor >= 50:
                    speech.append(VadSegment(start_ms=cursor, end_ms=s))
                cursor = max(cursor, e)
            if max_ms - cursor >= 50:
                speech.append(VadSegment(start_ms=cursor, end_ms=max_ms))
            return speech

    # Fallback: merge aligned segment spans
    spans: list[tuple[int, int]] = []
    for seg in raw_segments:
        s_ms, e_ms, _conf, _words = _extract_segment_fields(seg)
        if e_ms is None or e_ms <= s_ms:
            continue
        if max_ms > 0:
            s_ms = min(s_ms, max_ms)
            e_ms = min(e_ms, max_ms)
        if e_ms > s_ms:
            spans.append((s_ms, e_ms))

    if not spans:
        return []

    spans.sort()
    merged: list[tuple[int, int]] = [spans[0]]
    for s, e in spans[1:]:
        prev_s, prev_e = merged[-1]
        if s <= prev_e + 150:
            merged[-1] = (prev_s, max(prev_e, e))
        else:
            merged.append((s, e))

    return [VadSegment(start_ms=s, end_ms=e) for s, e in merged]


def split_words_to_chars(words: list[AlignedWord]) -> list[AlignedWord]:
    """Split word-level timings into 1-character timings while preserving text and unique starts.

    - Never emits standalone whitespace-only tokens: internal/between-word whitespace is
      attached to the preceding character token (or prepended to the first character if no
      preceding token exists), so `"".join(c.text for c in out)` preserves non-empty text
      without creating 0ms single-space tokens.
    - Non-whitespace characters evenly share `[w.start_ms, w.end_ms]`, with rounding remainder
      absorbed into the final character of each word.
    - Output tokens always have strictly increasing `start_ms` (`start_ms > prev.start_ms`).
    """
    if not words:
        return []

    result: list[AlignedWord] = []
    pending_leading_ws = ""
    prev_start = 0

    for word in words:
        text = word.text
        if not text:
            continue

        conf = _clamp_confidence(word.confidence)
        w_start = max(prev_start, max(0, int(word.start_ms)))
        w_end = max(w_start, max(0, int(word.end_ms)))

        non_ws_count = sum(1 for ch in text if not ch.isspace())
        if non_ws_count == 0:
            # Whitespace-only word: fold into preceding character token (or buffer if leading).
            if result:
                result[-1] = result[-1].model_copy(update={"text": f"{result[-1].text}{text}"})
            else:
                pending_leading_ws += text
            continue

        span = w_end - w_start
        emitted_non_ws = 0

        for ch in text:
            if ch.isspace():
                if result:
                    result[-1] = result[-1].model_copy(update={"text": f"{result[-1].text}{ch}"})
                else:
                    pending_leading_ws += ch
                continue

            raw_start = w_start + round(span * (emitted_non_ws / non_ws_count))
            emitted_non_ws += 1
            if emitted_non_ws == non_ws_count:
                raw_end = w_end
            else:
                raw_end = w_start + round(span * (emitted_non_ws / non_ws_count))

            c_start = max(prev_start, min(raw_start, w_end))
            c_end = w_end if emitted_non_ws == non_ws_count else max(c_start, min(raw_end, w_end))

            token_text = f"{pending_leading_ws}{ch}" if pending_leading_ws else ch
            pending_leading_ws = ""

            result.append(
                AlignedWord(
                    text=token_text,
                    start_ms=c_start,
                    end_ms=c_end,
                    confidence=conf,
                )
            )
            prev_start = c_start

    return ensure_unique_word_starts(result)


def clamp_words_to_range(
    words: list[AlignedWord],
    start_ms: int,
    end_ms: int,
) -> list[AlignedWord]:
    """Strictly clamp word timings into `[start_ms, end_ms]` with strictly increasing starts."""
    if not words:
        return []

    lo = max(0, int(start_ms))
    hi = max(lo, int(end_ms))
    return ensure_unique_word_starts(words, min_start_ms=lo, max_end_ms=hi)


def fallback_even_words(
    text: str,
    start_ms: int,
    end_ms: int,
    granularity: WordGranularity,
) -> list[AlignedWord]:
    """Defensive evenly-distributed fallback words (`confidence=0.0`) when alignment yields nothing."""
    parts = [part.strip() for part in text.splitlines() if part.strip()]
    clean_text = " ".join(parts)
    if not clean_text:
        return []

    lo = max(0, int(start_ms))
    hi = max(lo, int(end_ms))

    if granularity == "char":
        chars = split_words_to_chars(
            [AlignedWord(text=clean_text, start_ms=lo, end_ms=hi, confidence=0.0)]
        )
        return clamp_words_to_range(chars, lo, hi)

    raw_tokens = [tok for tok in clean_text.split(" ") if tok]
    tokens = [tok if idx == len(raw_tokens) - 1 else f"{tok} " for idx, tok in enumerate(raw_tokens)]
    if not tokens:
        return []

    weights = [max(1, len(tok.strip())) for tok in tokens]
    total_weight = sum(weights)
    span = hi - lo

    result: list[AlignedWord] = []
    cum_weight = 0
    prev_start = lo
    n_tokens = len(tokens)

    for idx, (tok, weight) in enumerate(zip(tokens, weights)):
        raw_start = lo + round(span * (cum_weight / total_weight))
        cum_weight += weight
        raw_end = hi if idx == n_tokens - 1 else lo + round(span * (cum_weight / total_weight))

        t_start = max(prev_start, min(raw_start, hi))
        t_end = hi if idx == n_tokens - 1 else max(t_start, min(raw_end, hi))

        result.append(
            AlignedWord(
                text=tok,
                start_ms=t_start,
                end_ms=t_end,
                confidence=0.0,
            )
        )
        prev_start = t_start

    return clamp_words_to_range(result, lo, hi)
