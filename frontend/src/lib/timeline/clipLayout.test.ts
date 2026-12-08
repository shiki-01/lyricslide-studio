import { describe, expect, it } from 'vitest';
import type { StudioLyricsLine } from '$lib/types/lyrics';
import { durationToWidthPx, msToPx, type TimeScaleParams } from './timeScale';
import {
	COMPACT_CLIP_THRESHOLD_PX,
	DEFAULT_OPEN_END_EXTENSION_MS,
	MIN_CLIP_HIT_WIDTH_PX,
	computeClipGeometry,
	findClipsInMarquee,
	getClipVisualWidthPx,
	isClipVisible
} from './clipLayout';

const baseScale: TimeScaleParams = {
	scrollLeftMs: 1_000,
	msPerPx: 10, // 100 px per second
	viewportWidthPx: 800
};

describe('computeClipGeometry', () => {
	it('aligns leftPx and actualWidthPx identically with timeScale helpers', () => {
		const line: StudioLyricsLine = {
			id: 'l1',
			timestamp: 2_500,
			endTimestamp: 4_750,
			text: 'Hello world'
		};

		const geom = computeClipGeometry(line, null, 60_000, baseScale);

		expect(geom.leftPx).toBe(msToPx(2_500, baseScale));
		expect(geom.actualWidthPx).toBe(durationToWidthPx(2_250, baseScale.msPerPx));
		expect(geom.hitWidthPx).toBe(225);
		expect(geom.isOpenEnd).toBe(false);
		expect(geom.extensionWidthPx).toBe(0);
		expect(geom.compactMode).toBe(false);
		expect(geom.effectiveEndMs).toBe(4_750);
	});

	it('enforces minimum 16px hit width and enables compactMode below 28px for micro-clips', () => {
		const microLine: StudioLyricsLine = {
			id: 'micro',
			timestamp: 3_000,
			endTimestamp: 3_050, // 50ms -> 5px at 10 ms/px
			text: 'Ah'
		};

		const geom = computeClipGeometry(microLine, null, 60_000, baseScale);

		expect(geom.actualWidthPx).toBe(5);
		expect(geom.hitWidthPx).toBe(MIN_CLIP_HIT_WIDTH_PX);
		expect(geom.compactMode).toBe(true);

		// Exactly 28px should NOT be compactMode
		const thresholdLine: StudioLyricsLine = {
			id: 'threshold',
			timestamp: 3_000,
			endTimestamp: 3_280, // 280ms -> 28px
			text: 'Exact'
		};
		const thresholdGeom = computeClipGeometry(thresholdLine, null, 60_000, baseScale);
		expect(thresholdGeom.actualWidthPx).toBe(COMPACT_CLIP_THRESHOLD_PX);
		expect(thresholdGeom.hitWidthPx).toBe(COMPACT_CLIP_THRESHOLD_PX);
		expect(thresholdGeom.compactMode).toBe(false);
	});

	it('computes open-end extension up to next line timestamp', () => {
		const line: StudioLyricsLine = {
			id: 'open-1',
			timestamp: 2_000,
			text: 'Open line'
		};
		const nextLine: StudioLyricsLine = {
			id: 'open-2',
			timestamp: 5_500,
			text: 'Next line'
		};

		const geom = computeClipGeometry(line, nextLine, 60_000, baseScale);

		expect(geom.isOpenEnd).toBe(true);
		expect(geom.actualWidthPx).toBe(0);
		expect(geom.hitWidthPx).toBe(MIN_CLIP_HIT_WIDTH_PX);
		expect(geom.extensionWidthPx).toBe(durationToWidthPx(3_500, baseScale.msPerPx));
		expect(geom.effectiveEndMs).toBe(5_500);
		expect(geom.compactMode).toBe(false);
		expect(getClipVisualWidthPx(geom)).toBe(350);
	});

	it('computes open-end extension for last line using durationMs or +4000ms fallback', () => {
		const lastLine: StudioLyricsLine = {
			id: 'last',
			timestamp: 58_000,
			text: 'Final line'
		};

		// With known durationMs > timestamp
		const withDuration = computeClipGeometry(lastLine, null, 60_500, baseScale);
		expect(withDuration.isOpenEnd).toBe(true);
		expect(withDuration.effectiveEndMs).toBe(60_500);
		expect(withDuration.extensionWidthPx).toBe(250);

		// With durationMs === 0 (or <= timestamp), falls back to timestamp + 4000ms
		const withoutDuration = computeClipGeometry(lastLine, null, 0, baseScale);
		expect(withoutDuration.effectiveEndMs).toBe(58_000 + DEFAULT_OPEN_END_EXTENSION_MS);
		expect(withoutDuration.extensionWidthPx).toBe(400);
	});

	it('sets compactMode on very narrow open-end clips', () => {
		const line: StudioLyricsLine = { id: 'a', timestamp: 2_000, text: 'Short open' };
		const next: StudioLyricsLine = { id: 'b', timestamp: 2_150, text: 'Very soon' }; // 15px
		const geom = computeClipGeometry(line, next, 60_000, baseScale);
		expect(geom.isOpenEnd).toBe(true);
		expect(geom.extensionWidthPx).toBe(15);
		expect(geom.compactMode).toBe(true);
		expect(getClipVisualWidthPx(geom)).toBe(MIN_CLIP_HIT_WIDTH_PX);
	});
});

