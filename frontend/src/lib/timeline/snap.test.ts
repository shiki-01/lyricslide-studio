import { describe, expect, it } from 'vitest';
import type { VadSegment } from '$lib/types/api';
import type { BpmGridSettings, StudioLyricsLine } from '$lib/types/lyrics';
import { findSnapPoint } from './snap';

const sampleLines: StudioLyricsLine[] = [
	{ id: 'line-1', timestamp: 1_000, endTimestamp: 3_000, text: 'First line' },
	{ id: 'line-2', timestamp: 5_000, endTimestamp: 7_500, text: 'Second line' },
	{ id: 'line-3', timestamp: 9_000, text: 'No end timestamp' }
];

const sampleVad: VadSegment[] = [
	{ startMs: 1_200, endMs: 2_800 },
	{ startMs: 4_800, endMs: 7_600 }
];

const enabledBpmGrid: BpmGridSettings = {
	enabled: true,
	snapEnabled: true,
	bpm: 120, // 500ms beat, 250ms 1/8 note
	offsetMs: 0,
	beatsPerBar: 4,
	subdivision: 2
};

describe('findSnapPoint', () => {
	it('snaps to playhead within threshold', () => {
		const res = findSnapPoint(2_040, {
			thresholdPx: 8,
			msPerPx: 10, // threshold = 80ms
			playheadMs: 2_000,
			snapEnabled: true
		});
		expect(res).toEqual({
			ms: 2_000,
			snapped: true,
			target: { ms: 2_000, source: 'playhead' }
		});
	});

	it('snaps to clip-start and clip-end while honoring excludeLineIds', () => {
		// Near line-1 endTimestamp (3000)
		const toEnd = findSnapPoint(3_050, {
			thresholdPx: 8,
			msPerPx: 10,
			lines: sampleLines,
			snapEnabled: true
		});
		expect(toEnd).toEqual({
			ms: 3_000,
			snapped: true,
			target: { ms: 3_000, source: 'clip-end' }
		});

		// Excluding line-1 prevents snapping to its own edges
		const excluded = findSnapPoint(3_050, {
			thresholdPx: 8,
			msPerPx: 10,
			lines: sampleLines,
			excludeLineIds: new Set(['line-1']),
			snapEnabled: true
		});
		expect(excluded).toEqual({ ms: 3_050, snapped: false });

		// Near line-2 start (5000)
		const toStart = findSnapPoint(4_960, {
			thresholdPx: 8,
			msPerPx: 10,
			lines: sampleLines,
			excludeLineIds: new Set(['line-1']),
			snapEnabled: true
		});
		expect(toStart).toEqual({
			ms: 5_000,
			snapped: true,
			target: { ms: 5_000, source: 'clip-start' }
		});
	});

	it('snaps to VAD segment start and end boundaries', () => {
		const vadStart = findSnapPoint(1_230, {
			thresholdPx: 6,
			msPerPx: 10, // 60ms
			vadSegments: sampleVad,
			snapEnabled: true
		});
		expect(vadStart).toEqual({
			ms: 1_200,
			snapped: true,
			target: { ms: 1_200, source: 'vad-start' }
		});

		const vadEnd = findSnapPoint(2_770, {
			thresholdPx: 6,
			msPerPx: 10,
			vadSegments: sampleVad,
			snapEnabled: true
		});
		expect(vadEnd).toEqual({
			ms: 2_800,
			snapped: true,
			target: { ms: 2_800, source: 'vad-end' }
		});
	});

	it('snaps to BPM grid with offset when both enabled and snapEnabled are true', () => {
		const gridWithOffset: BpmGridSettings = {
			...enabledBpmGrid,
			offsetMs: 100 // grid points at 100, 350, 600, 850, 1100, ...
		};

		const snapped = findSnapPoint(870, {
			thresholdPx: 5,
			msPerPx: 10, // 50ms
			bpmGrid: gridWithOffset,
			snapEnabled: true
		});
		expect(snapped).toEqual({
			ms: 850,
			snapped: true,
			target: { ms: 850, source: 'bpm-grid' }
		});

		// Does not snap when bpmGrid.snapEnabled is false
		const gridSnapOff = findSnapPoint(870, {
			thresholdPx: 5,
			msPerPx: 10,
			bpmGrid: { ...gridWithOffset, snapEnabled: false },
			snapEnabled: true
		});
		expect(gridSnapOff).toEqual({ ms: 870, snapped: false });

		// Does not snap when bpmGrid.enabled is false
		const gridOff = findSnapPoint(870, {
			thresholdPx: 5,
			msPerPx: 10,
			bpmGrid: { ...gridWithOffset, enabled: false },
			snapEnabled: true
		});
		expect(gridOff).toEqual({ ms: 870, snapped: false });
	});

	it('bypasses snapping when altPressed is true or snapEnabled is false', () => {
		const altBypass = findSnapPoint(2_005, {
			thresholdPx: 10,
			msPerPx: 10,
			playheadMs: 2_000,
			lines: sampleLines,
			vadSegments: sampleVad,
			bpmGrid: enabledBpmGrid,
			snapEnabled: true,
			altPressed: true
		});
		expect(altBypass).toEqual({ ms: 2_005, snapped: false });

		const disabled = findSnapPoint(2_005, {
			thresholdPx: 10,
			msPerPx: 10,
			playheadMs: 2_000,
			snapEnabled: false
		});
		expect(disabled).toEqual({ ms: 2_005, snapped: false });
	});

	it('does not snap when all targets lie outside thresholdPx * msPerPx', () => {
		const res = findSnapPoint(3_500, {
			thresholdPx: 8,
			msPerPx: 10, // 80ms
			playheadMs: 3_300, // 200ms away
			lines: sampleLines, // closest is 3000 (500ms away)
			vadSegments: sampleVad, // closest is 2800 (700ms away)
			snapEnabled: true
		});
		expect(res).toEqual({ ms: 3_500, snapped: false });
	});

	it('picks the nearest target across sources and breaks ties by priority', () => {
		// Playhead at 1050 (10ms away) vs clip-start at 1000 (40ms away): nearest wins
		const nearest = findSnapPoint(1_040, {
			thresholdPx: 10,
			msPerPx: 10, // 100ms
			playheadMs: 1_050,
			lines: sampleLines,
			vadSegments: sampleVad,
			bpmGrid: enabledBpmGrid,
			snapEnabled: true
		});
		expect(nearest.target).toEqual({ ms: 1_050, source: 'playhead' });

		// Clip-start at 1000 (5ms away) vs playhead at 1050 (45ms away): clip-start is closer
		const clipCloser = findSnapPoint(1_005, {
			thresholdPx: 10,
			msPerPx: 10,
			playheadMs: 1_050,
			lines: sampleLines,
			bpmGrid: enabledBpmGrid,
			snapEnabled: true
		});
		expect(clipCloser.target).toEqual({ ms: 1_000, source: 'clip-start' });

		// Tie at exact same timestamp 1000ms: playhead > clip-start > bpm-grid
		const tiePlayhead = findSnapPoint(1_010, {
			thresholdPx: 10,
			msPerPx: 10,
			playheadMs: 1_000,
			lines: sampleLines,
			bpmGrid: enabledBpmGrid,
			snapEnabled: true
		});
		expect(tiePlayhead.target).toEqual({ ms: 1_000, source: 'playhead' });

		// Tie at exact same timestamp 1000ms without playhead: clip-start > bpm-grid
		const tieClip = findSnapPoint(1_010, {
			thresholdPx: 10,
			msPerPx: 10,
			lines: sampleLines,
			bpmGrid: enabledBpmGrid,
			snapEnabled: true
		});
		expect(tieClip.target).toEqual({ ms: 1_000, source: 'clip-start' });
	});
});
