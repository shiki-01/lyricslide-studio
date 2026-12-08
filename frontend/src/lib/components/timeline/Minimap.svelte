<script lang="ts">
	import type { LoopRange } from '$lib/audio/audioEngine';
	import type { WaveformPeaksData } from '$lib/audio/waveformPeaks';
	import { crispX, syncCanvasDpr } from '$lib/timeline/canvasUtils';
	import type { TimeScaleParams } from '$lib/timeline/timeScale';
	import type { VadSegment } from '$lib/types/api';
	import type { StudioLyricsLine } from '$lib/types/lyrics';

	export interface MinimapProps {
		/** Original mix waveform peaks (uses coarsest resolution level). */
		peaks: WaveformPeaksData | null;
		/** Optional separated vocals peaks for subtle overlay hint. */
		vocalsPeaks?: WaveformPeaksData | null;
		/** Total song/timeline duration in ms. */
		durationMs: number;
		/** Current timeline scale (scrollLeftMs, msPerPx, viewportWidthPx). */
		scale: TimeScaleParams;
		/** Lyrics lines rendered as overview bars. */
		lines?: readonly StudioLyricsLine[];
		/** Selected line IDs highlighted in emerald. */
		selectedLineIds?: ReadonlySet<string>;
		/** Optional VAD singing segments. */
		vadSegments?: readonly VadSegment[];
		/** Current playhead position in ms. */
		currentMs: number;
		/** Optional loop range indicator. */
		loopRange?: LoopRange | null;
		/** Whether loop range is active. */
		loopEnabled?: boolean;
		/** Callback when user drags viewport frame or clicks to jump. */
		onScrollChange?: (nextScrollLeftMs: number) => void;
		/** Height in CSS px (default 44). */
		height?: number;
		/** Optional extra CSS classes. */
		class?: string;
	}

	let {
		peaks,
		vocalsPeaks = null,
		durationMs,
		scale,
		lines = [],
		selectedLineIds,
		vadSegments = [],
		currentMs,
		loopRange = null,
		loopEnabled = false,
		onScrollChange,
		height = 44,
		class: className = ''
	}: MinimapProps = $props();

	let containerEl: HTMLDivElement | undefined = $state();
	let canvasEl: HTMLCanvasElement | undefined = $state();
	let containerWidth = $state(0);
	let isDragging = $state(false);
	let dragOffsetMs = 0;
	let rafId: number | null = null;

	const MIN_BOX_WIDTH_PX = 12;

	function computeTotalDurationMs(): number {
		let maxMs = Math.max(durationMs || 0, peaks?.durationMs ?? 0, vocalsPeaks?.durationMs ?? 0);
		if (lines.length > 0) {
			const last = lines[lines.length - 1];
			const lastEnd = last.endTimestamp ?? last.timestamp + 3000;
			if (lastEnd > maxMs) maxMs = lastEnd;
		}
		const visibleEnd = scale.scrollLeftMs + Math.max(0, scale.viewportWidthPx) * scale.msPerPx;
		if (visibleEnd > maxMs) maxMs = visibleEnd;
		return Math.max(maxMs, 1000);
	}

	function visibleDurationMs(): number {
		return Math.max(0, scale.viewportWidthPx) * Math.max(0.001, scale.msPerPx);
	}

	function clampScrollMs(rawScrollMs: number, totalMs: number): number {
		const visDur = visibleDurationMs();
		const maxScroll = Math.max(0, totalMs - visDur * 0.25);
		return Math.max(0, Math.min(maxScroll, rawScrollMs));
	}

	function getViewportBox(
		width: number,
		totalMs: number
	): { left: number; right: number; visualLeft: number; visualRight: number } {
		const visDur = visibleDurationMs();
		const left = Math.max(0, Math.min(width, (scale.scrollLeftMs / totalMs) * width));
		const right = Math.max(left, Math.min(width, ((scale.scrollLeftMs + visDur) / totalMs) * width));

		const rawWidth = right - left;
		if (rawWidth >= MIN_BOX_WIDTH_PX) {
			return { left, right, visualLeft: left, visualRight: right };
		}
		const center = (left + right) / 2;
		const half = MIN_BOX_WIDTH_PX / 2;
		const visualLeft = Math.max(0, Math.min(width - MIN_BOX_WIDTH_PX, center - half));
		const visualRight = Math.min(width, visualLeft + MIN_BOX_WIDTH_PX);
		return { left, right, visualLeft, visualRight };
	}

	function drawCoarseWaveform(
		ctx: CanvasRenderingContext2D,
		sourcePeaks: WaveformPeaksData,
		totalMs: number,
		width: number,
		waveTop: number,
		waveHeight: number,
		fillStyle: string
	): void {
		if (sourcePeaks.levels.length === 0 || sourcePeaks.durationMs <= 0) return;
		const coarsest = sourcePeaks.levels[sourcePeaks.levels.length - 1];
		if (coarsest.peakCount === 0 || coarsest.msPerPeak <= 0) return;

		const centerY = waveTop + waveHeight / 2;
		const maxAmp = (waveHeight / 2) * 0.9;
		const peakData = coarsest.peaks;
		const msPerPeak = coarsest.msPerPeak;
		const maxX = Math.min(width, Math.ceil((sourcePeaks.durationMs / totalMs) * width));

		ctx.fillStyle = fillStyle;
		ctx.beginPath();
		for (let x = 0; x < maxX; x++) {
			const startMs = (x / width) * totalMs;
			const endMs = ((x + 1) / width) * totalMs;
			let pStart = Math.floor(startMs / msPerPeak);
			let pEnd = Math.ceil(endMs / msPerPeak);
			if (pStart < 0) pStart = 0;
			if (pEnd > coarsest.peakCount) pEnd = coarsest.peakCount;
			if (pEnd <= pStart) pEnd = Math.min(coarsest.peakCount, pStart + 1);
			if (pStart >= coarsest.peakCount) break;

			let minVal = 1;
			let maxVal = -1;
			for (let p = pStart; p < pEnd; p++) {
				const lo = peakData[p * 2];
				const hi = peakData[p * 2 + 1];
				if (lo < minVal) minVal = lo;
				if (hi > maxVal) maxVal = hi;
			}

			const clampedMax = Math.max(-1, Math.min(1, maxVal));
			const clampedMin = Math.max(-1, Math.min(1, minVal));
			let yTop = centerY - clampedMax * maxAmp;
			let yBottom = centerY - clampedMin * maxAmp;
			if (yBottom - yTop < 1) {
				yTop = centerY - 0.5;
				yBottom = centerY + 0.5;
			}
			ctx.rect(x, yTop, 1, yBottom - yTop);
		}
		ctx.fill();
	}

	function draw(): void {
		if (!canvasEl || containerWidth <= 0 || height <= 0) return;
		const surface = syncCanvasDpr(canvasEl, containerWidth, height);
		if (!surface) return;

		const { ctx, width, height: h } = surface;
		const totalMs = computeTotalDurationMs();

		// Background
		ctx.fillStyle = '#0b0f17';
		ctx.fillRect(0, 0, width, h);

		// Reserve bottom 10px for lyrics overview strip.
		const clipBandHeight = 8;
		const clipBandY = h - clipBandHeight - 3;
		const waveTop = 3;
		const waveHeight = Math.max(10, clipBandY - waveTop - 2);

		// Center baseline
		ctx.strokeStyle = 'rgba(148, 163, 184, 0.10)';
		ctx.lineWidth = 1;
		const baseY = Math.floor(waveTop + waveHeight / 2) + 0.5;
		ctx.beginPath();
		ctx.moveTo(0, baseY);
		ctx.lineTo(width, baseY);
		ctx.stroke();

		// Optional VAD overview bands
		if (vadSegments.length > 0) {
			ctx.fillStyle = 'rgba(52, 211, 153, 0.12)';
			for (const seg of vadSegments) {
				const x1 = Math.max(0, (seg.startMs / totalMs) * width);
				const x2 = Math.min(width, (seg.endMs / totalMs) * width);
				if (x2 > x1) {
					ctx.fillRect(x1, waveTop, Math.max(1, x2 - x1), waveHeight);
				}
			}
		}

		// Coarsest waveform peaks
		if (peaks) {
			drawCoarseWaveform(
				ctx,
				peaks,
				totalMs,
				width,
				waveTop,
				waveHeight,
				vocalsPeaks ? 'rgba(56, 189, 248, 0.34)' : 'rgba(34, 211, 238, 0.50)'
			);
		}
		if (vocalsPeaks) {
			drawCoarseWaveform(
				ctx,
				vocalsPeaks,
				totalMs,
				width,
				waveTop,
				waveHeight,
				'rgba(52, 211, 153, 0.65)'
			);
		}

		// Lyrics clip overview bars
		if (lines.length > 0) {
			for (let i = 0; i < lines.length; i++) {
				const line = lines[i];
				const nextLine = lines[i + 1];
				const inferredEnd =
					line.endTimestamp !== undefined
						? line.endTimestamp
						: nextLine
							? Math.min(nextLine.timestamp, line.timestamp + 4000)
							: line.timestamp + 2500;

				const x1 = (line.timestamp / totalMs) * width;
				const x2 = (Math.max(line.timestamp, inferredEnd) / totalMs) * width;
				const barW = Math.max(2, x2 - x1);
				const isSelected = selectedLineIds?.has(line.id) ?? false;

				ctx.fillStyle = isSelected ? '#34d399' : 'rgba(34, 211, 238, 0.55)';
				ctx.fillRect(x1, clipBandY, barW, clipBandHeight - 2);
			}
		}

		// Loop range indicator along top edge
		if (loopEnabled && loopRange && loopRange.endMs > loopRange.startMs) {
			const lx1 = Math.max(0, (loopRange.startMs / totalMs) * width);
			const lx2 = Math.min(width, (loopRange.endMs / totalMs) * width);
			if (lx2 > lx1) {
				ctx.fillStyle = 'rgba(245, 158, 11, 0.85)';
				ctx.fillRect(lx1, 0, Math.max(2, lx2 - lx1), 2.5);
			}
		}

		// Viewport highlight frame + dimmed outer regions
		const box = getViewportBox(width, totalMs);
		ctx.fillStyle = 'rgba(2, 6, 23, 0.55)';
		if (box.visualLeft > 0) {
			ctx.fillRect(0, 0, box.visualLeft, h);
		}
		if (box.visualRight < width) {
			ctx.fillRect(box.visualRight, 0, width - box.visualRight, h);
		}

		// Highlight frame fill & border
		const boxW = Math.max(2, box.visualRight - box.visualLeft);
		ctx.fillStyle = 'rgba(34, 211, 238, 0.12)';
		ctx.fillRect(box.visualLeft, 1, boxW, h - 2);

		ctx.strokeStyle = isDragging ? '#67e8f9' : 'rgba(34, 211, 238, 0.82)';
		ctx.lineWidth = 1.5;
		ctx.strokeRect(
			Math.floor(box.visualLeft) + 0.75,
			0.75,
			Math.max(1, Math.round(boxW) - 1.5),
			h - 1.5
		);

		// Playhead line
		const playheadX = (currentMs / totalMs) * width;
		if (playheadX >= 0 && playheadX <= width) {
			const px = crispX(playheadX);
			ctx.strokeStyle = '#f59e0b';
			ctx.lineWidth = 1.5;
			ctx.beginPath();
			ctx.moveTo(px, 0);
			ctx.lineTo(px, h);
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

		const observer = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const w = Math.round(entry.contentRect.width);
				if (w !== containerWidth) {
					containerWidth = w;
				}
			}
		});
		observer.observe(containerEl);

		return () => {
			observer.disconnect();
		};
	});

	$effect(() => {
		// Read all reactive dependencies synchronously so Svelte 5 tracks them.
		void canvasEl;
		void containerWidth;
		void height;
		void peaks;
		void vocalsPeaks;
		void durationMs;
		void scale.scrollLeftMs;
		void scale.msPerPx;
		void scale.viewportWidthPx;
		void lines;
		void selectedLineIds;
		void vadSegments;
		void currentMs;
		void loopRange;
		void loopEnabled;
		void isDragging;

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

	function pointerXToMs(clientX: number, totalMs: number): { x: number; ms: number } {
		if (!containerEl || containerWidth <= 0) return { x: 0, ms: 0 };
		const rect = containerEl.getBoundingClientRect();
		const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
		return { x, ms: (x / rect.width) * totalMs };
	}

	function handlePointerDown(e: PointerEvent): void {
		if (e.button !== 0 || !containerEl || containerWidth <= 0) return;
		e.preventDefault();

		const totalMs = computeTotalDurationMs();
		const { x, ms } = pointerXToMs(e.clientX, totalMs);
		const box = getViewportBox(containerWidth, totalMs);
		const visDur = visibleDurationMs();

		isDragging = true;
		containerEl.setPointerCapture(e.pointerId);

		if (x >= box.visualLeft && x <= box.visualRight) {
			// Grabbed inside viewport frame: preserve relative grab offset.
			dragOffsetMs = ms - scale.scrollLeftMs;
		} else {
			// Clicked outside frame: jump so clicked time is centered, then allow smooth drag.
			dragOffsetMs = visDur / 2;
			onScrollChange?.(clampScrollMs(ms - dragOffsetMs, totalMs));
		}
	}

	function handlePointerMove(e: PointerEvent): void {
		if (!isDragging || !containerEl || containerWidth <= 0) return;
		const totalMs = computeTotalDurationMs();
		const { ms } = pointerXToMs(e.clientX, totalMs);
		onScrollChange?.(clampScrollMs(ms - dragOffsetMs, totalMs));
	}

	function handlePointerUp(e: PointerEvent): void {
		if (!isDragging) return;
		isDragging = false;
		if (containerEl?.hasPointerCapture(e.pointerId)) {
			containerEl.releasePointerCapture(e.pointerId);
		}
	}

	function handleKeyDown(e: KeyboardEvent): void {
		if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
		e.preventDefault();
		const totalMs = computeTotalDurationMs();
		const stepMs = visibleDurationMs() * (e.shiftKey ? 0.5 : 0.15);
		const delta = e.key === 'ArrowRight' ? stepMs : -stepMs;
		onScrollChange?.(clampScrollMs(scale.scrollLeftMs + delta, totalMs));
	}
</script>

<div
	bind:this={containerEl}
	role="slider"
	tabindex="0"
	aria-label="Timeline minimap navigation"
	aria-valuemin={0}
	aria-valuemax={Math.round(computeTotalDurationMs())}
	aria-valuenow={Math.round(scale.scrollLeftMs)}
	class="relative w-full touch-none select-none overflow-hidden border-b border-slate-800 bg-slate-950 focus:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400/70 {isDragging
		? 'cursor-grabbing'
		: 'cursor-pointer'} {className}"
	style:height="{height}px"
	onpointerdown={handlePointerDown}
	onpointermove={handlePointerMove}
	onpointerup={handlePointerUp}
	onpointercancel={handlePointerUp}
	onkeydown={handleKeyDown}
>
	<canvas bind:this={canvasEl} class="block h-full w-full"></canvas>
</div>
