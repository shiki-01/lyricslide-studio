<script lang="ts">
	import type { LoopRange } from '$lib/audio/audioEngine';
	import { crispX, syncCanvasDpr } from '$lib/timeline/canvasUtils';
	import {
		computeBpmGridLines,
		computeRulerTicks,
		msToPx,
		pxToMs,
		type TimeScaleParams
	} from '$lib/timeline/timeScale';
	import type { BpmGridSettings } from '$lib/types/lyrics';

	export interface TimelineRulerProps {
		/** Single source of truth coordinate scale. */
		scale: TimeScaleParams;
		/** Current playhead position in ms. */
		currentMs: number;
		/** Optional total duration in ms (used to clamp upper seek bound when > 0). */
		durationMs?: number;
		/** Optional BPM grid settings for bar number labels & notches. */
		bpmGrid?: BpmGridSettings;
		/** Display bar numbers when BPM grid is enabled (default true). */
		showBarNumbers?: boolean;
		/** Active loop range. */
		loopRange?: LoopRange | null;
		/** Whether loop range is active/highlighted. */
		loopEnabled?: boolean;
		/** Real-time seek callback triggered on click & drag scrubbing. */
		onSeek?: (ms: number) => void;
		/** Optional callback when scrubbing starts. */
		onScrubStart?: () => void;
		/** Optional callback when scrubbing ends. */
		onScrubEnd?: () => void;
		/** Ruler height in CSS px (default 32). */
		height?: number;
		/** Optional extra CSS classes. */
		class?: string;
	}

	let {
		scale,
		currentMs,
		durationMs = 0,
		bpmGrid,
		showBarNumbers = true,
		loopRange = null,
		loopEnabled = false,
		onSeek,
		onScrubStart,
		onScrubEnd,
		height = 32,
		class: className = ''
	}: TimelineRulerProps = $props();

	let containerEl: HTMLDivElement | undefined = $state();
	let canvasEl: HTMLCanvasElement | undefined = $state();
	let containerWidth = $state(0);
	let isScrubbing = $state(false);
	let rafId: number | null = null;

	function getDrawScale(): TimeScaleParams {
		return {
			scrollLeftMs: scale.scrollLeftMs,
			msPerPx: scale.msPerPx,
			viewportWidthPx: containerWidth > 0 ? containerWidth : scale.viewportWidthPx
		};
	}

	function clampSeekMs(rawMs: number): number {
		const nonNeg = Math.max(0, rawMs);
		if (durationMs > 0) {
			return Math.min(durationMs, nonNeg);
		}
		return nonNeg;
	}

	function draw(): void {
		if (!canvasEl || containerWidth <= 0 || height <= 0) return;
		const surface = syncCanvasDpr(canvasEl, containerWidth, height);
		if (!surface) return;

		const { ctx, width, height: h } = surface;
		const drawScale = getDrawScale();

		// Background
		ctx.fillStyle = '#0b0f17';
		ctx.fillRect(0, 0, width, h);

		// Active loop range highlight bar along the top edge
		if (loopEnabled && loopRange && loopRange.endMs > loopRange.startMs) {
			const x1 = msToPx(loopRange.startMs, drawScale);
			const x2 = msToPx(loopRange.endMs, drawScale);
			if (x2 >= 0 && x1 <= width) {
				const clampedX1 = Math.max(0, x1);
				const clampedX2 = Math.min(width, x2);
				const barW = Math.max(1, clampedX2 - clampedX1);

				ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
				ctx.fillRect(clampedX1, 0, barW, h);

				ctx.fillStyle = '#f59e0b';
				ctx.fillRect(clampedX1, 0, barW, 4);

				// Crisp loop boundary markers
				ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
				ctx.lineWidth = 1;
				ctx.beginPath();
				if (x1 >= 0 && x1 <= width) {
					const cx1 = crispX(x1);
					ctx.moveTo(cx1, 0);
					ctx.lineTo(cx1, h);
				}
				if (x2 >= 0 && x2 <= width) {
					const cx2 = crispX(x2);
					ctx.moveTo(cx2, 0);
					ctx.lineTo(cx2, h);
				}
				ctx.stroke();
			}
		}

		// Optional BPM grid bar notches & bar numbers (aligned 1:1 with WaveformCanvas)
		if (bpmGrid?.enabled) {
			const bpmLines = computeBpmGridLines(drawScale, bpmGrid);
			const minBarLabelGapPx = 28;
			let lastBarLabelX = -Infinity;

			ctx.strokeStyle = 'rgba(245, 158, 11, 0.30)';
			ctx.lineWidth = 1;
			ctx.beginPath();
			for (const line of bpmLines) {
				if (!line.isBeat) continue;
				const x = crispX(line.px);
				const notchH = line.isBar ? 8 : 4;
				ctx.moveTo(x, h - notchH);
				ctx.lineTo(x, h);
			}
			ctx.stroke();

			if (showBarNumbers) {
				ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
				ctx.fillStyle = 'rgba(245, 158, 11, 0.88)';
				ctx.textAlign = 'left';
				ctx.textBaseline = 'top';
				for (const line of bpmLines) {
					if (!line.isBar || line.barNumber === undefined) continue;
					if (line.px < -16 || line.px > width) continue;
					if (line.px - lastBarLabelX < minBarLabelGapPx) continue;
					ctx.fillText(`${line.barNumber}`, line.px + 3, 5);
					lastBarLabelX = line.px;
				}
			}
		}

		// Time ruler ticks (minor + major)
		const ticks = computeRulerTicks(drawScale);
		ctx.lineWidth = 1;

		// Minor ticks
		ctx.strokeStyle = 'rgba(148, 163, 184, 0.30)';
		ctx.beginPath();
		for (const tick of ticks) {
			if (tick.major) continue;
			const x = crispX(tick.px);
			ctx.moveTo(x, h - 5);
			ctx.lineTo(x, h);
		}
		ctx.stroke();

		// Major ticks
		ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
		ctx.beginPath();
		for (const tick of ticks) {
			if (!tick.major) continue;
			const x = crispX(tick.px);
			ctx.moveTo(x, h - 11);
			ctx.lineTo(x, h);
		}
		ctx.stroke();

		// Major tick time labels
		ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
		ctx.fillStyle = '#cbd5e1';
		ctx.textAlign = 'left';
		ctx.textBaseline = 'bottom';
		const labelY = bpmGrid?.enabled && showBarNumbers ? h - 8 : h - 13;
		for (const tick of ticks) {
			if (!tick.major || !tick.label) continue;
			if (tick.px < -40 || tick.px > width - 8) continue;
			ctx.fillText(tick.label, tick.px + 4, labelY);
		}

		// Bottom hairline border
		ctx.strokeStyle = '#1e293b';
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(0, h - 0.5);
		ctx.lineTo(width, h - 0.5);
		ctx.stroke();

		// Playhead triangle marker
		const playheadPx = msToPx(currentMs, drawScale);
		if (playheadPx >= -12 && playheadPx <= width + 12) {
			const cx = crispX(playheadPx);
			const halfW = 6;
			const headTop = h - 13;
			const headMid = h - 7;

			// Vertical stem joining seamlessly into WaveformCanvas playhead
			ctx.strokeStyle = '#22d3ee';
			ctx.lineWidth = 1.5;
			ctx.beginPath();
			ctx.moveTo(cx, headMid);
			ctx.lineTo(cx, h);
			ctx.stroke();

			// Crisp cyan inverted pentagon/triangle marker
			ctx.fillStyle = '#22d3ee';
			ctx.beginPath();
			ctx.moveTo(cx - halfW, headTop);
			ctx.lineTo(cx + halfW, headTop);
			ctx.lineTo(cx + halfW, headMid);
			ctx.lineTo(cx, h - 1);
			ctx.lineTo(cx - halfW, headMid);
			ctx.closePath();
			ctx.fill();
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
		// Synchronously read all reactive props so Svelte 5 tracks every dependency.
		void canvasEl;
		void containerWidth;
		void height;
		void scale.scrollLeftMs;
		void scale.msPerPx;
		void scale.viewportWidthPx;
		void currentMs;
		void bpmGrid?.enabled;
		void bpmGrid?.bpm;
		void bpmGrid?.offsetMs;
		void bpmGrid?.beatsPerBar;
		void bpmGrid?.subdivision;
		void showBarNumbers;
		void loopRange;
		void loopEnabled;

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

	function seekFromClientX(clientX: number): void {
		if (!containerEl) return;
		const rect = containerEl.getBoundingClientRect();
		const localX = clientX - rect.left;
		const ms = pxToMs(localX, getDrawScale());
		onSeek?.(clampSeekMs(ms));
	}

	function handlePointerDown(e: PointerEvent): void {
		if (e.button !== 0 || !containerEl) return;
		e.preventDefault();
		isScrubbing = true;
		containerEl.setPointerCapture(e.pointerId);
		onScrubStart?.();
		seekFromClientX(e.clientX);
	}

	function handlePointerMove(e: PointerEvent): void {
		if (!isScrubbing) return;
		seekFromClientX(e.clientX);
	}

	function handlePointerUp(e: PointerEvent): void {
		if (!isScrubbing) return;
		isScrubbing = false;
		if (containerEl?.hasPointerCapture(e.pointerId)) {
			containerEl.releasePointerCapture(e.pointerId);
		}
		onScrubEnd?.();
	}

	function handleKeyDown(e: KeyboardEvent): void {
		if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
		e.preventDefault();
		const stepMs = e.shiftKey ? 1000 : 100;
		const delta = e.key === 'ArrowRight' ? stepMs : -stepMs;
		onSeek?.(clampSeekMs(currentMs + delta));
	}
</script>

<div
	bind:this={containerEl}
	role="slider"
	tabindex="0"
	aria-label="Timeline ruler scrubber"
	aria-valuemin={0}
	aria-valuemax={Math.round(durationMs > 0 ? durationMs : Math.max(currentMs, 1000))}
	aria-valuenow={Math.round(currentMs)}
	class="relative w-full touch-none select-none overflow-hidden bg-slate-950 focus:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400/70 {isScrubbing
		? 'cursor-grabbing'
		: 'cursor-ew-resize'} {className}"
	style:height="{height}px"
	onpointerdown={handlePointerDown}
	onpointermove={handlePointerMove}
	onpointerup={handlePointerUp}
	onpointercancel={handlePointerUp}
	onkeydown={handleKeyDown}
>
	<canvas bind:this={canvasEl} class="block h-full w-full"></canvas>
</div>
