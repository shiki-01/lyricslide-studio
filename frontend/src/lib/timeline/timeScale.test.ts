import { describe, expect, it } from 'vitest';
import type { BpmGridSettings } from '$lib/types/lyrics';
import {
	computeBpmGridLines,
	computeRulerTicks,
	durationToWidthPx,
	formatRulerTime,
	msToPx,
	pxToMs,
	visibleRange,
	type TimeScaleParams
} from './timeScale';

describe('msToPx / pxToMs coordinate conversions', () => {
	it('round-trips accurately across zoom scales and scroll offsets', () => {
		const scales: TimeScaleParams[] = [
			{ scrollLeftMs: 0, msPerPx: 0.5, viewportWidthPx: 1200 },
			{ scrollLeftMs: 12_345, msPerPx: 20, viewportWidthPx: 1000 },
			{ scrollLeftMs: 3_600_000, msPerPx: 500, viewportWidthPx: 1920 }
		];

		for (const scale of scales) {
			for (const ms of [0, 500, 12_345, 65_432.5, 3_750_000]) {
				const px = msToPx(ms, scale);
				const back = pxToMs(px, scale);
				expect(back).toBeCloseTo(ms, 8);
			}
		}
	});

	it('maps scrollLeftMs to 0px and scrollLeftMs + viewportWidthPx * msPerPx to viewportWidthPx', () => {
		const scale: TimeScaleParams = {
			scrollLeftMs: 10_000,
			msPerPx: 25,
			viewportWidthPx: 800
		};
		expect(msToPx(10_000, scale)).toBe(0);
		expect(msToPx(30_000, scale)).toBe(800);
		expect(pxToMs(0, scale)).toBe(10_000);
		expect(pxToMs(800, scale)).toBe(30_000);
	});

	it('guards against invalid msPerPx values', () => {
		const badScale: TimeScaleParams = { scrollLeftMs: 5000, msPerPx: 0, viewportWidthPx: 800 };
		expect(msToPx(10_000, badScale)).toBe(0);
		expect(pxToMs(100, badScale)).toBe(5000);
	});
});

describe('durationToWidthPx & visibleRange', () => {
	it('computes pixel widths from durations and clamps non-positive durations to 0', () => {
		expect(durationToWidthPx(2000, 20)).toBe(100);
		expect(durationToWidthPx(500, 0.5)).toBe(1000);
		expect(durationToWidthPx(0, 20)).toBe(0);
		expect(durationToWidthPx(-100, 20)).toBe(0);
		expect(durationToWidthPx(1000, 0)).toBe(0);
	});

	it('computes the exact visible range', () => {
		expect(visibleRange({ scrollLeftMs: 4000, msPerPx: 10, viewportWidthPx: 1200 })).toEqual({
			startMs: 4000,
			endMs: 16_000
		});
	});
});

describe('formatRulerTime', () => {
	it('formats M:SS when showMillis is false', () => {
		expect(formatRulerTime(0, false)).toBe('0:00');
		expect(formatRulerTime(5_000, false)).toBe('0:05');
		expect(formatRulerTime(65_000, false)).toBe('1:05');
	});

	it('formats M:SS.m when showMillis is true', () => {
		expect(formatRulerTime(0, true)).toBe('0:00.0');
		expect(formatRulerTime(1_500, true)).toBe('0:01.5');
		expect(formatRulerTime(65_400, true)).toBe('1:05.4');
		// Carries cleanly from 59.95s -> 1:00.0 instead of 0:59.10
		expect(formatRulerTime(59_950, true)).toBe('1:00.0');
	});

	it('carries minutes past 60 without rolling into hours (shiki-01/lyricslide compatible)', () => {
		expect(formatRulerTime(60 * 60_000, false)).toBe('60:00');
		expect(formatRulerTime(65 * 60_000 + 12_000, false)).toBe('65:12');
		expect(formatRulerTime(75 * 60_000 + 23_400, true)).toBe('75:23.4');
		expect(formatRulerTime(125 * 60_000 + 4_500, true)).toBe('125:04.5');
	});

	it('clamps negative or non-finite values to zero', () => {
		expect(formatRulerTime(-500, false)).toBe('0:00');
		expect(formatRulerTime(-500, true)).toBe('0:00.0');
		expect(formatRulerTime(Number.NaN, false)).toBe('0:00');
	});
});

