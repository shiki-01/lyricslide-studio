/**
 * Svelte 5 runes store for timeline zoom, horizontal scroll, playhead auto-follow,
 * snapping, and optional BPM grid + tap-tempo calculation.
 */

import type { BpmGridSettings } from '$lib/types/lyrics';

export type AutoFollowMode = 'page' | 'center' | 'off';

export const MIN_MS_PER_PX = 0.5;
export const MAX_MS_PER_PX = 500;
export const DEFAULT_MS_PER_PX = 20;

export const MIN_BPM = 30;
export const MAX_BPM = 300;
const TAP_TEMPO_RESET_GAP_MS = 2500;
const TAP_TEMPO_MAX_SAMPLES = 8;

export const DEFAULT_BPM_GRID: BpmGridSettings = {
	enabled: false,
	snapEnabled: false,
	bpm: 120,
	offsetMs: 0,
	beatsPerBar: 4,
	subdivision: 2
};

function clamp(n: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, n));
}

/**
 * Pure tap-tempo BPM calculator from an ascending array of tap timestamps (ms).
 * Returns `null` if fewer than 2 taps are provided or intervals are invalid.
 */
export function computeTapTempo(tapTimestampsMs: readonly number[]): number | null {
	if (tapTimestampsMs.length < 2) return null;

	let totalInterval = 0;
	let count = 0;
	for (let i = 1; i < tapTimestampsMs.length; i++) {
		const diff = tapTimestampsMs[i] - tapTimestampsMs[i - 1];
		if (diff > 0 && diff <= TAP_TEMPO_RESET_GAP_MS) {
			totalInterval += diff;
			count += 1;
		}
	}
	if (count === 0) return null;

	const avgIntervalMs = totalInterval / count;
	const rawBpm = 60000 / avgIntervalMs;
	const clamped = clamp(rawBpm, MIN_BPM, MAX_BPM);
	return Math.round(clamped * 10) / 10;
}

/**
 * Pure weak-snap helper against the configured BPM grid.
 * When the grid or grid snap is disabled, returns `ms` unchanged.
 */
export function snapMsToBpmGrid(
	ms: number,
	grid: BpmGridSettings,
	thresholdMs?: number
): number {
	if (!grid.enabled || !grid.snapEnabled || grid.bpm <= 0) {
		return ms;
	}
	const beatMs = 60000 / grid.bpm;
	const stepMs = beatMs / grid.subdivision;
	if (stepMs <= 0) return ms;

	const relative = ms - grid.offsetMs;
	const snappedRelative = Math.round(relative / stepMs) * stepMs;
	const snapped = Math.max(0, Math.round(grid.offsetMs + snappedRelative));

	if (thresholdMs !== undefined && Math.abs(snapped - ms) > thresholdMs) {
		return ms;
	}
	return snapped;
}

export class TimelineStore {
	msPerPx = $state(DEFAULT_MS_PER_PX);
	scrollLeftMs = $state(0);
	viewportWidthPx = $state(1000);
	autoFollow = $state<AutoFollowMode>('page');
	snapEnabled = $state(true);
	bpmGrid = $state<BpmGridSettings>({ ...DEFAULT_BPM_GRID });

	visibleDurationMs = $derived(this.viewportWidthPx * this.msPerPx);
	visibleEndMs = $derived(this.scrollLeftMs + this.visibleDurationMs);
	pxPerSec = $derived(1000 / this.msPerPx);

	private tapTimestamps: number[] = [];

	msToPx(ms: number): number {
		return (ms - this.scrollLeftMs) / this.msPerPx;
	}

	pxToMs(px: number): number {
		return this.scrollLeftMs + px * this.msPerPx;
	}

