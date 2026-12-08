/**
 * Single source of truth for timeline time <-> pixel coordinate conversion,
 * dynamic ruler tick computation, and O(visible beats) BPM grid generation.
 *
 * Every timeline visual layer (WaveformCanvas, TimelineRuler, BPM grid, and
 * lyrics clips) MUST compute horizontal positions exclusively through this
 * module to guarantee 0px drift across layers.
 */

import type { BpmGridSettings } from '$lib/types/lyrics';

export interface TimeScaleParams {
	/** Left edge of the visible viewport in milliseconds. */
	scrollLeftMs: number;
	/** Zoom scale in milliseconds per CSS pixel (smaller = more zoomed in). */
	msPerPx: number;
	/** Width of the visible viewport in CSS pixels. */
	viewportWidthPx: number;
}

export interface VisibleRange {
	startMs: number;
	endMs: number;
}

export interface RulerTick {
	ms: number;
	px: number;
	major: boolean;
	label?: string;
}

export interface BpmGridLine {
	ms: number;
	px: number;
	isBar: boolean;
	isBeat: boolean;
	barNumber?: number;
}

interface RulerStepDef {
	majorMs: number;
	minorMs: number;
}

/**
 * Dynamic ruler step ladder covering 100ms through 60s (with wider fallbacks
 * for extreme zoom-out levels beyond normal bounds).
 */
const RULER_STEPS: readonly RulerStepDef[] = [
	{ majorMs: 100, minorMs: 20 },
	{ majorMs: 250, minorMs: 50 },
	{ majorMs: 500, minorMs: 100 },
	{ majorMs: 1_000, minorMs: 250 },
	{ majorMs: 2_000, minorMs: 500 },
	{ majorMs: 5_000, minorMs: 1_000 },
	{ majorMs: 10_000, minorMs: 2_000 },
	{ majorMs: 30_000, minorMs: 5_000 },
	{ majorMs: 60_000, minorMs: 10_000 },
	{ majorMs: 120_000, minorMs: 30_000 },
	{ majorMs: 300_000, minorMs: 60_000 },
	{ majorMs: 600_000, minorMs: 120_000 }
];

const MIN_MAJOR_TICK_SPACING_PX = 80;
const MIN_BPM_GRID_SPACING_PX = 4;
const EPSILON_MS = 1e-6;

function isValidScale(scale: TimeScaleParams): boolean {
	return (
		Number.isFinite(scale.scrollLeftMs) &&
		Number.isFinite(scale.msPerPx) &&
		scale.msPerPx > 0 &&
		Number.isFinite(scale.viewportWidthPx)
	);
}

function euclideanMod(value: number, modulus: number): number {
	return ((value % modulus) + modulus) % modulus;
}

/**
 * Convert an absolute timeline timestamp (ms) to a viewport-relative CSS pixel X.
 */
export function msToPx(ms: number, scale: TimeScaleParams): number {
	if (!Number.isFinite(ms) || !Number.isFinite(scale.msPerPx) || scale.msPerPx <= 0) {
		return 0;
	}
	return (ms - scale.scrollLeftMs) / scale.msPerPx;
}

/**
 * Convert a viewport-relative CSS pixel X to an absolute timeline timestamp (ms).
 */
export function pxToMs(px: number, scale: TimeScaleParams): number {
	if (!Number.isFinite(px) || !Number.isFinite(scale.msPerPx) || scale.msPerPx <= 0) {
		return Number.isFinite(scale.scrollLeftMs) ? scale.scrollLeftMs : 0;
	}
	return scale.scrollLeftMs + px * scale.msPerPx;
}

/**
 * Convert a duration in milliseconds to a CSS pixel width.
 */
export function durationToWidthPx(durationMs: number, msPerPx: number): number {
	if (
		!Number.isFinite(durationMs) ||
		!Number.isFinite(msPerPx) ||
		msPerPx <= 0 ||
		durationMs <= 0
	) {
		return 0;
	}
	return durationMs / msPerPx;
}

/**
 * Return the visible `[startMs, endMs]` time span for the current viewport.
 */
export function visibleRange(scale: TimeScaleParams): VisibleRange {
	const startMs = Number.isFinite(scale.scrollLeftMs) ? scale.scrollLeftMs : 0;
	const width =
		Number.isFinite(scale.viewportWidthPx) && scale.viewportWidthPx > 0
			? scale.viewportWidthPx
			: 0;
	const msPerPx = Number.isFinite(scale.msPerPx) && scale.msPerPx > 0 ? scale.msPerPx : 0;
	return {
		startMs,
		endMs: startMs + width * msPerPx
	};
}

/**
 * Format a timestamp for ruler labels without rolling minutes into hours
 * (matching shiki-01/lyricslide: `M:SS` or `M:SS.m`, even past 60 minutes).
 */
