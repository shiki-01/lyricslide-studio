<script lang="ts">
	import ClipTrack from '$lib/components/timeline/ClipTrack.svelte';
	import Minimap from '$lib/components/timeline/Minimap.svelte';
	import TimelineRuler from '$lib/components/timeline/TimelineRuler.svelte';
	import TimelineToolbar from '$lib/components/timeline/TimelineToolbar.svelte';
	import WaveformCanvas, {
		type WaveformDisplayMode
	} from '$lib/components/timeline/WaveformCanvas.svelte';
	import { validateLines } from '$lib/formats/validator';
	import { playbackStore } from '$lib/stores/playbackStore.svelte';
	import { projectStore, type SelectionMode } from '$lib/stores/projectStore.svelte';
	import {
		DEFAULT_BPM_GRID,
		MAX_MS_PER_PX,
		MIN_MS_PER_PX,
		timelineStore,
		type AutoFollowMode
	} from '$lib/stores/timelineStore.svelte';
	import { resolveClipEndMs } from '$lib/timeline/clipLayout';
	import { msToPx, type TimeScaleParams } from '$lib/timeline/timeScale';
	import type { BpmGridSettings, StudioLyricsLine } from '$lib/types/lyrics';

	export interface TimelinePanelProps {
		/** Waveform canvas height in CSS px (default 128). */
		waveformHeight?: number;
		/** Clip track height in CSS px (default 104). */
		clipTrackHeight?: number;
		/** Minimap height in CSS px (default 44). */
		minimapHeight?: number;
		/** Optional extra CSS classes. */
		class?: string;
	}

	let {
		waveformHeight = 128,
		clipTrackHeight = 104,
		minimapHeight = 44,
		class: className = ''
	}: TimelinePanelProps = $props();

	let trackStackEl: HTMLDivElement | undefined = $state();
	let waveformMode = $state<WaveformDisplayMode>('original');
	let showVad = $state(true);
	let isScrubbing = $state(false);
	let lastSyncedProjectId = $state<string | null>(null);

	let hasVocals = $derived(
		playbackStore.hasVocalsAudio || playbackStore.vocalsPeaks !== null
	);

	let effectiveDurationMs = $derived.by(() => {
		let maxMs = Math.max(
			playbackStore.durationMs || 0,
			projectStore.project?.durationMs ?? 0,
			playbackStore.originalPeaks?.durationMs ?? 0,
			playbackStore.vocalsPeaks?.durationMs ?? 0
		);
		const lines = projectStore.lines;
		if (lines.length > 0) {
			const last = lines[lines.length - 1];
			const lastEnd = last.endTimestamp ?? last.timestamp + 4000;
			if (lastEnd > maxMs) maxMs = lastEnd;
		}
		return maxMs;
	});

	let scale = $derived<TimeScaleParams>({
		scrollLeftMs: timelineStore.scrollLeftMs,
		msPerPx: timelineStore.msPerPx,
		viewportWidthPx: timelineStore.viewportWidthPx
	});

	let validationIssues = $derived(validateLines(projectStore.lines));

	let hasLoopTarget = $derived(
		projectStore.selectedLines.length > 0 || projectStore.activeLine !== null
	);

	let playheadPx = $derived(msToPx(playbackStore.currentMs, scale));

	// Reset waveformMode back to 'original' if vocals disappear
	$effect(() => {
		if (!hasVocals && waveformMode !== 'original') {
			waveformMode = 'original';
		}
	});

	// Sync project BPM grid into timelineStore when switching projects
	$effect(() => {
		const proj = projectStore.project;
		const projId = proj?.id ?? null;
		if (projId !== lastSyncedProjectId) {
			lastSyncedProjectId = projId;
			if (proj?.bpmGrid) {
				timelineStore.setBpmGrid(proj.bpmGrid);
			} else {
				timelineStore.setBpmGrid({ ...DEFAULT_BPM_GRID });
			}
		}
	});

	// Observe synchronized track viewport width and reflect to timelineStore
	$effect(() => {
		if (!trackStackEl) return;
		const initialWidth = trackStackEl.clientWidth;
		if (initialWidth > 0) {
			timelineStore.setViewportWidthPx(initialWidth);
		}

		const observer = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const w = Math.round(entry.contentRect.width);
				if (w > 0 && w !== timelineStore.viewportWidthPx) {
					timelineStore.setViewportWidthPx(w);
				}
			}
		});
		observer.observe(trackStackEl);

		return () => {
			observer.disconnect();
		};
	});

	// Auto-follow playhead while playing
	$effect(() => {
		const currentMs = playbackStore.currentMs;
		const playing = playbackStore.isPlaying;
		const dur = effectiveDurationMs;
		if (playing && !isScrubbing) {
			timelineStore.followPlayhead(currentMs, dur > 0 ? dur : undefined);
		}
	});

	function handleWheelScroll(deltaMs: number): void {
		timelineStore.setScrollLeftMs(
			timelineStore.scrollLeftMs + deltaMs,
			effectiveDurationMs > 0 ? effectiveDurationMs : undefined
		);
	}

	function handleWheelZoom(factor: number, anchorPx: number): void {
		timelineStore.zoomBy(factor, anchorPx);
	}

	function handleScrollChange(nextScrollLeftMs: number): void {
		timelineStore.setScrollLeftMs(
			nextScrollLeftMs,
			effectiveDurationMs > 0 ? effectiveDurationMs : undefined
		);
	}

	function handleWaveformModeChange(mode: WaveformDisplayMode): void {
		if (mode !== 'original' && !hasVocals) return;
		waveformMode = mode;
		if (mode === 'vocals' && playbackStore.hasVocalsAudio) {
			playbackStore.setAudioSource('vocals');
		} else if (mode === 'original' && playbackStore.hasOriginalAudio) {
			playbackStore.setAudioSource('original');
		}
	}

	function handleBpmGridChange(patch: Partial<BpmGridSettings>): void {
		timelineStore.setBpmGrid(patch);
		if (projectStore.project) {
			projectStore.updateProjectMeta({ bpmGrid: { ...timelineStore.bpmGrid } });
		}
	}

	function handleTapTempo(): number | null {
		const bpm = timelineStore.tapTempo();
		if (bpm !== null && projectStore.project) {
			projectStore.updateProjectMeta({ bpmGrid: { ...timelineStore.bpmGrid } });
		}
		return bpm;
	}

	function handleResetBpmGrid(): void {
		timelineStore.resetBpmGrid();
		if (projectStore.project) {
			projectStore.updateProjectMeta({ bpmGrid: { ...timelineStore.bpmGrid } });
		}
	}

	export function toggleSelectedLineLoop(): void {
		if (playbackStore.loopEnabled) {
			playbackStore.setLoopEnabled(false);
			return;
		}

		const targets =
			projectStore.selectedLines.length > 0
				? projectStore.selectedLines
				: projectStore.activeLine
					? [projectStore.activeLine]
					: [];

		if (targets.length === 0) return;

		const allLines = projectStore.lines;
		const startMs = Math.min(...targets.map((l) => l.timestamp));
		let endMs = startMs;

		for (const line of targets) {
			const idx = allLines.findIndex((candidate) => candidate.id === line.id);
			const nextLine = idx >= 0 && idx + 1 < allLines.length ? allLines[idx + 1] : null;
			const resolvedEnd = resolveClipEndMs(line, nextLine, effectiveDurationMs);
			if (resolvedEnd > endMs) endMs = resolvedEnd;
		}

		if (endMs <= startMs) {
			endMs = startMs + 2000;
		}

		playbackStore.setLineLoop(startMs, endMs, 300, true);
		playbackStore.seek(Math.max(0, startMs - 300));
	}

	function handleFitAll(): void {
		const vp = timelineStore.viewportWidthPx;
		if (vp <= 0) return;
		const dur = effectiveDurationMs > 0 ? effectiveDurationMs : 60_000;
		const nextMsPerPx = Math.max(MIN_MS_PER_PX, Math.min(MAX_MS_PER_PX, (dur * 1.04) / vp));
		timelineStore.setMsPerPx(nextMsPerPx);
		timelineStore.setScrollLeftMs(0);
	}

	function handleSelectLine(lineId: string, mode: SelectionMode): void {
		projectStore.selectLine(lineId, mode);
	}

	function handleSelectLines(lineIds: Set<string>): void {
		projectStore.selectLines(lineIds);
	}

	function handleClearSelection(): void {
		projectStore.clearSelection();
	}

	function handleBeginTransaction(): void {
		projectStore.beginEditTransaction();
	}

	function handlePreviewLines(nextLines: StudioLyricsLine[]): void {
		if (projectStore.project) {
			projectStore.project.lines = nextLines;
		}
	}

	function handleCommitTransaction(label: string): void {
		projectStore.commitEditTransaction(label);
	}

	function handleCancelTransaction(): void {
		projectStore.cancelEditTransaction();
	}

	function handleUpdateLineText(lineId: string, text: string): void {
		projectStore.updateLineText(lineId, text);
	}

	function handleAddLineAt(timestampMs: number): string | null {
		return projectStore.addLine({ timestamp: timestampMs, text: '' }, 'Add line on timeline');
	}
