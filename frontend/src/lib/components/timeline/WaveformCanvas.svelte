<script lang="ts">
	import type { LoopRange } from '$lib/audio/audioEngine';
	import type { WaveformPeaksData } from '$lib/audio/waveformPeaks';
	import {
		crispX,
		drawWaveformPeaks,
		normalizeWheelDelta,
		syncCanvasDpr
	} from '$lib/timeline/canvasUtils';
	import {
		computeBpmGridLines,
		msToPx,
		visibleRange,
		type TimeScaleParams
	} from '$lib/timeline/timeScale';
	import type { VadSegment } from '$lib/types/api';
	import type { BpmGridSettings } from '$lib/types/lyrics';

	export type WaveformDisplayMode = 'original' | 'vocals' | 'overlay';

	export interface WaveformCanvasProps {
		/** Single source of truth coordinate scale. */
		scale: TimeScaleParams;
		/** Original audio track peaks. */
		originalPeaks: WaveformPeaksData | null;
		/** Demucs-separated vocals peaks. */
		vocalsPeaks?: WaveformPeaksData | null;
		/** Waveform rendering mode: original, separated vocals, or both overlaid. */
		waveformMode?: WaveformDisplayMode;
		/** VAD singing segments displayed as translucent emerald bands. */
		vadSegments?: readonly VadSegment[];
		/** Toggle visibility of VAD bands (default true). */
		showVad?: boolean;
		/** Optional BPM grid settings (drawn aligned 1:1 with TimelineRuler). */
		bpmGrid?: BpmGridSettings;
		/** Active loop range. */
		loopRange?: LoopRange | null;
		/** Whether loop range overlay is active. */
		loopEnabled?: boolean;
		/** Current playhead position in ms. */
		currentMs: number;
		/** Callback for horizontal wheel scroll (deltaMs to add to scrollLeftMs). */
		onWheelScroll?: (deltaMs: number) => void;
		/** Callback for Ctrl/Meta + wheel cursor-anchored zoom. */
		onWheelZoom?: (factor: number, anchorPx: number) => void;
		/** Callback when the canvas container resizes. */
		onViewportResize?: (widthPx: number, heightPx: number) => void;
		/** Optional extra CSS classes. */
		class?: string;
	}

	let {
		scale,
		originalPeaks,
		vocalsPeaks = null,
		waveformMode = 'original',
		vadSegments = [],
		showVad = true,
		bpmGrid,
		loopRange = null,
		loopEnabled = false,
		currentMs,
		onWheelScroll,
		onWheelZoom,
		onViewportResize,
		class: className = ''
	}: WaveformCanvasProps = $props();

	let containerEl: HTMLDivElement | undefined = $state();
	let canvasEl: HTMLCanvasElement | undefined = $state();
	let containerWidth = $state(0);
	let containerHeight = $state(0);
	let rafId: number | null = null;

	function getDrawScale(): TimeScaleParams {
		return {
			scrollLeftMs: scale.scrollLeftMs,
			msPerPx: scale.msPerPx,
			viewportWidthPx: containerWidth > 0 ? containerWidth : scale.viewportWidthPx
		};
	}

	function createVerticalGradient(
		ctx: CanvasRenderingContext2D,
		height: number,
		edgeColor: string,
		centerColor: string
	): CanvasGradient {
		const grad = ctx.createLinearGradient(0, 0, 0, height);
		grad.addColorStop(0, edgeColor);
		grad.addColorStop(0.5, centerColor);
		grad.addColorStop(1, edgeColor);
		return grad;
	}

	function draw(): void {
		if (!canvasEl || containerWidth <= 0 || containerHeight <= 0) return;
		const surface = syncCanvasDpr(canvasEl, containerWidth, containerHeight);
		if (!surface) return;

		const { ctx, width, height } = surface;
		const drawScale = getDrawScale();
		const { startMs, endMs } = visibleRange(drawScale);

		// 1. Dark studio background
		ctx.fillStyle = '#0b0f17';
		ctx.fillRect(0, 0, width, height);

		// Center zero-amplitude reference line
		const centerY = Math.floor(height / 2) + 0.5;
		ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(0, centerY);
		ctx.lineTo(width, centerY);
		ctx.stroke();

		// 2. VAD singing region bands (behind grid & waveform)
		if (showVad && vadSegments.length > 0) {
			for (const seg of vadSegments) {
				if (seg.endMs < startMs || seg.startMs > endMs) continue;
				const rawX1 = msToPx(seg.startMs, drawScale);
				const rawX2 = msToPx(seg.endMs, drawScale);
				const x1 = Math.max(0, rawX1);
				const x2 = Math.min(width, rawX2);
				const bandW = x2 - x1;
				if (bandW <= 0) continue;

				ctx.fillStyle = 'rgba(52, 211, 153, 0.09)';
				ctx.fillRect(x1, 0, bandW, height);

				// Subtle top & bottom emerald indicator strips
				ctx.fillStyle = 'rgba(52, 211, 153, 0.34)';
				ctx.fillRect(x1, 0, bandW, 2);
				ctx.fillRect(x1, height - 2, bandW, 2);

				// Subtle vertical edges for visual snap reference
				ctx.strokeStyle = 'rgba(52, 211, 153, 0.22)';
				ctx.lineWidth = 1;
				ctx.beginPath();
				if (rawX1 >= 0 && rawX1 <= width) {
					const cx1 = crispX(rawX1);
					ctx.moveTo(cx1, 0);
					ctx.lineTo(cx1, height);
				}
				if (rawX2 >= 0 && rawX2 <= width) {
					const cx2 = crispX(rawX2);
					ctx.moveTo(cx2, 0);
					ctx.lineTo(cx2, height);
				}
				ctx.stroke();
			}
		}

		// 3. Optional BPM grid vertical lines (exact same coordinates as TimelineRuler)
		if (bpmGrid?.enabled) {
			const gridLines = computeBpmGridLines(drawScale, bpmGrid);
			ctx.lineWidth = 1;

			// Subdivision lines (faintest)
			ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
			ctx.beginPath();
			for (const line of gridLines) {
				if (line.isBeat || line.isBar) continue;
				const x = crispX(line.px);
				ctx.moveTo(x, 0);
				ctx.lineTo(x, height);
			}
			ctx.stroke();

			// Beat lines (medium)
			ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
			ctx.beginPath();
			for (const line of gridLines) {
				if (!line.isBeat || line.isBar) continue;
				const x = crispX(line.px);
				ctx.moveTo(x, 0);
				ctx.lineTo(x, height);
			}
			ctx.stroke();

			// Bar lines (strongest, warm amber accent)
			ctx.strokeStyle = 'rgba(245, 158, 11, 0.34)';
			ctx.beginPath();
			for (const line of gridLines) {
				if (!line.isBar) continue;
				const x = crispX(line.px);
				ctx.moveTo(x, 0);
				ctx.lineTo(x, height);
			}
			ctx.stroke();
		}

		// 4. Waveform peak rendering (original / vocals / overlay)
		if (waveformMode === 'original') {
			if (originalPeaks) {
				const originalGrad = createVerticalGradient(
					ctx,
					height,
					'rgba(14, 116, 144, 0.85)',
					'rgba(34, 211, 238, 0.78)'
				);
				drawWaveformPeaks(ctx, originalPeaks, drawScale, width, height, {
					fillStyle: originalGrad,
					strokeStyle: 'rgba(103, 232, 249, 0.45)',
					amplitudeScale: 0.88
				});
			}
		} else if (waveformMode === 'vocals') {
			if (vocalsPeaks) {
				const vocalsGrad = createVerticalGradient(
					ctx,
					height,
					'rgba(5, 150, 105, 0.88)',
					'rgba(52, 211, 153, 0.90)'
				);
				drawWaveformPeaks(ctx, vocalsPeaks, drawScale, width, height, {
					fillStyle: vocalsGrad,
					strokeStyle: 'rgba(110, 231, 183, 0.55)',
					amplitudeScale: 0.88
				});
			}
		} else {
			// 'overlay': muted cyan-slate original bed + vivid emerald separated vocals
			if (originalPeaks) {
				drawWaveformPeaks(ctx, originalPeaks, drawScale, width, height, {
					fillStyle: 'rgba(56, 189, 248, 0.28)',
					amplitudeScale: 0.88
				});
			}
			if (vocalsPeaks) {
				const vocalsGrad = createVerticalGradient(
					ctx,
					height,
					'rgba(16, 185, 129, 0.78)',
					'rgba(52, 211, 153, 0.88)'
				);
				drawWaveformPeaks(ctx, vocalsPeaks, drawScale, width, height, {
					fillStyle: vocalsGrad,
					strokeStyle: 'rgba(110, 231, 183, 0.50)',
					amplitudeScale: 0.88
				});
			}
		}

		// 5. Loop range overlay
		if (loopEnabled && loopRange && loopRange.endMs > loopRange.startMs) {
			const rawX1 = msToPx(loopRange.startMs, drawScale);
			const rawX2 = msToPx(loopRange.endMs, drawScale);
			if (rawX2 >= 0 && rawX1 <= width) {
				const x1 = Math.max(0, rawX1);
				const x2 = Math.min(width, rawX2);
				ctx.fillStyle = 'rgba(245, 158, 11, 0.11)';
				ctx.fillRect(x1, 0, Math.max(1, x2 - x1), height);

				ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
				ctx.lineWidth = 1;
				ctx.beginPath();
				if (rawX1 >= 0 && rawX1 <= width) {
					const cx1 = crispX(rawX1);
					ctx.moveTo(cx1, 0);
					ctx.lineTo(cx1, height);
				}
				if (rawX2 >= 0 && rawX2 <= width) {
					const cx2 = crispX(rawX2);
					ctx.moveTo(cx2, 0);
					ctx.lineTo(cx2, height);
				}
				ctx.stroke();
			}
		}

		// 6. Playhead vertical line
		const playheadPx = msToPx(currentMs, drawScale);
		if (playheadPx >= -2 && playheadPx <= width + 2) {
			const cx = crispX(playheadPx);

			// Soft cyan halo
			ctx.strokeStyle = 'rgba(34, 211, 238, 0.22)';
			ctx.lineWidth = 5;
			ctx.beginPath();
			ctx.moveTo(cx, 0);
			ctx.lineTo(cx, height);
			ctx.stroke();

			// Crisp playhead core
			ctx.strokeStyle = '#22d3ee';
			ctx.lineWidth = 1.5;
			ctx.beginPath();
			ctx.moveTo(cx, 0);
			ctx.lineTo(cx, height);
			ctx.stroke();
		}
	}

	function scheduleDraw(): void {
		if (rafId !== null) return;
		rafId = requestAnimationFrame(() => {
			rafId = null;
			draw();
		});
	}

	$effect(() => {
		if (!containerEl) return;
		containerWidth = containerEl.clientWidth;
		containerHeight = containerEl.clientHeight;
		if (containerWidth > 0 && containerHeight > 0) {
			onViewportResize?.(containerWidth, containerHeight);
		}

		const observer = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const w = Math.round(entry.contentRect.width);
				const h = Math.round(entry.contentRect.height);
				if (w !== containerWidth || h !== containerHeight) {
					containerWidth = w;
					containerHeight = h;
					onViewportResize?.(w, h);
				}
			}
		});
		observer.observe(containerEl);

		return () => {
			observer.disconnect();
		};
	});

	// Attach non-passive wheel listener so preventDefault works cleanly for zoom & horizontal scroll.
	$effect(() => {
		const el = containerEl;
		if (!el) return;

		const handleWheel = (e: WheelEvent): void => {
			if (e.ctrlKey || e.metaKey) {
				if (!onWheelZoom) return;
				e.preventDefault();
				const rect = el.getBoundingClientRect();
				const anchorPx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
				const normalizedY = normalizeWheelDelta(e.deltaY, e.deltaMode);
				if (normalizedY === 0) return;
				const factor = Math.max(0.5, Math.min(2.0, Math.exp(normalizedY * 0.0025)));
				onWheelZoom(factor, anchorPx);
				return;
			}

			if (!onWheelScroll) return;
			const rawDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
			if (rawDelta === 0) return;
			e.preventDefault();
			const deltaPx = normalizeWheelDelta(rawDelta, e.deltaMode);
			onWheelScroll(deltaPx * scale.msPerPx);
		};

		el.addEventListener('wheel', handleWheel, { passive: false });
		return () => {
			el.removeEventListener('wheel', handleWheel);
		};
	});

	$effect(() => {
		// Synchronously read all reactive props so Svelte 5 tracks every dependency.
		void canvasEl;
		void containerWidth;
		void containerHeight;
		void scale.scrollLeftMs;
		void scale.msPerPx;
		void scale.viewportWidthPx;
		void originalPeaks;
		void vocalsPeaks;
		void waveformMode;
		void vadSegments;
		void showVad;
		void bpmGrid?.enabled;
		void bpmGrid?.bpm;
		void bpmGrid?.offsetMs;
		void bpmGrid?.beatsPerBar;
		void bpmGrid?.subdivision;
		void loopRange;
		void loopEnabled;
		void currentMs;

		scheduleDraw();
	});

	$effect(() => {
		return () => {
			if (rafId !== null) {
				cancelAnimationFrame(rafId);
				rafId = null;
			}
		};
	});
</script>

<div
	bind:this={containerEl}
	class="relative h-full w-full select-none overflow-hidden bg-slate-950 {className}"
>
	<canvas bind:this={canvasEl} class="block h-full w-full"></canvas>
</div>