export function formatRulerTime(ms: number, showMillis: boolean): string {
	const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;

	if (showMillis) {
		const totalTenths = Math.round(safeMs / 100);
		const tenths = totalTenths % 10;
		const totalSeconds = Math.floor(totalTenths / 10);
		const minutes = Math.floor(totalSeconds / 60);
		const seconds = totalSeconds % 60;
		return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
	}

	const totalSeconds = Math.round(safeMs / 1000);
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Compute visible ruler ticks (major + minor) adapted to the current zoom level.
 */
export function computeRulerTicks(scale: TimeScaleParams): RulerTick[] {
	if (!isValidScale(scale) || scale.viewportWidthPx <= 0) {
		return [];
	}

	let chosen = RULER_STEPS[RULER_STEPS.length - 1];
	for (const step of RULER_STEPS) {
		if (step.majorMs / scale.msPerPx >= MIN_MAJOR_TICK_SPACING_PX) {
			chosen = step;
			break;
		}
	}

	const { startMs, endMs } = visibleRange(scale);
	const clampedStartMs = Math.max(0, startMs);
	if (endMs < clampedStartMs) {
		return [];
	}

	const showMillis = chosen.majorMs < 1_000;
	const minorPerMajor = Math.round(chosen.majorMs / chosen.minorMs);
	const firstIndex = Math.max(0, Math.ceil((clampedStartMs - EPSILON_MS) / chosen.minorMs));
	const lastIndex = Math.floor((endMs + EPSILON_MS) / chosen.minorMs);

	const ticks: RulerTick[] = [];
	for (let idx = firstIndex; idx <= lastIndex; idx++) {
		const ms = idx * chosen.minorMs;
		const major = idx % minorPerMajor === 0;
		const px = msToPx(ms, scale);
		if (major) {
			ticks.push({
				ms,
				px,
				major: true,
				label: formatRulerTime(ms, showMillis)
			});
		} else {
			ticks.push({
				ms,
				px,
				major: false
			});
		}
	}

	return ticks;
}

/**
 * Compute visible BPM grid lines in O(visible lines) time.
 *
 * Returns an empty array when `bpmGrid.enabled` is false or BPM is invalid.
 * Automatically coarsens subdivisions (and bars if extremely zoomed out) so
 * lines never crowd below `MIN_BPM_GRID_SPACING_PX`.
 */
export function computeBpmGridLines(
	scale: TimeScaleParams,
	bpmGrid: BpmGridSettings
): BpmGridLine[] {
	if (
		!bpmGrid.enabled ||
		!Number.isFinite(bpmGrid.bpm) ||
		bpmGrid.bpm <= 0 ||
		!isValidScale(scale) ||
		scale.viewportWidthPx <= 0
	) {
		return [];
	}

	const { startMs, endMs } = visibleRange(scale);
	const clampedStartMs = Math.max(0, startMs);
	if (endMs < clampedStartMs) {
		return [];
	}

	const offsetMs = Number.isFinite(bpmGrid.offsetMs) ? bpmGrid.offsetMs : 0;
	const beatsPerBar =
		Number.isFinite(bpmGrid.beatsPerBar) && bpmGrid.beatsPerBar >= 1
			? Math.round(bpmGrid.beatsPerBar)
			: 4;
	const requestedSubdivision: 1 | 2 | 4 =
		bpmGrid.subdivision === 1 || bpmGrid.subdivision === 2 || bpmGrid.subdivision === 4
			? bpmGrid.subdivision
			: 1;

	const beatMs = 60_000 / bpmGrid.bpm;
	const barMs = beatMs * beatsPerBar;

	// Choose the finest subdivision that remains visually legible at this zoom.
	let effectiveSubdivision: number = requestedSubdivision;
	while (
		effectiveSubdivision > 1 &&
		beatMs / effectiveSubdivision / scale.msPerPx < MIN_BPM_GRID_SPACING_PX
	) {
		effectiveSubdivision = effectiveSubdivision / 2;
	}

	const lines: BpmGridLine[] = [];

	// If even whole beats are too dense, emit bar lines only (with power-of-2 stride if needed).
	if (beatMs / scale.msPerPx < MIN_BPM_GRID_SPACING_PX) {
		let barStride = 1;
		while ((barMs * barStride) / scale.msPerPx < MIN_BPM_GRID_SPACING_PX) {
			barStride *= 2;
		}
		const strideMs = barMs * barStride;
		const firstGroup = Math.ceil((clampedStartMs - offsetMs - EPSILON_MS) / strideMs);
		const lastGroup = Math.floor((endMs - offsetMs + EPSILON_MS) / strideMs);

		for (let g = firstGroup; g <= lastGroup; g++) {
			const barIndex = g * barStride;
			const ms = offsetMs + barIndex * barMs;
			if (ms < clampedStartMs - EPSILON_MS || ms > endMs + EPSILON_MS || ms < -EPSILON_MS) {
				continue;
			}
			const normalizedMs = Math.abs(ms) < EPSILON_MS ? 0 : ms;
			lines.push({
				ms: normalizedMs,
				px: msToPx(normalizedMs, scale),
				isBar: true,
				isBeat: true,
				barNumber: barIndex + 1
			});
		}
		return lines;
	}

	const stepMs = beatMs / effectiveSubdivision;
	const stepsPerBar = beatsPerBar * effectiveSubdivision;
	const firstStep = Math.ceil((clampedStartMs - offsetMs - EPSILON_MS) / stepMs);
	const lastStep = Math.floor((endMs - offsetMs + EPSILON_MS) / stepMs);

	for (let step = firstStep; step <= lastStep; step++) {
		const ms = offsetMs + step * stepMs;
		if (ms < clampedStartMs - EPSILON_MS || ms > endMs + EPSILON_MS || ms < -EPSILON_MS) {
			continue;
		}
		const normalizedMs = Math.abs(ms) < EPSILON_MS ? 0 : ms;
		const isBeat = euclideanMod(step, effectiveSubdivision) === 0;
		const isBar = euclideanMod(step, stepsPerBar) === 0;
		const px = msToPx(normalizedMs, scale);

		if (isBar) {
			const barIndex = Math.floor(step / stepsPerBar);
			lines.push({
				ms: normalizedMs,
				px,
				isBar: true,
				isBeat: true,
				barNumber: barIndex + 1
			});
		} else {
			lines.push({
				ms: normalizedMs,
				px,
				isBar: false,
				isBeat
			});
		}
	}

	return lines;
}
