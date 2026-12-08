/**
 * Pure geometry and marquee hit-testing helpers for timeline lyrics clips.
 *
 * All horizontal pixel positions delegate strictly to `timeScale.ts` so clips
 * stay 0px aligned with `WaveformCanvas`, `TimelineRuler`, and BPM grid lines.
 */

import type { StudioLyricsLine } from '$lib/types/lyrics';
import { durationToWidthPx, msToPx, type TimeScaleParams } from './timeScale';

/** Minimum interactive width (CSS px) so micro-clips remain selectable and draggable. */
export const MIN_CLIP_HIT_WIDTH_PX = 16;

/** Below this CSS pixel width, resize handles are suppressed in favor of click/move. */
export const COMPACT_CLIP_THRESHOLD_PX = 28;

/** Fallback extension length (ms) for an open-end final line when track duration is unknown. */
export const DEFAULT_OPEN_END_EXTENSION_MS = 4_000;

export interface ClipGeometry {
	/** Viewport-relative left X in CSS pixels (`msToPx(line.timestamp, scale)`). */
	leftPx: number;
	/** Exact pixel width of `[timestamp, endTimestamp]` (`0` for open-end lines). */
	actualWidthPx: number;
	/** Guaranteed minimum clickable/draggable width (`Math.max(16, actualWidthPx)`). */
	hitWidthPx: number;
	/** True when `line.endTimestamp` is not explicitly specified. */
	isOpenEnd: boolean;
	/** Extension bar width in CSS pixels for open-end lines (`0` when `endTimestamp` is set). */
	extensionWidthPx: number;
	/** True when visual width is below 28px and resize handles should be hidden/deprioritized. */
	compactMode: boolean;
	/** Start timestamp (ms). */
	startMs: number;
	/** Explicit `endTimestamp` or inferred open-end boundary (ms). */
	effectiveEndMs: number;
}

/**
 * Resolve the effective end timestamp (ms) of a line:
 * - Explicit `endTimestamp` when present (clamped to `>= timestamp`)
 * - Otherwise `nextLine.timestamp` when a following line exists
 * - Otherwise `durationMs` if `durationMs > line.timestamp`, else `line.timestamp + 4000`
 */
export function resolveClipEndMs(
	line: StudioLyricsLine,
	nextLine: StudioLyricsLine | null | undefined,
	durationMs: number
): number {
	const startMs = Number.isFinite(line.timestamp) ? line.timestamp : 0;

	if (line.endTimestamp !== undefined && Number.isFinite(line.endTimestamp)) {
		return Math.max(startMs, line.endTimestamp);
	}

	if (nextLine && Number.isFinite(nextLine.timestamp)) {
		return Math.max(startMs, nextLine.timestamp);
	}

	if (Number.isFinite(durationMs) && durationMs > startMs) {
		return durationMs;
	}

	return startMs + DEFAULT_OPEN_END_EXTENSION_MS;
}

/**
 * Compute pixel-exact clip geometry using `timeScale.ts`.
 */
export function computeClipGeometry(
	line: StudioLyricsLine,
	nextLine: StudioLyricsLine | null | undefined,
	durationMs: number,
	scale: TimeScaleParams
): ClipGeometry {
	const startMs = Number.isFinite(line.timestamp) ? line.timestamp : 0;
	const leftPx = msToPx(startMs, scale);
	const isOpenEnd = line.endTimestamp === undefined || !Number.isFinite(line.endTimestamp);
	const effectiveEndMs = resolveClipEndMs(line, nextLine, durationMs);

	if (isOpenEnd) {
		const extensionWidthPx = durationToWidthPx(
			Math.max(0, effectiveEndMs - startMs),
			scale.msPerPx
		);
		const actualWidthPx = 0;
		const hitWidthPx = Math.max(MIN_CLIP_HIT_WIDTH_PX, actualWidthPx);
		const compactMode = extensionWidthPx < COMPACT_CLIP_THRESHOLD_PX;

		return {
			leftPx,
			actualWidthPx,
			hitWidthPx,
			isOpenEnd: true,
			extensionWidthPx,
			compactMode,
			startMs,
			effectiveEndMs
		};
	}

	const actualWidthPx = durationToWidthPx(Math.max(0, effectiveEndMs - startMs), scale.msPerPx);
	const hitWidthPx = Math.max(MIN_CLIP_HIT_WIDTH_PX, actualWidthPx);
	const compactMode = actualWidthPx < COMPACT_CLIP_THRESHOLD_PX;

	return {
		leftPx,
		actualWidthPx,
		hitWidthPx,
		isOpenEnd: false,
		extensionWidthPx: 0,
		compactMode,
		startMs,
		effectiveEndMs
	};
}

/**
 * Return the total visual width of a clip in CSS pixels (incorporating both the
 * minimum hit width and any open-end extension bar).
 */
export function getClipVisualWidthPx(geom: ClipGeometry): number {
	return Math.max(geom.hitWidthPx, geom.isOpenEnd ? geom.extensionWidthPx : geom.actualWidthPx);
}

/**
 * Check whether a clip intersects the visible viewport (with optional overscan).
 */
export function isClipVisible(
	geom: ClipGeometry,
	viewportWidthPx: number,
	overscanPx = 48
): boolean {
	if (!Number.isFinite(viewportWidthPx) || viewportWidthPx <= 0) return false;
	const rightPx = geom.leftPx + getClipVisualWidthPx(geom);
	return rightPx >= -overscanPx && geom.leftPx <= viewportWidthPx + overscanPx;
}

/**
 * Return the set of line IDs whose intervals intersect a horizontal marquee range
 * `[rectStartMs, rectEndMs]` (order-independent).
 */
export function findClipsInMarquee(
	lines: readonly StudioLyricsLine[],
	rectStartMs: number,
	rectEndMs: number,
	durationMs = 0
): Set<string> {
	const selected = new Set<string>();
	if (!Number.isFinite(rectStartMs) || !Number.isFinite(rectEndMs) || lines.length === 0) {
		return selected;
	}

	const lo = Math.min(rectStartMs, rectEndMs);
	const hi = Math.max(rectStartMs, rectEndMs);
	const isPointQuery = hi === lo;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const nextLine = i + 1 < lines.length ? lines[i + 1] : null;
		const startMs = line.timestamp;
		const endMs = resolveClipEndMs(line, nextLine, durationMs);

		if (isPointQuery) {
			if (startMs <= lo && endMs >= lo) {
				selected.add(line.id);
			}
			continue;
		}

		// Standard open-interval overlap avoids spuriously catching a neighbor that ends exactly at `lo`.
		// Zero-length clips (startMs === endMs) are matched if their timestamp falls within `[lo, hi]`.
		const overlapsSpan = endMs > lo && startMs < hi;
		const pointInside = startMs === endMs && startMs >= lo && startMs <= hi;

		if (overlapsSpan || pointInside) {
			selected.add(line.id);
		}
	}

	return selected;
}