describe('computeRulerTicks', () => {
	it('adapts major tick intervals across the full zoom range (100ms through 60s)', () => {
		const cases: Array<{ msPerPx: number; expectedMajorStepMs: number; expectMillis: boolean }> = [
			{ msPerPx: 0.5, expectedMajorStepMs: 100, expectMillis: true },
			{ msPerPx: 2.5, expectedMajorStepMs: 250, expectMillis: true },
			{ msPerPx: 5, expectedMajorStepMs: 500, expectMillis: true },
			{ msPerPx: 10, expectedMajorStepMs: 1_000, expectMillis: false },
			{ msPerPx: 20, expectedMajorStepMs: 2_000, expectMillis: false },
			{ msPerPx: 50, expectedMajorStepMs: 5_000, expectMillis: false },
			{ msPerPx: 100, expectedMajorStepMs: 10_000, expectMillis: false },
			{ msPerPx: 300, expectedMajorStepMs: 30_000, expectMillis: false },
			{ msPerPx: 500, expectedMajorStepMs: 60_000, expectMillis: false }
		];

		for (const { msPerPx, expectedMajorStepMs, expectMillis } of cases) {
			const scale: TimeScaleParams = { scrollLeftMs: 0, msPerPx, viewportWidthPx: 1000 };
			const ticks = computeRulerTicks(scale);
			const majors = ticks.filter((t) => t.major);
			expect(majors.length).toBeGreaterThanOrEqual(2);
			expect(majors[1].ms - majors[0].ms).toBe(expectedMajorStepMs);
			expect(majors[0].label?.includes('.')).toBe(expectMillis);
		}
	});

	it('aligns every tick px strictly with msToPx and stays within visible range', () => {
		const scale: TimeScaleParams = {
			scrollLeftMs: 12_500,
			msPerPx: 20,
			viewportWidthPx: 1000
		};
		const { startMs, endMs } = visibleRange(scale);
		const ticks = computeRulerTicks(scale);

		expect(ticks.length).toBeGreaterThan(0);
		for (const tick of ticks) {
			expect(tick.ms).toBeGreaterThanOrEqual(startMs);
			expect(tick.ms).toBeLessThanOrEqual(endMs);
			expect(tick.px).toBeCloseTo(msToPx(tick.ms, scale), 8);
			if (tick.major) {
				expect(tick.label).toBeDefined();
			} else {
				expect(tick.label).toBeUndefined();
			}
		}
	});

	it('returns an empty array for zero-width viewport or invalid scale', () => {
		expect(computeRulerTicks({ scrollLeftMs: 0, msPerPx: 20, viewportWidthPx: 0 })).toEqual([]);
		expect(computeRulerTicks({ scrollLeftMs: 0, msPerPx: -5, viewportWidthPx: 1000 })).toEqual([]);
	});
});