</script>

<section
	aria-label="Synchronized audio and lyrics timeline"
	class="flex flex-col overflow-hidden rounded-lg border border-slate-800 bg-[#0b0f17] {className}"
>
	<!-- Toolbar -->
	<TimelineToolbar
		isPlaying={playbackStore.isPlaying}
		currentMs={playbackStore.currentMs}
		durationMs={effectiveDurationMs}
		hasAudio={playbackStore.hasAudio}
		playbackRate={playbackStore.playbackRate}
		volume={playbackStore.volume}
		loopEnabled={playbackStore.loopEnabled}
		{hasLoopTarget}
		{waveformMode}
		{hasVocals}
		{showVad}
		hasVad={projectStore.vadSegments.length > 0}
		snapEnabled={timelineStore.snapEnabled}
		autoFollow={timelineStore.autoFollow}
		bpmGrid={timelineStore.bpmGrid}
		msPerPx={timelineStore.msPerPx}
		canUndo={projectStore.canUndo}
		canRedo={projectStore.canRedo}
		undoLabel={projectStore.undoLabel}
		redoLabel={projectStore.redoLabel}
		onTogglePlay={() => void playbackStore.togglePlay()}
		onSeek={(ms) => playbackStore.seek(ms)}
		onSeekRelative={(delta) => playbackStore.seekRelative(delta)}
		onToggleLoop={toggleSelectedLineLoop}
		onPlaybackRateChange={(rate) => playbackStore.setPlaybackRate(rate)}
		onVolumeChange={(v) => playbackStore.setVolume(v)}
		onWaveformModeChange={handleWaveformModeChange}
		onToggleVad={() => (showVad = !showVad)}
		onToggleSnap={() => timelineStore.setSnapEnabled(!timelineStore.snapEnabled)}
		onAutoFollowChange={(mode: AutoFollowMode) => timelineStore.setAutoFollow(mode)}
		onBpmGridChange={handleBpmGridChange}
		onTapTempo={handleTapTempo}
		onResetBpmGrid={handleResetBpmGrid}
		onZoomIn={() => timelineStore.zoomBy(0.75, timelineStore.viewportWidthPx / 2)}
		onZoomOut={() => timelineStore.zoomBy(1.33, timelineStore.viewportWidthPx / 2)}
		onZoomChange={(nextMsPerPx) =>
			timelineStore.setMsPerPx(nextMsPerPx, timelineStore.viewportWidthPx / 2)}
		onFitAll={handleFitAll}
		onUndo={() => projectStore.undo()}
		onRedo={() => projectStore.redo()}
	/>

	<!-- Minimap overview -->
	<Minimap
		peaks={playbackStore.originalPeaks}
		vocalsPeaks={playbackStore.vocalsPeaks}
		durationMs={effectiveDurationMs}
		{scale}
		lines={projectStore.lines}
		selectedLineIds={projectStore.selectedLineIds}
		vadSegments={showVad ? projectStore.vadSegments : []}
		currentMs={playbackStore.currentMs}
		loopRange={playbackStore.loopRange}
		loopEnabled={playbackStore.loopEnabled}
		height={minimapHeight}
		onScrollChange={handleScrollChange}
	/>

	<!-- Synchronized multi-layer track viewport (Ruler + Waveform + ClipTrack + continuous playhead) -->
	<div bind:this={trackStackEl} class="relative flex flex-col overflow-hidden">
		<TimelineRuler
			{scale}
			currentMs={playbackStore.currentMs}
			durationMs={effectiveDurationMs}
			bpmGrid={timelineStore.bpmGrid}
			loopRange={playbackStore.loopRange}
			loopEnabled={playbackStore.loopEnabled}
			onSeek={(ms) => playbackStore.seek(ms)}
			onScrubStart={() => (isScrubbing = true)}
			onScrubEnd={() => (isScrubbing = false)}
		/>

		<div class="relative w-full" style:height="{waveformHeight}px">
			<WaveformCanvas
				{scale}
				originalPeaks={playbackStore.originalPeaks}
				vocalsPeaks={playbackStore.vocalsPeaks}
				{waveformMode}
				vadSegments={projectStore.vadSegments}
				{showVad}
				bpmGrid={timelineStore.bpmGrid}
				loopRange={playbackStore.loopRange}
				loopEnabled={playbackStore.loopEnabled}
				currentMs={playbackStore.currentMs}
				onWheelScroll={handleWheelScroll}
				onWheelZoom={handleWheelZoom}
			/>
		</div>

		<ClipTrack
			{scale}
			lines={projectStore.lines}
			selectedLineIds={projectStore.selectedLineIds}
			activeLineId={projectStore.activeLineId}
			durationMs={effectiveDurationMs}
			currentMs={playbackStore.currentMs}
			vadSegments={showVad ? projectStore.vadSegments : []}
			bpmGrid={timelineStore.bpmGrid}
			snapEnabled={timelineStore.snapEnabled}
			{validationIssues}
			height={clipTrackHeight}
			onSelectLine={handleSelectLine}
			onSelectLines={handleSelectLines}
			onClearSelection={handleClearSelection}
			onBeginTransaction={handleBeginTransaction}
			onPreviewLines={handlePreviewLines}
			onCommitTransaction={handleCommitTransaction}
			onCancelTransaction={handleCancelTransaction}
			onUpdateLineText={handleUpdateLineText}
			onAddLineAt={handleAddLineAt}
			onWheelScroll={handleWheelScroll}
			onWheelZoom={handleWheelZoom}
		/>

		<!-- Continuous full-height playhead line piercing Ruler + Waveform + ClipTrack -->
		{#if playheadPx >= -2 && playheadPx <= timelineStore.viewportWidthPx + 2}
			<div
				aria-hidden="true"
				class="pointer-events-none absolute inset-y-0 z-40 w-[1.5px] -translate-x-1/2 bg-cyan-400/90 shadow-[0_0_8px_rgba(34,211,238,0.55)]"
				style:left="{playheadPx}px"
			></div>
		{/if}
	</div>
</section>
