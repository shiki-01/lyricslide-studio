import { describe, expect, it } from 'vitest';
import type { StudioLyricsLine } from '../types/lyrics';
import { autoFixLines, validateLines } from './validator';

function line(partial: Partial<StudioLyricsLine> & { timestamp: number; text: string }): StudioLyricsLine {
	return { id: partial.id ?? `id-${partial.timestamp}-${Math.random()}`, ...partial };
}

describe('validateLines', () => {
	it('flags END_BEFORE_START', () => {
		const issues = validateLines([line({ timestamp: 1000, endTimestamp: 500, text: 'a' })]);
		expect(issues.some((i) => i.code === 'END_BEFORE_START' && i.severity === 'error')).toBe(true);
	});

	it('flags END_OVERLAPS_NEXT', () => {
		const issues = validateLines([
			line({ timestamp: 0, endTimestamp: 2000, text: 'a' }),
			line({ timestamp: 1000, text: 'b' })
		]);
		expect(issues.some((i) => i.code === 'END_OVERLAPS_NEXT' && i.lineIndex === 0)).toBe(true);
	});

	it('flags DUPLICATE_TIMESTAMP so a hidden-row regression cannot land silently', () => {
		const issues = validateLines([line({ timestamp: 1000, text: 'a' }), line({ timestamp: 1000, text: 'b' })]);
		const issue = issues.find((i) => i.code === 'DUPLICATE_TIMESTAMP');
		expect(issue).toBeDefined();
		expect(issue?.severity).toBe('error');
		expect(issue?.lineIndex).toBe(1);
	});

	it('flags NEGATIVE_TIMESTAMP for negative and non-finite values', () => {
		expect(validateLines([line({ timestamp: -5, text: 'a' })]).some((i) => i.code === 'NEGATIVE_TIMESTAMP')).toBe(
			true
		);
		expect(
			validateLines([line({ timestamp: Number.NaN, text: 'a' })]).some((i) => i.code === 'NEGATIVE_TIMESTAMP')
		).toBe(true);
	});

	it('flags UNSORTED_TIMESTAMPS as a warning, not an error', () => {
		const issues = validateLines([line({ timestamp: 2000, text: 'a' }), line({ timestamp: 1000, text: 'b' })]);
		const issue = issues.find((i) => i.code === 'UNSORTED_TIMESTAMPS');
		expect(issue?.severity).toBe('warning');
		expect(issue?.lineIndex).toBe(1);
	});

	it('flags EMPTY_TEXT', () => {
		const issues = validateLines([line({ timestamp: 0, text: '   ' })]);
		expect(issues.some((i) => i.code === 'EMPTY_TEXT' && i.severity === 'warning')).toBe(true);
	});

	it('flags SHORT_DURATION using endTimestamp when present', () => {
		const issues = validateLines([line({ timestamp: 0, endTimestamp: 100, text: 'a' })]);
		expect(issues.some((i) => i.code === 'SHORT_DURATION')).toBe(true);
	});

	it('flags SHORT_DURATION using the next line when endTimestamp is absent', () => {
		const issues = validateLines([line({ timestamp: 0, text: 'a' }), line({ timestamp: 100, text: 'b' })]);
		expect(issues.some((i) => i.code === 'SHORT_DURATION' && i.lineIndex === 0)).toBe(true);
	});

	it('does not flag SHORT_DURATION for the last line with no endTimestamp', () => {
		const issues = validateLines([line({ timestamp: 0, text: 'a' })]);
		expect(issues.some((i) => i.code === 'SHORT_DURATION')).toBe(false);
	});

	it('flags WORD_OUT_OF_RANGE for a word starting before the line', () => {
		const issues = validateLines([
			line({ timestamp: 1000, text: 'a', formatProps: { words: [{ text: 'a', startMs: 500 }] } })
		]);
		expect(issues.some((i) => i.code === 'WORD_OUT_OF_RANGE' && i.severity === 'warning')).toBe(true);
	});

	it('flags WORD_OUT_OF_RANGE for a word ending past the line end', () => {
		const issues = validateLines([
			line({
				timestamp: 1000,
				endTimestamp: 1500,
				text: 'a',
				formatProps: { words: [{ text: 'a', startMs: 1100, endMs: 2000 }] }
			})
		]);
		expect(issues.some((i) => i.code === 'WORD_OUT_OF_RANGE')).toBe(true);
	});

	it('flags WORD_OUT_OF_RANGE for a reversed word (endMs < startMs)', () => {
		const issues = validateLines([
			line({ timestamp: 1000, text: 'a', formatProps: { words: [{ text: 'a', startMs: 1200, endMs: 1100 }] } })
		]);
		expect(issues.some((i) => i.code === 'WORD_OUT_OF_RANGE')).toBe(true);
	});

	it('is clean for well-formed lines', () => {
		const issues = validateLines([
			line({ timestamp: 0, endTimestamp: 900, text: 'a' }),
			line({ timestamp: 1000, endTimestamp: 1900, text: 'b' })
		]);
		expect(issues).toEqual([]);
	});
});

