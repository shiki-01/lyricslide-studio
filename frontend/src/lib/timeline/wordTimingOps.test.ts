import { describe, expect, it } from 'vitest';
import type { StudioLyricsLine, WordTiming } from '$lib/types/lyrics';
import { WORDS_LINK_TOLERANCE_MS, adjustWordEnd, adjustWordStart, moveWordSegment } from './wordTimingOps';

function word(text: string, startMs: number, endMs?: number): WordTiming {
	return endMs !== undefined ? { text, startMs, endMs } : { text, startMs };
}

function lineWithWords(
	overrides: Partial<StudioLyricsLine>,
	words: WordTiming[]
): StudioLyricsLine {
	return {
		id: 'l1',
		timestamp: 1_000,
		text: 'hello world there',
		...overrides,
		formatProps: { ...overrides.formatProps, words }
	};
}

describe('adjustWordStart', () => {
	it('moves a word start within bounds and rounds to the nearest ms', () => {
		const words = [word('hello', 1_000, 1_400), word('world', 1_450, 1_900)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordStart(lines, 'l1', 1, 1_500.6);

		expect(result[0].formatProps?.words?.[1].startMs).toBe(1_501);
		// Original input untouched.
		expect(words[1].startMs).toBe(1_450);
	});

	it('ripples the previous word end when originally adjacent (within tolerance) and linkPrevEnd defaults true', () => {
		const words = [word('hello', 1_000, 1_500), word('world', 1_500 + WORDS_LINK_TOLERANCE_MS, 1_900)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordStart(lines, 'l1', 1, 1_200);
		const resultWords = result[0].formatProps!.words!;

		expect(resultWords[1].startMs).toBe(1_200);
		expect(resultWords[0].endMs).toBe(1_200);
	});

	it('does not ripple and floors at the previous end when linkPrevEnd is false (Shift held)', () => {
		const words = [word('hello', 1_000, 1_500), word('world', 1_500 + WORDS_LINK_TOLERANCE_MS, 1_900)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordStart(lines, 'l1', 1, 1_200, { linkPrevEnd: false });
		const resultWords = result[0].formatProps!.words!;

		expect(resultWords[0].endMs).toBe(1_500);
		expect(resultWords[1].startMs).toBe(1_500); // floored to prevWord.endMs
	});

	it('does not ripple when the original gap exceeds the link tolerance', () => {
		const words = [word('hello', 1_000, 1_400), word('world', 1_400 + WORDS_LINK_TOLERANCE_MS + 1, 1_900)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordStart(lines, 'l1', 1, 1_200);
		const resultWords = result[0].formatProps!.words!;

		expect(resultWords[0].endMs).toBe(1_400);
		expect(resultWords[1].startMs).toBe(1_400); // floored to prevWord.endMs, not linked
	});

	it('floors the first word at the line timestamp (no previous word)', () => {
		const words = [word('hello', 1_000, 1_400), word('world', 1_450, 1_900)];
		const lines = [lineWithWords({ timestamp: 1_000 }, words)];

		const result = adjustWordStart(lines, 'l1', 0, -500);

		expect(result[0].formatProps?.words?.[0].startMs).toBe(1_000);
	});

	it('caps at word.endMs - 1 when the word already has an end', () => {
		const words = [word('hello', 1_000, 1_400), word('world', 1_450, 1_900)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordStart(lines, 'l1', 1, 5_000);

		expect(result[0].formatProps?.words?.[1].startMs).toBe(1_899);
	});

	it('caps at nextWord.startMs - 1 when the word has no end', () => {
		const words = [word('hello', 1_000), word('world', 2_000), word('there', 3_000)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordStart(lines, 'l1', 1, 5_000);

		expect(result[0].formatProps?.words?.[1].startMs).toBe(2_999);
	});

	it('caps at line.endTimestamp - 1 for the last, open word', () => {
		const words = [word('hello', 1_000)];
		const lines = [lineWithWords({ endTimestamp: 3_000 }, words)];

		const result = adjustWordStart(lines, 'l1', 0, 10_000);

		expect(result[0].formatProps?.words?.[0].startMs).toBe(2_999);
	});

	it('falls back to opts.maxEndMs when the line has no endTimestamp', () => {
		const words = [word('hello', 1_000)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordStart(lines, 'l1', 0, 10_000, { maxEndMs: 4_000 });

		expect(result[0].formatProps?.words?.[0].startMs).toBe(3_999);
	});

	it('leaves the start unbounded above when there is no end, next word, endTimestamp or maxEndMs', () => {
		const words = [word('hello', 1_000)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordStart(lines, 'l1', 0, 50_000);

		expect(result[0].formatProps?.words?.[0].startMs).toBe(50_000);
	});

	it('is a safe no-op returning an equivalent clone for an unknown lineId', () => {
		const words = [word('hello', 1_000, 1_400)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordStart(lines, 'missing', 0, 1_200);

		expect(result).toEqual(lines);
		expect(result).not.toBe(lines);
	});

	it('is a safe no-op for an out-of-range wordIndex', () => {
		const words = [word('hello', 1_000, 1_400)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordStart(lines, 'l1', 5, 1_200);

		expect(result).toEqual(lines);
	});

	it('never lands on prevWord.startMs even when prevWord has 0ms duration', () => {
		const words = [word('a', 1_000, 1_000), word('b', 1_200, 1_500)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordStart(lines, 'l1', 1, 900, { linkPrevEnd: false });

		expect(result[0].formatProps?.words?.[1].startMs).toBe(1_001);
	});
});

describe('adjustWordEnd', () => {
	it('moves a word end within bounds', () => {
		const words = [word('hello', 1_000, 1_400), word('world', 1_450, 1_900)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordEnd(lines, 'l1', 0, 1_350.4);

		expect(result[0].formatProps?.words?.[0].endMs).toBe(1_350);
	});

	it('floors at word.startMs + 1', () => {
		const words = [word('hello', 1_000, 1_400)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordEnd(lines, 'l1', 0, 500);

		expect(result[0].formatProps?.words?.[0].endMs).toBe(1_001);
	});

	it('caps at nextWord.startMs when a following word exists', () => {
		const words = [word('hello', 1_000, 1_400), word('world', 2_000, 2_400)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordEnd(lines, 'l1', 0, 5_000);

		expect(result[0].formatProps?.words?.[0].endMs).toBe(2_000);
	});

	it('caps at line.endTimestamp for the last word without exceeding it (no WORD_OUT_OF_RANGE)', () => {
		const words = [word('hello', 1_000, 1_400)];
		const lines = [lineWithWords({ endTimestamp: 3_000 }, words)];

		const result = adjustWordEnd(lines, 'l1', 0, 10_000);

		expect(result[0].formatProps?.words?.[0].endMs).toBe(3_000);
	});

	it('falls back to opts.maxEndMs when the line has no endTimestamp', () => {
		const words = [word('hello', 1_000, 1_400)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordEnd(lines, 'l1', 0, 10_000, { maxEndMs: 4_000 });

		expect(result[0].formatProps?.words?.[0].endMs).toBe(4_000);
	});

	it('is unbounded above for the last word with no next word, endTimestamp or maxEndMs', () => {
		const words = [word('hello', 1_000, 1_400)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordEnd(lines, 'l1', 0, 50_000);

		expect(result[0].formatProps?.words?.[0].endMs).toBe(50_000);
	});

	it('is a safe no-op for an unknown lineId', () => {
		const words = [word('hello', 1_000, 1_400)];
		const lines = [lineWithWords({}, words)];

		const result = adjustWordEnd(lines, 'missing', 0, 1_350);

		expect(result).toEqual(lines);
	});
});

describe('moveWordSegment', () => {
	it('slides a word with duration, preserving its span', () => {
		const words = [word('hello', 1_000, 1_400), word('world', 1_500, 1_900), word('there', 2_000, 2_400)];
		const lines = [lineWithWords({}, words)];

		const result = moveWordSegment(lines, 'l1', 1, 100);
		const w = result[0].formatProps!.words![1];

		expect(w.startMs).toBe(1_600);
		expect(w.endMs).toBe(2_000);
	});

	it('clamps at the lower bound (previous word end) and keeps duration', () => {
		const words = [word('hello', 1_000, 1_400), word('world', 1_500, 1_900), word('there', 2_000, 2_400)];
		const lines = [lineWithWords({}, words)];

		const result = moveWordSegment(lines, 'l1', 1, -10_000);
		const w = result[0].formatProps!.words![1];

		expect(w.startMs).toBe(1_400);
		expect(w.endMs).toBe(1_800); // duration (400ms) preserved
	});

	it('clamps at the upper bound (next word start) and keeps duration', () => {
		const words = [word('hello', 1_000, 1_400), word('world', 1_500, 1_900), word('there', 2_000, 2_400)];
		const lines = [lineWithWords({}, words)];

		const result = moveWordSegment(lines, 'l1', 1, 10_000);
		const w = result[0].formatProps!.words![1];

		expect(w.endMs).toBe(2_000); // clamps to nextWord.startMs
		expect(w.startMs).toBe(1_600); // duration (400ms) preserved
	});

	it('moves an open word (no endMs) without introducing an endMs', () => {
		const words = [word('hello', 1_000), word('world', 2_000)];
		const lines = [lineWithWords({}, words)];

		const result = moveWordSegment(lines, 'l1', 0, 300);
		const w = result[0].formatProps!.words![0];

		expect(w.startMs).toBe(1_300);
		expect(w.endMs).toBeUndefined();
	});

	it('floors the first word at the line timestamp', () => {
		const words = [word('hello', 1_000, 1_400), word('world', 1_500, 1_900)];
		const lines = [lineWithWords({ timestamp: 1_000 }, words)];

		const result = moveWordSegment(lines, 'l1', 0, -5_000);
		const w = result[0].formatProps!.words![0];

		expect(w.startMs).toBe(1_000);
		expect(w.endMs).toBe(1_400);
	});

	it('caps the last word at line.endTimestamp minus its duration', () => {
		const words = [word('hello', 1_000, 1_400)];
		const lines = [lineWithWords({ endTimestamp: 3_000 }, words)];

		const result = moveWordSegment(lines, 'l1', 0, 10_000);
		const w = result[0].formatProps!.words![0];

		expect(w.endMs).toBe(3_000);
		expect(w.startMs).toBe(2_600);
	});

	it('is unbounded above for the last open word with no endTimestamp or maxEndMs', () => {
		const words = [word('hello', 1_000)];
		const lines = [lineWithWords({}, words)];

		const result = moveWordSegment(lines, 'l1', 0, 50_000);

		expect(result[0].formatProps?.words?.[0].startMs).toBe(51_000);
	});

	it('is a safe no-op for an unknown lineId', () => {
		const words = [word('hello', 1_000, 1_400)];
		const lines = [lineWithWords({}, words)];

		const result = moveWordSegment(lines, 'missing', 0, 100);

		expect(result).toEqual(lines);
	});

	it('prevents an open word from landing on nextWord.startMs when dragged right', () => {
		const words = [word('hello', 1_000), word('world', 2_000)];
		const lines = [lineWithWords({}, words)];

		const result = moveWordSegment(lines, 'l1', 0, 5_000);

		expect(result[0].formatProps?.words?.[0].startMs).toBe(1_999);
	});

	it('prevents a word from landing on prevWord.startMs even when prevWord has 0ms duration', () => {
		const words = [word('a', 1_000, 1_000), word('b', 1_200, 1_500)];
		const lines = [lineWithWords({}, words)];

		const result = moveWordSegment(lines, 'l1', 1, -5_000);

		expect(result[0].formatProps?.words?.[1].startMs).toBe(1_001);
	});
});