	setMsPerPx(nextMsPerPx: number, anchorPx?: number): void {
		const clamped = clamp(
			Number.isFinite(nextMsPerPx) ? nextMsPerPx : DEFAULT_MS_PER_PX,
			MIN_MS_PER_PX,
			MAX_MS_PER_PX
		);
		if (anchorPx !== undefined && Number.isFinite(anchorPx)) {
			const anchorMs = this.pxToMs(anchorPx);
			this.msPerPx = clamped;
			this.scrollLeftMs = Math.max(0, anchorMs - anchorPx * clamped);
		} else {
			this.msPerPx = clamped;
		}
	}

	zoomBy(factor: number, anchorPx?: number): void {
		if (!Number.isFinite(factor) || factor <= 0) return;
		this.setMsPerPx(this.msPerPx * factor, anchorPx);
	}

	setScrollLeftMs(ms: number, maxDurationMs?: number): void {
		const raw = Number.isFinite(ms) ? ms : 0;
		const maxScroll =
			maxDurationMs !== undefined && maxDurationMs > 0
				? Math.max(0, maxDurationMs - this.visibleDurationMs * 0.25)
				: Number.POSITIVE_INFINITY;
		this.scrollLeftMs = clamp(raw, 0, maxScroll);
	}

	setViewportWidthPx(widthPx: number): void {
		if (!Number.isFinite(widthPx) || widthPx <= 0) return;
		this.viewportWidthPx = widthPx;
	}

	setAutoFollow(mode: AutoFollowMode): void {
		this.autoFollow = mode;
	}

	setSnapEnabled(enabled: boolean): void {
		this.snapEnabled = enabled;
	}

	/**
	 * Adjust `scrollLeftMs` to keep `currentMs` visible according to `autoFollow`.
	 */
	followPlayhead(currentMs: number, durationMs?: number): void {
		if (this.autoFollow === 'off') return;
		const visible = this.visibleDurationMs;
		if (visible <= 0) return;

		if (this.autoFollow === 'center') {
			this.setScrollLeftMs(currentMs - visible / 2, durationMs);
			return;
		}

		// 'page' mode: advance page when playhead leaves the visible viewport.
		const margin = visible * 0.08;
		if (currentMs < this.scrollLeftMs || currentMs > this.scrollLeftMs + visible - margin) {
			this.setScrollLeftMs(currentMs - margin, durationMs);
		}
	}

	setBpmGrid(patch: Partial<BpmGridSettings>): void {
		const next: BpmGridSettings = {
			...this.bpmGrid,
			...patch
		};
		next.bpm = clamp(Number.isFinite(next.bpm) ? next.bpm : DEFAULT_BPM_GRID.bpm, MIN_BPM, MAX_BPM);
		next.offsetMs = Number.isFinite(next.offsetMs) ? next.offsetMs : 0;
		next.beatsPerBar = clamp(
			Number.isFinite(next.beatsPerBar) ? Math.round(next.beatsPerBar) : 4,
			1,
			16
		);
		if (next.subdivision !== 1 && next.subdivision !== 2 && next.subdivision !== 4) {
			next.subdivision = 2;
		}
		this.bpmGrid = next;
	}

	resetBpmGrid(): void {
		this.bpmGrid = { ...DEFAULT_BPM_GRID };
		this.resetTapTempo();
	}

	/**
	 * Register a tap event and update `bpmGrid.bpm` once >= 2 consecutive taps exist.
	 * Returns the computed BPM or `null` on the first tap.
	 */
	tapTempo(nowMs = Date.now()): number | null {
		const last = this.tapTimestamps[this.tapTimestamps.length - 1];
		if (last !== undefined && nowMs - last > TAP_TEMPO_RESET_GAP_MS) {
			this.tapTimestamps = [];
		}
		this.tapTimestamps.push(nowMs);
		if (this.tapTimestamps.length > TAP_TEMPO_MAX_SAMPLES) {
			this.tapTimestamps.shift();
		}

		const bpm = computeTapTempo(this.tapTimestamps);
		if (bpm !== null) {
			this.setBpmGrid({ bpm });
		}
		return bpm;
	}

	resetTapTempo(): void {
		this.tapTimestamps = [];
	}
}

export const timelineStore = new TimelineStore();
