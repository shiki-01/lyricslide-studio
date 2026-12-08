/**
 * Shared HiDPI Canvas 2D helpers for timeline rendering components.
 */

import { getPeakSlice, type WaveformPeaksData } from '$lib/audio/waveformPeaks';
import { msToPx, pxToMs, visibleRange, type TimeScaleParams } from './timeScale';

export interface HiDpiCanvasSurface {
	ctx: CanvasRenderingContext2D;
	width: number;
	height: number;
	dpr: number;
}

/**
 * Synchronize a canvas backing store to `cssWidth x cssHeight` scaled by
 * `window.devicePixelRatio`, returning a 2D context whose transform is set to
 * CSS pixel coordinates. Avoids reallocating the backing buffer when unchanged.
 */
export function syncCanvasDpr(
	canvas: HTMLCanvasElement,
	cssWidth: number,
	cssHeight: number
): HiDpiCanvasSurface | null {
	const width = Math.max(0, Math.floor(cssWidth));
	const height = Math.max(0, Math.floor(cssHeight));
	if (width === 0 || height === 0) return null;

	const dpr =
		typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
			? Math.max(1, window.devicePixelRatio)
			: 1;

	const backingWidth = Math.max(1, Math.round(width * dpr));
	const backingHeight = Math.max(1, Math.round(height * dpr));

	if (canvas.width !== backingWidth) {
		canvas.width = backingWidth;
	}
	if (canvas.height !== backingHeight) {
		canvas.height = backingHeight;
	}

	const ctx = canvas.getContext('2d');
	if (!ctx) return null;

	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	return { ctx, width, height, dpr };
}

/**
 * Snap a CSS pixel X coordinate to a 0.5px boundary for crisp 1px strokes
 * across both standard and HiDPI displays.
 */
export function crispX(px: number): number {
	return Math.floor(px) + 0.5;
}

/**
 * Normalize `WheelEvent` delta values across pixel, line, and page modes.
 */
export function normalizeWheelDelta(delta: number, deltaMode: number): number {
	if (deltaMode === 1) return delta * 16; // DOM_DELTA_LINE
	if (deltaMode === 2) return delta * 240; // DOM_DELTA_PAGE
	return delta; // DOM_DELTA_PIXEL
}

export interface DrawWaveformOptions {
	fillStyle: string | CanvasGradient;
	strokeStyle?: string;
	amplitudeScale?: number;
	verticalCenterY?: number;
}

function clampAmp(v: number): number {
	if (v > 1) return 1;
	if (v < -1) return -1;
	return v;
}

/**
 * Render multi-resolution waveform peaks into a Canvas 2D context in O(viewport px).
 *
 * - At normal/zoomed-out scales (`pxPerPeak <= 1.5`), aggregates peak buckets per
 *   pixel column into a single batched `rect()` fill call.
 * - At deep zoom (`pxPerPeak > 1.5`), renders a smooth filled envelope polygon.
 */
export function drawWaveformPeaks(
	ctx: CanvasRenderingContext2D,
	peaks: WaveformPeaksData,
	scale: TimeScaleParams,
	width: number,
	height: number,
	options: DrawWaveformOptions
): void {
	if (width <= 0 || height <= 0 || peaks.levels.length === 0 || peaks.durationMs <= 0) {
		return;
	}

	const { startMs, endMs } = visibleRange(scale);
	const clampedStartMs = Math.max(0, startMs);
	const clampedEndMs = Math.min(peaks.durationMs, endMs);
	if (clampedEndMs <= clampedStartMs) {
		return;
	}

	const slice = getPeakSlice(peaks, scale.msPerPx, clampedStartMs, clampedEndMs);
	const bucketCount = slice.endIndex - slice.startIndex;
	if (bucketCount <= 0) {
		return;
	}

	const centerY = options.verticalCenterY ?? height / 2;
	const maxAmpPx = (height / 2) * (options.amplitudeScale ?? 0.88);
	const msPerPeak = slice.level.msPerPeak;
	const pxPerPeak = msPerPeak / scale.msPerPx;
	const data = slice.peaks;

	ctx.fillStyle = options.fillStyle;

	if (pxPerPeak <= 1.5 || bucketCount === 1) {
		const firstX = Math.max(0, Math.floor(msToPx(clampedStartMs, scale)));
		const lastX = Math.min(width - 1, Math.ceil(msToPx(clampedEndMs, scale)));

		ctx.beginPath();
		for (let x = firstX; x <= lastX; x++) {
			const pxStartMs = pxToMs(x, scale);
			const pxEndMs = pxToMs(x + 1, scale);

			let pStart = Math.floor(pxStartMs / msPerPeak);
			let pEnd = Math.ceil(pxEndMs / msPerPeak);

			if (pStart < slice.startIndex) pStart = slice.startIndex;
			if (pEnd > slice.endIndex) pEnd = slice.endIndex;
			if (pEnd <= pStart) {
				pEnd = Math.min(slice.endIndex, pStart + 1);
			}
			if (pStart >= slice.endIndex) continue;

			let minVal = 1;
			let maxVal = -1;
			for (let p = pStart; p < pEnd; p++) {
				const offset = (p - slice.startIndex) * 2;
				const lo = data[offset];
				const hi = data[offset + 1];
				if (lo < minVal) minVal = lo;
				if (hi > maxVal) maxVal = hi;
			}

			let yTop = centerY - clampAmp(maxVal) * maxAmpPx;
			let yBottom = centerY - clampAmp(minVal) * maxAmpPx;
			if (yBottom - yTop < 1) {
				yTop = centerY - 0.5;
				yBottom = centerY + 0.5;
			}
			ctx.rect(x, yTop, 1, yBottom - yTop);
		}
		ctx.fill();
		return;
	}

	// Deep zoom: draw smooth filled envelope polygon across peak centers.
	ctx.beginPath();
	for (let i = 0; i < bucketCount; i++) {
		const p = slice.startIndex + i;
		const x = msToPx((p + 0.5) * msPerPeak, scale);
		const hi = clampAmp(data[i * 2 + 1]);
		const y = centerY - hi * maxAmpPx;
		if (i === 0) {
			ctx.moveTo(x, y);
		} else {
			ctx.lineTo(x, y);
		}
	}
	for (let i = bucketCount - 1; i >= 0; i--) {
		const p = slice.startIndex + i;
		const x = msToPx((p + 0.5) * msPerPeak, scale);
		const lo = clampAmp(data[i * 2]);
		const y = centerY - lo * maxAmpPx;
		ctx.lineTo(x, y);
	}
	ctx.closePath();
	ctx.fill();

	if (options.strokeStyle) {
		ctx.strokeStyle = options.strokeStyle;
		ctx.lineWidth = 1;
		ctx.stroke();
	}
}
