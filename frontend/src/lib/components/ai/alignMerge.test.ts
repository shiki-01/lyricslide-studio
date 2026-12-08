import { describe, expect, it } from 'vitest';
import type { AlignedLine } from '$lib/types/api';
import type { StudioLyricsLine } from '$lib/types/lyrics';
import {
	applyAlignMerge,
	applyMergeModeSelection,
	applyQuickSelection,
	buildAlignDiffRows,
	DEFAULT_LOW_CONFIDENCE_THRESHOLD
} from './alignMerge';

function makeExisting(overrides: Partial<StudioLyricsLine> & { id: string }): StudioLyricsLine {
	return {
		timestamp: 0,
		text: 'sample',
		...overrides
	};
}

function makeAligned(overrides: Partial<AlignedLine> & { index: number }): AlignedLine {
	return {
		id: null,
		timestamp: 1000,
		endTimestamp: 3000,
		text: 'sample',
		confidence: 0.9,
		words: [],
		...overrides
	};
}

describe('buildAlignDiffRows', () => {
	it('matches lines by id first, then by index, computing start/end deltas and low confidence', () => {
		const existing: StudioLyricsLine[] = [
			makeExisting({ id: 'line-a', timestamp: 1000, endTimestamp: 2800, text: 'First' }),
			makeExisting({ id: 'line-b', timestamp: 5000, text: 'Second' })
		];
		const aligned: AlignedLine[] = [
			makeAligned({
				index: 0,
				id: 'line-b',
				timestamp: 5120,
				endTimestamp: 7000,
				text: 'Second',
				confidence: 0.42
			}),
			makeAligned({
				index: 0,
				id: null,
				timestamp: 955,
				endTimestamp: 2900,
				text: 'First',
				confidence: 0.88
			}),
			makeAligned({
				index: 2,
				id: null,
				timestamp: 9000,
				endTimestamp: null,
				text: 'Brand new line',
				confidence: 0.75
			})
		];

		const rows = buildAlignDiffRows(existing, aligned, 0.5);
		expect(rows).toHaveLength(3);

		// Matched by explicit id 'line-b'
		expect(rows[0].existing?.id).toBe('line-b');
		expect(rows[0].deltaStartMs).toBe(120);
		expect(rows[0].deltaEndMs).toBeNull(); // existing had no endTimestamp
		expect(rows[0].isLowConfidence).toBe(true);

		// Matched by index 0 ('line-a') because 'line-a' was unclaimed
		expect(rows[1].existing?.id).toBe('line-a');
		expect(rows[1].deltaStartMs).toBe(-45);
		expect(rows[1].deltaEndMs).toBe(100);
		expect(rows[1].isLowConfidence).toBe(false);

		// Unmatched new line
		expect(rows[2].existing).toBeUndefined();
		expect(rows[2].deltaStartMs).toBeNull();
		expect(rows[2].deltaEndMs).toBeNull();
	});

	it('skips index-fallback matching when allowIndexFallback is false, leaving id-less rows unmatched', () => {
		const existing: StudioLyricsLine[] = [
			makeExisting({ id: 'line-a', timestamp: 1000, endTimestamp: 2800, text: 'First' }),
			makeExisting({ id: 'line-b', timestamp: 5000, text: 'Second' })
		];
		const aligned: AlignedLine[] = [
			makeAligned({ index: 0, id: 'line-b', timestamp: 5120, endTimestamp: 7000, text: 'Second' }),
			// Would match 'line-a' by index 0 if fallback were allowed; here it must stay unmatched.
			makeAligned({ index: 0, id: null, timestamp: 955, endTimestamp: 2900, text: 'First' })
		];

		const rows = buildAlignDiffRows(existing, aligned, DEFAULT_LOW_CONFIDENCE_THRESHOLD, {
			allowIndexFallback: false
		});
		expect(rows).toHaveLength(2);

		// Still matched by explicit id.
		expect(rows[0].existing?.id).toBe('line-b');

		// Index-fallback disabled: treated as a new/unmatched row instead of claiming 'line-a'.
		expect(rows[1].existing).toBeUndefined();
		expect(rows[1].deltaStartMs).toBeNull();
	});
});