describe('isClipVisible', () => {
	it('correctly determines viewport visibility with overscan', () => {
		const visibleLine: StudioLyricsLine = {
			id: 'v',
			timestamp: 2_000,
			endTimestamp: 3_000,
			text: 'Visible'
		};
		const offLeftLine: StudioLyricsLine = {
			id: 'left',
			timestamp: 0,
			endTimestamp: 200, // leftPx = -100, rightPx = -80
			text: 'Off left'
		};
		const offRightLine: StudioLyricsLine = {
			id: 'right',
			timestamp: 12_000, // leftPx = 1100 > 800 + 48
			endTimestamp: 13_000,
			text: 'Off right'
		};

		expect(
			isClipVisible(computeClipGeometry(visibleLine, null, 20_000, baseScale), 800, 48)
		).toBe(true);
		expect(
			isClipVisible(computeClipGeometry(offLeftLine, null, 20_000, baseScale), 800, 48)
		).toBe(false);
		expect(
			isClipVisible(computeClipGeometry(offRightLine, null, 20_000, baseScale), 800, 48)
		).toBe(false);
	});
});

describe('findClipsInMarquee', () => {
	const lines: StudioLyricsLine[] = [
		{ id: 'l1', timestamp: 1_000, endTimestamp: 3_000, text: 'One' },
		{ id: 'l2', timestamp: 3_000, endTimestamp: 5_000, text: 'Two' },
		{ id: 'l3', timestamp: 6_000, text: 'Three (open)' },
		{ id: 'l4', timestamp: 9_000, endTimestamp: 10_000, text: 'Four' }
	];

	it('selects all clips intersecting a forward or reversed marquee range', () => {
		const forward = findClipsInMarquee(lines, 2_500, 6_500, 15_000);
		expect([...forward]).toEqual(['l1', 'l2', 'l3']);

		const reversed = findClipsInMarquee(lines, 6_500, 2_500, 15_000);
		expect([...reversed]).toEqual(['l1', 'l2', 'l3']);
	});

	it('does not spuriously select an adjacent clip that ends exactly at marquee start', () => {
		const res = findClipsInMarquee(lines, 3_000, 4_500, 15_000);
		expect([...res]).toEqual(['l2']);
	});

	it('selects open-end clips when marquee intersects their extension region', () => {
		// l3 is open-end from 6000 until l4 at 9000
		const res = findClipsInMarquee(lines, 7_000, 8_500, 15_000);
		expect([...res]).toEqual(['l3']);
	});

	it('handles point queries and empty inputs safely', () => {
		expect([...findClipsInMarquee(lines, 2_000, 2_000, 15_000)]).toEqual(['l1']);
		expect(findClipsInMarquee([], 0, 5_000).size).toBe(0);
		expect(findClipsInMarquee(lines, Number.NaN, 5_000).size).toBe(0);
	});
});
