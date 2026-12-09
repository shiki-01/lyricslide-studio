import { describe, expect, it } from 'vitest';
import type { StudioLyricsLine } from '$lib/types/lyrics';
import {
	clampMoveOrResize,
	copySelectedLines,
	mergeLines,
	pasteLinesAtPlayhead,
	pasteTimingOnlyAtPlayhead,
	scaleLines,
	shiftLines,
	splitLineAt
} from './lineOperations';

function makeLines(): StudioLyricsLine[] {
	return [
		{
			id: 'l1',
			timestamp: 1000,
			endTimestamp: 3000,
			text: 'Hello world',
			confidence: 0.9,
			formatProps: {
				speaker: 'A',
				words: [
					{ text: 'Hello', startMs: 1000, endMs: 1800, confidence: 0.95 },
					{ text: 'world', startMs: 2000, endMs: 3000, confidence: 0.85 }
				]
			}
		},
		{
			id: 'l2',
			timestamp: 4000,
			endTimestamp: 6000,
			text: 'Second line',
			confidence: 0.8,
			formatProps: {
				words: [
					{ text: 'Second', startMs: 4000, endMs: 4900 },
					{ text: 'line', startMs: 5000, endMs: 6000 }
				]
			}
		},
		{
			id: 'l3',
			timestamp: 10000,
			endTimestamp: 12000,
			text: 'Verse two first'
		},
		{
			id: 'l4',
			timestamp: 13000,
			endTimestamp: 15000,
			text: 'Verse two second'
		}
	];
}

describe('shiftLines', () => {
	it('shifts selected lines and their word timings without mutating input', () => {
		const original = makeLines();
		const shifted = shiftLines(original, new Set(['l1', 'l2']), 500);

		expect(original[0].timestamp).toBe(1000);
		expect(shifted[0].timestamp).toBe(1500);
		expect(shifted[0].endTimestamp).toBe(3500);
		expect(shifted[0].formatProps?.words).toEqual([
			{ text: 'Hello', startMs: 1500, endMs: 2300, confidence: 0.95 },
			{ text: 'world', startMs: 2500, endMs: 3500, confidence: 0.85 }
		]);
		expect(shifted[1].timestamp).toBe(4500);
		expect(shifted[2].timestamp).toBe(10000);
	});

	it('clamps negative timestamps to 0 while keeping internal duration and word offsets', () => {
		const shifted = shiftLines(makeLines(), ['l1'], -2500);
		expect(shifted[0].timestamp).toBe(0);
		// Effective delta was -1000ms (1000 -> 0), so duration stays 2000ms.
		expect(shifted[0].endTimestamp).toBe(2000);
		expect(shifted[0].formatProps?.words?.[0].startMs).toBe(0);
		expect(shifted[0].formatProps?.words?.[1].startMs).toBe(1000);
	});
});

describe('scaleLines', () => {
	it('scales selected lines and word timings by factor around first selected line', () => {
		const scaled = scaleLines(makeLines(), ['l1', 'l2'], 0.5);
		// Anchor = 1000ms: l1 stays at 1000..2000, l2 moves from 4000..6000 -> 2500..3500
		expect(scaled[0].timestamp).toBe(1000);
		expect(scaled[0].endTimestamp).toBe(2000);
		expect(scaled[0].formatProps?.words).toEqual([
			{ text: 'Hello', startMs: 1000, endMs: 1400, confidence: 0.95 },
			{ text: 'world', startMs: 1500, endMs: 2000, confidence: 0.85 }
		]);
		expect(scaled[1].timestamp).toBe(2500);
		expect(scaled[1].endTimestamp).toBe(3500);
		expect(scaled[2].timestamp).toBe(10000);
	});

	it('scales selected lines to fit a target range', () => {
		// Source span for l1+l2 is [1000, 6000] (5000ms). Target is [20000, 30000] (2x).
		const scaled = scaleLines(makeLines(), ['l1', 'l2'], {
			targetStartMs: 20000,
			targetEndMs: 30000
		});
		const l1 = scaled.find((l) => l.id === 'l1')!;
		const l2 = scaled.find((l) => l.id === 'l2')!;
		expect(l1.timestamp).toBe(20000);
		expect(l1.endTimestamp).toBe(24000);
		expect(l1.formatProps?.words?.[1].startMs).toBe(22000);
		expect(l2.timestamp).toBe(26000);
		expect(l2.endTimestamp).toBe(30000);
	});
});