describe('computeBpmGridLines', () => {
	const baseGrid: BpmGridSettings = {
		enabled: true,
		snapEnabled: true,
		bpm: 120, // 500ms per beat, 2000ms per 4/4 bar
		offsetMs: 0,
		beatsPerBar: 4,
		subdivision: 2 // 250ms per 1/8 note
	};

	it('returns an empty array when disabled or BPM is invalid', () => {
		const scale: TimeScaleParams = { scrollLeftMs: 0, msPerPx: 10, viewportWidthPx: 1000 };
		expect(computeBpmGridLines(scale, { ...baseGrid, enabled: false })).toEqual([]);
		expect(computeBpmGridLines(scale, { ...baseGrid, bpm: 0 })).toEqual([]);
	});

	it('computes bars, beats, and subdivisions accurately with exact msToPx alignment', () => {
		// Visible: [0, 4000]ms at 120 BPM (500ms beat, 2000ms bar, 250ms 1/8 subdivision)
		const scale: TimeScaleParams = { scrollLeftMs: 0, msPerPx: 10, viewportWidthPx: 400 };
		const lines = computeBpmGridLines(scale, baseGrid);

		// 0, 250, 500, ..., 4000 => 17 lines
		expect(lines).toHaveLength(17);

		const bars = lines.filter((l) => l.isBar);
		expect(bars.map((b) => ({ ms: b.ms, barNumber: b.barNumber }))).toEqual([
			{ ms: 0, barNumber: 1 },
			{ ms: 2000, barNumber: 2 },
			{ ms: 4000, barNumber: 3 }
		]);

		const beats = lines.filter((l) => l.isBeat);
		expect(beats.map((b) => b.ms)).toEqual([0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000]);

		const subdivisionsOnly = lines.filter((l) => !l.isBeat);
		expect(subdivisionsOnly.map((s) => s.ms)).toEqual([
			250, 750, 1250, 1750, 2250, 2750, 3250, 3750
		]);

		for (const line of lines) {
			expect(line.px).toBeCloseTo(msToPx(line.ms, scale), 8);
		}
	});

	it('respects non-zero offsetMs, 3/4 time signature, and 1/16 subdivisions', () => {
		const grid: BpmGridSettings = {
			enabled: true,
			snapEnabled: true,
			bpm: 120, // 500ms beat, 1500ms per 3/4 bar, 125ms per 1/16
			offsetMs: 250,
			beatsPerBar: 3,
			subdivision: 4
		};
		const scale: TimeScaleParams = { scrollLeftMs: 0, msPerPx: 5, viewportWidthPx: 400 }; // [0, 2000]ms
		const lines = computeBpmGridLines(scale, grid);

		// Starts at 0ms (2 steps before offsetMs=250), then 125, 250 (bar 1), ..., 1750 (bar 2), 1875, 2000
		const bars = lines.filter((l) => l.isBar);
		expect(bars.map((b) => ({ ms: b.ms, barNumber: b.barNumber }))).toEqual([
			{ ms: 250, barNumber: 1 },
			{ ms: 1750, barNumber: 2 }
		]);

		const stepDiffs = lines.slice(1).map((l, i) => l.ms - lines[i].ms);
		for (const d of stepDiffs) {
			expect(d).toBeCloseTo(125, 6);
		}
	});

	it('computes only visible lines in O(visible) even hours into a long track', () => {
		// 2 hours in: [7_200_000, 7_204_000]ms
		const scale: TimeScaleParams = {
			scrollLeftMs: 7_200_000,
			msPerPx: 10,
			viewportWidthPx: 400
		};
		const lines = computeBpmGridLines(scale, baseGrid);

		expect(lines).toHaveLength(17);
		expect(lines[0].ms).toBe(7_200_000);
		expect(lines[0].isBar).toBe(true);
		expect(lines[0].barNumber).toBe(3601); // 7_200_000 / 2000 + 1
		expect(lines[lines.length - 1].ms).toBe(7_204_000);
	});

	it('automatically coarsens dense subdivisions when zoomed far out', () => {
		// At 500ms/px and 120 BPM, 1/16 note is 0.25px (< 4px), beat is 1px (< 4px), bar is 4px (>= 4px).
		const scale: TimeScaleParams = { scrollLeftMs: 0, msPerPx: 500, viewportWidthPx: 1000 };
		const lines = computeBpmGridLines(scale, { ...baseGrid, subdivision: 4 });

		expect(lines.length).toBeGreaterThan(0);
		expect(lines.length).toBeLessThanOrEqual(260);
		expect(lines.every((l) => l.isBar)).toBe(true);
	});
});
