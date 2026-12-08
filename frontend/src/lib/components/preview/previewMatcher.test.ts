import { describe, expect, it } from 'vitest';
import type { StudioLyricsLine, WordTiming } from '../../types/lyrics';
import {
	findActiveLineIndex,
	findActiveWordState,
	findLastStartIndex,
	findNextLineIndex,
	type TimedLine
} from './previewMatcher';

const lines: TimedLine[] = [
	{ timestamp: 1000 },
	{ timestamp: 2000, endTimestamp: 2800 },
	{ timestamp: 4000 }
];

describe('findLastStartIndex', () => {
	it('returns -1 before the first line', () => {
		expect(findLastStartIndex(lines, 500)).toBe(-1);
	});

	it('returns the exact index on an exact timestamp match', () => {
		expect(findLastStartIndex(lines, 2000)).toBe(1);
	});

	it('returns the last line whose timestamp is <= ms, between lines', () => {
		expect(findLastStartIndex(lines, 3500)).toBe(1);
	});

	it('returns the last index once past every timestamp', () => {
		expect(findLastStartIndex(lines, 999_999)).toBe(2);
	});

	it('returns -1 for an empty array', () => {
		expect(findLastStartIndex([], 0)).toBe(-1);
	});
});

describe('findActiveLineIndex', () => {
	it('is active with no endTimestamp once its timestamp has passed', () => {
		expect(findActiveLineIndex(lines, 1500)).toBe(0);
	});

	it('is active while ms is before endTimestamp', () => {
		expect(findActiveLineIndex(lines, 2799)).toBe(1);
	});

	it('is inactive (-1) once ms reaches endTimestamp (ms < endTimestamp only)', () => {
		expect(findActiveLineIndex(lines, 2800)).toBe(-1);
	});

	it('stays inactive until the next line starts', () => {
		expect(findActiveLineIndex(lines, 3999)).toBe(-1);
	});

	it('returns -1 before the first line', () => {
		expect(findActiveLineIndex(lines, 0)).toBe(-1);
	});
});

describe('findNextLineIndex', () => {
	it('returns the first line when ms is before everything', () => {
		expect(findNextLineIndex(lines, 0)).toBe(0);
	});

	it('returns the next line strictly after ms', () => {
		expect(findNextLineIndex(lines, 2000)).toBe(2);
	});

	it('returns -1 once past every line', () => {
		expect(findNextLineIndex(lines, 4000)).toBe(-1);
	});

	it('returns -1 for an empty array', () => {
		expect(findNextLineIndex([], 0)).toBe(-1);
	});
});

function makeLine(words: WordTiming[] | undefined): StudioLyricsLine {
	return { id: 'l1', timestamp: 0, text: 'hello world', formatProps: { words } };
}

describe('findActiveWordState', () => {
	it('returns -1/0 when the line has no words', () => {
		expect(findActiveWordState(null, 100)).toEqual({ wordIndex: -1, progress: 0 });
		expect(findActiveWordState(makeLine(undefined), 100)).toEqual({ wordIndex: -1, progress: 0 });
		expect(findActiveWordState(makeLine([]), 100)).toEqual({ wordIndex: -1, progress: 0 });
	});

	it('returns -1 before the first word starts', () => {
		const line = makeLine([{ text: 'hello', startMs: 100, endMs: 300 }]);
		expect(findActiveWordState(line, 50)).toEqual({ wordIndex: -1, progress: 0 });
	});

	it('computes fractional progress within an explicit startMs/endMs window', () => {
		const line = makeLine([{ text: 'hello', startMs: 0, endMs: 200 }]);
		expect(findActiveWordState(line, 100)).toEqual({ wordIndex: 0, progress: 0.5 });
		expect(findActiveWordState(line, 0)).toEqual({ wordIndex: 0, progress: 0 });
	});

	it('is inactive once ms reaches endMs but the next word has not started', () => {
		const line = makeLine([
			{ text: 'hello', startMs: 0, endMs: 200 },
			{ text: 'world', startMs: 400 }
		]);
		expect(findActiveWordState(line, 200)).toEqual({ wordIndex: -1, progress: 1 });
		expect(findActiveWordState(line, 399)).toEqual({ wordIndex: -1, progress: 1 });
	});

	it('falls back to the next word start as the end when endMs is missing', () => {
		const line = makeLine([
			{ text: 'hello', startMs: 0 },
			{ text: 'world', startMs: 400 }
		]);
		expect(findActiveWordState(line, 200)).toEqual({ wordIndex: 0, progress: 0.5 });
	});

	it('treats the last word with no endMs as fully active once reached', () => {
		const line = makeLine([{ text: 'hello', startMs: 0 }]);
		expect(findActiveWordState(line, 10_000)).toEqual({ wordIndex: 0, progress: 1 });
	});

	it('moves on to the next word once it starts', () => {
		const line = makeLine([
			{ text: 'hello', startMs: 0, endMs: 200 },
			{ text: 'world', startMs: 200, endMs: 400 }
		]);
		expect(findActiveWordState(line, 300)).toEqual({ wordIndex: 1, progress: 0.5 });
	});
});
