/**
 * Pure magnetic snap engine for direct timeline manipulation (clip move/resize,
 * split, playhead alignment).
 *
 * Evaluates all active anchor sources (playhead, other clip boundaries, VAD
 * singing boundaries, and optional BPM grid) within `thresholdPx * msPerPx`
 * and returns the nearest match with deterministic priority tie-breaking.
 */

import type { VadSegment } from '$lib/types/api';
import type { BpmGridSettings, StudioLyricsLine } from '$lib/types/lyrics';

export type SnapSource =
	| 'playhead'
	| 'clip-start'
	| 'clip-end'
	| 'vad-start'
	| 'vad-end'
	| 'bpm-grid';

export interface SnapTarget {
	ms: number;
	source: SnapSource;
}

export interface FindSnapPointOptions {
	/** Maximum snap capture distance in CSS pixels. */
	thresholdPx: number;
	/** Current timeline zoom scale in ms per CSS pixel. */
	msPerPx: number;
	/** Current playhead timestamp (ms). */
	playheadMs?: number;
	/** Existing lyrics lines whose start/end edges can act as snap anchors. */
	lines?: readonly StudioLyricsLine[];
	/** Line IDs to ignore (typically the line(s) currently being dragged). */
	excludeLineIds?: ReadonlySet<string>;
	/** VAD singing segments whose start/end edges can act as snap anchors. */
	vadSegments?: readonly VadSegment[];
	/** Optional BPM grid configuration (used only when both `enabled` and `snapEnabled` are true). */
	bpmGrid?: BpmGridSettings;
	/** Master magnetic snap toggle. */
	snapEnabled: boolean;
	/** Hold Alt to temporarily bypass snapping without toggling the master switch. */
	altPressed?: boolean;
}

export interface SnapResult {
	ms: number;
	snapped: boolean;
	target?: SnapTarget;
}

/** Higher number wins on equal distance ties. */
const SOURCE_PRIORITY: Record<SnapSource, number> = {
	playhead: 4,
	'clip-start': 3,
	'clip-end': 3,
	'vad-start': 2,
	'vad-end': 2,
	'bpm-grid': 1
};

const DISTANCE_TIE_EPSILON_MS = 1e-6;

/**
 * Find the closest valid snap target to `rawMs` within `thresholdPx * msPerPx`.
 */
export function findSnapPoint(rawMs: number, opts: FindSnapPointOptions): SnapResult {
	if (!opts.snapEnabled || opts.altPressed === true) {
		return { ms: rawMs, snapped: false };
	}

	if (
		!Number.isFinite(rawMs) ||
		!Number.isFinite(opts.thresholdPx) ||
		opts.thresholdPx <= 0 ||
		!Number.isFinite(opts.msPerPx) ||
		opts.msPerPx <= 0
	) {
		return { ms: rawMs, snapped: false };
	}

	const thresholdMs = opts.thresholdPx * opts.msPerPx;

	let bestTarget: SnapTarget | undefined;
	let bestDist = Number.POSITIVE_INFINITY;
	let bestPriority = -1;

	const consider = (ms: number, source: SnapSource): void => {
		if (!Number.isFinite(ms) || ms < 0) return;
		const dist = Math.abs(ms - rawMs);
		if (dist > thresholdMs + DISTANCE_TIE_EPSILON_MS) return;

		const priority = SOURCE_PRIORITY[source];
		if (
			dist < bestDist - DISTANCE_TIE_EPSILON_MS ||
			(Math.abs(dist - bestDist) <= DISTANCE_TIE_EPSILON_MS && priority > bestPriority)
		) {
			bestDist = dist;
			bestPriority = priority;
			bestTarget = { ms, source };
		}
	};

	if (opts.playheadMs !== undefined) {
		consider(opts.playheadMs, 'playhead');
	}

	if (opts.lines) {
		const excluded = opts.excludeLineIds;
		for (const line of opts.lines) {
			if (excluded && excluded.has(line.id)) continue;
			consider(line.timestamp, 'clip-start');
			if (line.endTimestamp !== undefined) {
				consider(line.endTimestamp, 'clip-end');
			}
		}
	}

	if (opts.vadSegments) {
		for (const seg of opts.vadSegments) {
			consider(seg.startMs, 'vad-start');
			consider(seg.endMs, 'vad-end');
		}
	}

	const grid = opts.bpmGrid;
	if (grid && grid.enabled && grid.snapEnabled && Number.isFinite(grid.bpm) && grid.bpm > 0) {
		const subdivision: 1 | 2 | 4 =
			grid.subdivision === 1 || grid.subdivision === 2 || grid.subdivision === 4
				? grid.subdivision
				: 1;
		const stepMs = 60_000 / grid.bpm / subdivision;
		const offsetMs = Number.isFinite(grid.offsetMs) ? grid.offsetMs : 0;

		if (stepMs > 0) {
			const nearestStep = Math.round((rawMs - offsetMs) / stepMs);
			let gridMs = offsetMs + nearestStep * stepMs;
			if (gridMs < 0) {
				const firstNonNegStep = Math.ceil((0 - offsetMs) / stepMs);
				gridMs = offsetMs + firstNonNegStep * stepMs;
			}
			consider(Math.max(0, Math.round(gridMs)), 'bpm-grid');
		}
	}

	if (!bestTarget) {
		return { ms: rawMs, snapped: false };
	}

	return {
		ms: bestTarget.ms,
		snapped: true,
		target: bestTarget
	};
}