describe('copySelectedLines & pasteLinesAtPlayhead', () => {
	it('copies relative offsets and pastes new lines with fresh IDs and shifted word timings', () => {
		const lines = makeLines();
		const clip = copySelectedLines(lines, ['l1', 'l2']);
		expect(clip).not.toBeNull();
		expect(clip!.baseTimestampMs).toBe(1000);
		expect(clip!.entries.map((e) => e.offsetMs)).toEqual([0, 3000]);

		const { lines: next, insertedIds } = pasteLinesAtPlayhead(lines, clip, 20000);
		expect(insertedIds.length).toBe(2);
		expect(insertedIds[0]).not.toBe('l1');
		expect(insertedIds[1]).not.toBe('l2');
		expect(next.length).toBe(6);

		const pasted1 = next.find((l) => l.id === insertedIds[0])!;
		const pasted2 = next.find((l) => l.id === insertedIds[1])!;
		expect(pasted1.timestamp).toBe(20000);
		expect(pasted1.endTimestamp).toBe(22000);
		expect(pasted1.text).toBe('Hello world');
		expect(pasted1.formatProps?.words).toEqual([
			{ text: 'Hello', startMs: 20000, endMs: 20800, confidence: 0.95 },
			{ text: 'world', startMs: 21000, endMs: 22000, confidence: 0.85 }
		]);
		expect(pasted2.timestamp).toBe(23000);
		expect(pasted2.endTimestamp).toBe(25000);
	});

	it('automatically avoids duplicate timestamps when pasting on top of existing lines', () => {
		const lines = makeLines();
		const clip = copySelectedLines(lines, ['l1', 'l2']);
		const { lines: next, insertedIds } = pasteLinesAtPlayhead(lines, clip, 1000);

		const timestamps = next.map((l) => l.timestamp);
		expect(new Set(timestamps).size).toBe(timestamps.length);
		const pasted1 = next.find((l) => l.id === insertedIds[0])!;
		expect(pasted1.timestamp).toBe(1001);
	});
});

describe('pasteTimingOnlyAtPlayhead', () => {
	it('transfers Verse 1 relative timing onto Verse 2 text starting at index', () => {
		const lines = makeLines();
		const clip = copySelectedLines(lines, ['l1', 'l2']);

		// Verse 2 starts at index 2 (l3, l4), anchored at playhead 30000ms.
		const { lines: next, updatedIds } = pasteTimingOnlyAtPlayhead(lines, clip, 2, 30000);
		expect(updatedIds).toEqual(['l3', 'l4']);

		const v2a = next.find((l) => l.id === 'l3')!;
		const v2b = next.find((l) => l.id === 'l4')!;
		// Text is preserved!
		expect(v2a.text).toBe('Verse two first');
		expect(v2b.text).toBe('Verse two second');
		// Timing matches Verse 1 relative offsets (0ms, +3000ms) and durations (2000ms, 2000ms).
		expect(v2a.timestamp).toBe(30000);
		expect(v2a.endTimestamp).toBe(32000);
		expect(v2b.timestamp).toBe(33000);
		expect(v2b.endTimestamp).toBe(35000);
	});

	it('supports targeting explicit line IDs and clears stale word timings', () => {
		const lines = makeLines();
		lines[2].formatProps = {
			speaker: 'B',
			words: [{ text: 'old', startMs: 10000, endMs: 11000 }]
		};
		const clip = copySelectedLines(lines, ['l1', 'l2']);

		const { lines: next, updatedIds } = pasteTimingOnlyAtPlayhead(
			lines,
			clip,
			new Set(['l3', 'l4']),
			40000
		);
		expect(updatedIds).toEqual(['l3', 'l4']);
		const v2a = next.find((l) => l.id === 'l3')!;
		expect(v2a.timestamp).toBe(40000);
		expect(v2a.formatProps?.speaker).toBe('B');
		expect(v2a.formatProps?.words).toBeUndefined();
	});
});

describe('splitLineAt', () => {
	it('splits text at explicit textSplitIndex and updates timing cleanly', () => {
		const { lines, secondLineId } = splitLineAt(makeLines(), 'l1', 1900, 5);
		expect(secondLineId).not.toBeNull();
		expect(lines.length).toBe(5);

		const first = lines.find((l) => l.id === 'l1')!;
		const second = lines.find((l) => l.id === secondLineId)!;
		expect(first.text).toBe('Hello');
		expect(first.timestamp).toBe(1000);
		expect(first.endTimestamp).toBe(1900);
		expect(second.text).toBe('world');
		expect(second.timestamp).toBe(1900);
		expect(second.endTimestamp).toBe(3000);
	});

	it('splits using word timings when textSplitIndex is omitted', () => {
		const { lines, secondLineId } = splitLineAt(makeLines(), 'l1', 1900);
		expect(secondLineId).not.toBeNull();
		const first = lines.find((l) => l.id === 'l1')!;
		const second = lines.find((l) => l.id === secondLineId)!;
		expect(first.text).toBe('Hello');
		expect(second.text).toBe('world');
		expect(first.formatProps?.words?.map((w) => w.text)).toEqual(['Hello']);
		expect(second.formatProps?.words?.map((w) => w.text)).toEqual(['world']);
	});

	it('is a safe no-op when splitMs is outside line bounds', () => {
		const original = makeLines();
		const res = splitLineAt(original, 'l1', 3500);
		expect(res.secondLineId).toBeNull();
		expect(res.lines.length).toBe(original.length);
	});
});