describe('applyAlignMerge', () => {
	it('partially adopts checked existing rows while keeping unchecked rows untouched', () => {
		const existing: StudioLyricsLine[] = [
			makeExisting({ id: 'l1', timestamp: 1000, endTimestamp: 2500, text: 'Line 1' }),
			makeExisting({ id: 'l2', timestamp: 4000, endTimestamp: 6000, text: 'Line 2 (manual)' }),
			makeExisting({ id: 'l3', timestamp: 8000, text: 'Line 3 (untouched)' })
		];
		const aligned: AlignedLine[] = [
			makeAligned({ index: 0, id: 'l1', timestamp: 1150, endTimestamp: 2600, text: 'Line 1', confidence: 0.92 }),
			makeAligned({ index: 1, id: 'l2', timestamp: 4500, endTimestamp: 6200, text: 'Line 2', confidence: 0.35 })
		];

		const rows = buildAlignDiffRows(existing, aligned);
		rows[1].checked = false; // reject AI proposal for manually tuned Line 2

		const merged = applyAlignMerge(existing, rows, { includeWords: true });
		expect(merged).toHaveLength(3);
		expect(merged[0]).toMatchObject({
			id: 'l1',
			timestamp: 1150,
			endTimestamp: 2600,
			confidence: 0.92
		});
		// Line 2 kept exact manual timestamps
		expect(merged[1]).toMatchObject({
			id: 'l2',
			timestamp: 4000,
			endTimestamp: 6000,
			text: 'Line 2 (manual)'
		});
		// Line 3 not in diffRows was also preserved
		expect(merged[2]).toMatchObject({
			id: 'l3',
			timestamp: 8000,
			text: 'Line 3 (untouched)'
		});
	});

	it('adopts only unassigned/0ms rows when unassigned-only mode is selected', () => {
		const existing: StudioLyricsLine[] = [
			makeExisting({ id: 'timed-1', timestamp: 3500, endTimestamp: 5000, text: 'Already timed' }),
			makeExisting({ id: 'unassigned-1', timestamp: 0, text: 'Needs timing' })
		];
		const aligned: AlignedLine[] = [
			makeAligned({ index: 0, id: 'timed-1', timestamp: 3900, endTimestamp: 5200, text: 'Already timed' }),
			makeAligned({ index: 1, id: 'unassigned-1', timestamp: 6200, endTimestamp: 8000, text: 'Needs timing' }),
			makeAligned({ index: 2, id: null, timestamp: 9500, endTimestamp: null, text: 'New AI line' })
		];

		const rows = applyMergeModeSelection(buildAlignDiffRows(existing, aligned), 'unassigned-only');
		expect(rows.map((r) => r.checked)).toEqual([false, true, true]);

		const merged = applyAlignMerge(existing, rows, { includeWords: false });
		expect(merged).toHaveLength(3);
		expect(merged[0]).toMatchObject({ id: 'timed-1', timestamp: 3500, endTimestamp: 5000 });
		expect(merged[1]).toMatchObject({ id: 'unassigned-1', timestamp: 6200, endTimestamp: 8000 });
		expect(merged[2]).toMatchObject({ timestamp: 9500, text: 'New AI line' });
	});

	it('recognizes contiguous 0, 1, 2ms plain-text placeholder lines in unassigned-only preset', () => {
		const existing: StudioLyricsLine[] = [
			makeExisting({ id: 'p0', timestamp: 0, text: 'Plain 1' }),
			makeExisting({ id: 'p1', timestamp: 1, text: 'Plain 2' }),
			makeExisting({ id: 'p2', timestamp: 2, text: 'Plain 3' }),
			makeExisting({ id: 'real', timestamp: 12000, endTimestamp: 14000, text: 'Timed chorus' })
		];
		const aligned: AlignedLine[] = [
			makeAligned({ index: 0, id: 'p0', timestamp: 1000, text: 'Plain 1' }),
			makeAligned({ index: 1, id: 'p1', timestamp: 3000, text: 'Plain 2' }),
			makeAligned({ index: 2, id: 'p2', timestamp: 5000, text: 'Plain 3' }),
			makeAligned({ index: 3, id: 'real', timestamp: 12500, text: 'Timed chorus' })
		];

		const rows = applyQuickSelection(buildAlignDiffRows(existing, aligned), 'unassigned-only');
		expect(rows.map((r) => r.checked)).toEqual([true, true, true, false]);
	});

	it('preserves existing formatProps (align, verticalAlign, speaker, isBackground, style) on merge', () => {
		const existing: StudioLyricsLine[] = [
			makeExisting({
				id: 'styled-1',
				timestamp: 1000,
				text: 'Duet line',
				formatProps: {
					align: 'right',
					verticalAlign: 'top',
					speaker: 'Singer B',
					isBackground: true,
					style: { color: '#ff99cc', fontSize: 28 }
				}
			})
		];
		const aligned: AlignedLine[] = [
			makeAligned({
				index: 0,
				id: 'styled-1',
				timestamp: 1250,
				endTimestamp: 3100,
				text: 'Duet line',
				confidence: 0.95,
				words: [
					{ text: 'Duet', startMs: 1250, endMs: 1900, confidence: 0.96 },
					{ text: 'line', startMs: 1950, endMs: 3100, confidence: 0.94 }
				]
			})
		];

		const rows = buildAlignDiffRows(existing, aligned);
		const merged = applyAlignMerge(existing, rows, { includeWords: true });

		expect(merged).toHaveLength(1);
		expect(merged[0].formatProps).toEqual({
			align: 'right',
			verticalAlign: 'top',
			speaker: 'Singer B',
			isBackground: true,
			style: { color: '#ff99cc', fontSize: 28 },
			words: [
				{ text: 'Duet', startMs: 1250, endMs: 1900, confidence: 0.96 },
				{ text: 'line', startMs: 1950, endMs: 3100, confidence: 0.94 }
			]
		});
	});

	it('toggles word-level timestamp inclusion ON/OFF cleanly', () => {
		const existing: StudioLyricsLine[] = [
			makeExisting({
				id: 'w1',
				timestamp: 0,
				text: 'Hello world',
				formatProps: { speaker: 'Lead' }
			})
		];
		const aligned: AlignedLine[] = [
			makeAligned({
				index: 0,
				id: 'w1',
				timestamp: 2000,
				endTimestamp: 3500,
				text: 'Hello world',
				words: [
					{ text: 'Hello', startMs: 2000, endMs: 2600, confidence: 0.9 },
					{ text: 'world', startMs: 2650, endMs: 3500, confidence: 0.85 }
				]
			})
		];

		const rows = buildAlignDiffRows(existing, aligned);

		const withWords = applyAlignMerge(existing, rows, { includeWords: true });
		expect(withWords[0].formatProps?.words).toHaveLength(2);
		expect(withWords[0].formatProps?.speaker).toBe('Lead');

		const withoutWords = applyAlignMerge(existing, rows, { includeWords: false });
		expect(withoutWords[0].formatProps?.words).toBeUndefined();
		expect(withoutWords[0].formatProps?.speaker).toBe('Lead');
	});

	it('skips unchecked new lines and enforces ascending sort + 1ms unique timestamp guard', () => {
		const existing: StudioLyricsLine[] = [
			makeExisting({ id: 'e1', timestamp: 5000, text: 'Existing at 5s' })
		];
		const aligned: AlignedLine[] = [
			makeAligned({ index: 0, id: 'e1', timestamp: 5000, endTimestamp: 6000, text: 'Existing at 5s' }),
			makeAligned({ index: 1, id: null, timestamp: 5000, endTimestamp: 6500, text: 'Duplicate 5s' }),
			makeAligned({ index: 2, id: null, timestamp: 2000, endTimestamp: 3000, text: 'Earlier 2s' }),
			makeAligned({ index: 3, id: null, timestamp: 9000, endTimestamp: 10000, text: 'Unchecked new' })
		];

		const rows = buildAlignDiffRows(existing, aligned);
		rows[3].checked = false;

		const merged = applyAlignMerge(existing, rows, { includeWords: false });
		expect(merged).toHaveLength(3);
		// Sorted chronologically
		expect(merged[0].text).toBe('Earlier 2s');
		expect(merged[0].timestamp).toBe(2000);
		// Duplicate 5000ms timestamps are separated by at least 1ms
		expect(merged[1].timestamp).toBe(5000);
		expect(merged[2].timestamp).toBe(5001);
		expect(new Set(merged.map((l) => l.timestamp)).size).toBe(3);
	});
});