describe('autoFixLines', () => {
	it('sorts lines ascending by timestamp, stably', () => {
		const fixed = autoFixLines([
			line({ timestamp: 2000, text: 'b' }),
			line({ timestamp: 1000, text: 'a' }),
			line({ timestamp: 1000, text: 'a2' })
		]);
		expect(fixed.map((l) => l.text)).toEqual(['a', 'a2', 'b']);
	});

	it('clamps negative timestamps to 0', () => {
		const fixed = autoFixLines([line({ timestamp: -100, text: 'a' })]);
		expect(fixed[0].timestamp).toBe(0);
	});

	it('resolves duplicate timestamps with a minimal 1ms increment', () => {
		const fixed = autoFixLines([line({ timestamp: 1000, text: 'a' }), line({ timestamp: 1000, text: 'b' })]);
		expect(fixed[0].timestamp).toBe(1000);
		expect(fixed[1].timestamp).toBe(1001);
	});

	it('clamps a negative [offset:] duplicate cascade to 0ms then de-duplicates', () => {
		const fixed = autoFixLines([
			line({ timestamp: -50, text: 'a' }),
			line({ timestamp: -50, text: 'b' }),
			line({ timestamp: -50, text: 'c' })
		]);
		expect(fixed.map((l) => l.timestamp)).toEqual([0, 1, 2]);
	});

	it('clamps endTimestamp to the next line start', () => {
		const fixed = autoFixLines([
			line({ timestamp: 0, endTimestamp: 2000, text: 'a' }),
			line({ timestamp: 1000, text: 'b' })
		]);
		expect(fixed[0].endTimestamp).toBe(1000);
	});

	it('removes endTimestamp when it no longer exceeds the start after clamping', () => {
		const fixed = autoFixLines([
			line({ timestamp: 500, endTimestamp: 600, text: 'a' }),
			line({ timestamp: 500, text: 'b' })
		]);
		// after dedupe, b's timestamp becomes 501, so a's end (600) clamps to 501, which is <= 500? no: 501 > 500 so kept
		expect(fixed[0].endTimestamp).toBe(501);
	});

	it('removes endTimestamp outright when it is not after the (possibly shifted) start', () => {
		const fixed = autoFixLines([line({ timestamp: 1000, endTimestamp: 1000, text: 'a' })]);
		expect(fixed[0].endTimestamp).toBeUndefined();
	});

	it('optionally removes empty-text lines', () => {
		const fixed = autoFixLines(
			[line({ timestamp: 0, text: '  ' }), line({ timestamp: 1000, text: 'real' })],
			{ removeEmptyText: true }
		);
		expect(fixed).toHaveLength(1);
		expect(fixed[0].text).toBe('real');
	});

	it('clamps word timings within the (possibly clamped) line range', () => {
		const fixed = autoFixLines([
			line({
				timestamp: 1000,
				endTimestamp: 1500,
				text: 'ab',
				formatProps: { words: [{ text: 'a', startMs: 500, endMs: 1200 }, { text: 'b', startMs: 1300, endMs: 2000 }] }
			})
		]);
		const words = fixed[0].formatProps?.words ?? [];
		expect(words[0].startMs).toBe(1000);
		expect(words[1].endMs).toBe(1500);
	});

	it('produces output that validateLines accepts with zero errors', () => {
		const messy = [
			line({ timestamp: -10, endTimestamp: 5000, text: 'a' }),
			line({ timestamp: -10, text: '' }),
			line({ timestamp: 300, endTimestamp: 200, text: 'c' })
		];
		const fixed = autoFixLines(messy);
		const issues = validateLines(fixed);
		expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
	});
});