describe('mergeLines', () => {
	it('merges selected lines with newline by default and concatenates words', () => {
		const { lines, mergedLineId } = mergeLines(makeLines(), ['l1', 'l2']);
		expect(mergedLineId).toBe('l1');
		expect(lines.length).toBe(3);

		const merged = lines[0];
		expect(merged.timestamp).toBe(1000);
		expect(merged.endTimestamp).toBe(6000);
		expect(merged.text).toBe('Hello world\nSecond line');
		expect(merged.confidence).toBeCloseTo(0.85, 5);
		expect(merged.formatProps?.words?.map((w) => w.text)).toEqual([
			'Hello',
			'world',
			'Second',
			'line'
		]);
	});

	it('supports custom space separator', () => {
		const { lines } = mergeLines(makeLines(), ['l3', 'l4'], ' ');
		expect(lines.find((l) => l.id === 'l3')!.text).toBe('Verse two first Verse two second');
	});
});

describe('clampMoveOrResize', () => {
	it('prevents moving a line into adjacent lines and shifts words', () => {
		const lines = makeLines();
		// Try moving l2 (4000..6000) left to 2000..4000 -> clamped against l1.endTimestamp = 3000.
		const movedLeft = clampMoveOrResize(lines, 'l2', 2000, 4000);
		const l2Left = movedLeft.find((l) => l.id === 'l2')!;
		expect(l2Left.timestamp).toBe(3000);
		expect(l2Left.endTimestamp).toBe(5000);
		expect(l2Left.formatProps?.words?.[0].startMs).toBe(3000);
		expect(l2Left.formatProps?.words?.[1].startMs).toBe(4000);

		// Try moving l2 right past l3.timestamp (10000) -> clamped so endTimestamp <= 10000.
		const movedRight = clampMoveOrResize(lines, 'l2', 9500, 11500);
		const l2Right = movedRight.find((l) => l.id === 'l2')!;
		expect(l2Right.timestamp).toBe(8000);
		expect(l2Right.endTimestamp).toBe(10000);
	});

	it('clamps right-edge and left-edge resize with minimum duration and rescales words', () => {
		const lines = makeLines();
		// Resize l1 right edge to 5000 -> clamped to l2.timestamp = 4000 (duration 1000 -> 3000, 1.5x).
		const resizedRight = clampMoveOrResize(lines, 'l1', 1000, 5000);
		const l1r = resizedRight[0];
		expect(l1r.timestamp).toBe(1000);
		expect(l1r.endTimestamp).toBe(4000);
		// Word 'world' was halfway through [1000, 3000] (2000ms) -> halfway through [1000, 4000] (2500ms).
		expect(l1r.formatProps?.words?.[1].startMs).toBe(2500);

		// Resize l1 left edge past end -> enforces minDurationMs (50ms).
		const resizedLeft = clampMoveOrResize(lines, 'l1', 2990, 3000, { minDurationMs: 100 });
		expect(resizedLeft[0].timestamp).toBe(2900);
		expect(resizedLeft[0].endTimestamp).toBe(3000);
	});

	it('clamps timestamp to >= 0 and <= durationMs', () => {
		const lines = makeLines();
		const res = clampMoveOrResize(lines, 'l1', -500, 1500);
		expect(res[0].timestamp).toBe(0);
		expect(res[0].endTimestamp).toBe(2000);

		const resEnd = clampMoveOrResize(lines, 'l4', 13000, 20000, { durationMs: 16000 });
		expect(resEnd[3].endTimestamp).toBe(16000);
	});

	it('keeps word startMs strictly increasing when shrinking a line tightly', () => {
		const lines: StudioLyricsLine[] = [
			{
				id: 'tight',
				timestamp: 1000,
				endTimestamp: 5000,
				text: 'abc',
				formatProps: {
					words: [
						{ text: 'a', startMs: 1000, endMs: 1010 },
						{ text: 'b', startMs: 1010, endMs: 1020 },
						{ text: 'c', startMs: 1020, endMs: 5000 }
					]
				}
			}
		];
		const shrunk = clampMoveOrResize(lines, 'tight', 1000, 1050);
		const words = shrunk[0].formatProps?.words ?? [];
		expect(words[0].startMs).toBeLessThan(words[1].startMs);
		expect(words[1].startMs).toBeLessThan(words[2].startMs);
	});
});
