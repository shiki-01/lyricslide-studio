<script lang="ts">
	import {
		Activity,
		AudioWaveform,
		Crosshair,
		FastForward,
		Grid3x3,
		Hand,
		Layers,
		Magnet,
		Maximize2,
		Mic,
		Pause,
		Play,
		Redo2,
		Repeat,
		Rewind,
		RotateCcw,
		SkipBack,
		Undo2,
		Volume2,
		VolumeX,
		ZoomIn,
		ZoomOut
	} from '@lucide/svelte';
	import type { WaveformDisplayMode } from '$lib/components/timeline/WaveformCanvas.svelte';
	import { formatMsToTimestamp } from '$lib/formats/timestamp';
	import {
		MAX_BPM,
		MAX_MS_PER_PX,
		MIN_BPM,
		MIN_MS_PER_PX,
		type AutoFollowMode
	} from '$lib/stores/timelineStore.svelte';
	import type { BpmGridSettings } from '$lib/types/lyrics';

	export interface TimelineToolbarProps {
		isPlaying: boolean;
		currentMs: number;
		durationMs: number;
		hasAudio?: boolean;
		playbackRate: number;
		volume: number;
		loopEnabled: boolean;
		hasLoopTarget?: boolean;
		waveformMode: WaveformDisplayMode;
		hasVocals?: boolean;
		showVad: boolean;
		hasVad?: boolean;
		snapEnabled: boolean;
		autoFollow: AutoFollowMode;
		bpmGrid: BpmGridSettings;
		msPerPx: number;
		canUndo: boolean;
		canRedo: boolean;
		undoLabel?: string | null;
		redoLabel?: string | null;
		onTogglePlay?: () => void;
		onSeek?: (ms: number) => void;
		onSeekRelative?: (deltaMs: number) => void;
		onToggleLoop?: () => void;
		onPlaybackRateChange?: (rate: number) => void;
		onVolumeChange?: (volume: number) => void;
		onWaveformModeChange?: (mode: WaveformDisplayMode) => void;
		onToggleVad?: () => void;
		onToggleSnap?: () => void;
		onAutoFollowChange?: (mode: AutoFollowMode) => void;
		onBpmGridChange?: (patch: Partial<BpmGridSettings>) => void;
		onTapTempo?: () => number | null;
		onResetBpmGrid?: () => void;
		onZoomIn?: () => void;
		onZoomOut?: () => void;
		onZoomChange?: (msPerPx: number) => void;
		onFitAll?: () => void;
		onUndo?: () => void;
		onRedo?: () => void;
		class?: string;
	}

	const PLAYBACK_RATES = [0.5, 0.75, 1.0, 1.25, 1.5] as const;
	const BEATS_PER_BAR_OPTIONS = [2, 3, 4, 5, 6, 7, 8] as const;
	const SUBDIVISION_OPTIONS: readonly { value: 1 | 2 | 4; label: string }[] = [
		{ value: 1, label: '1/4' },
		{ value: 2, label: '1/8' },
		{ value: 4, label: '1/16' }
	];

	let {
		isPlaying,
		currentMs,
		durationMs,
		hasAudio = false,
		playbackRate,
		volume,
		loopEnabled,
		hasLoopTarget = false,
		waveformMode,
		hasVocals = false,
		showVad,
		hasVad = false,
		snapEnabled,
		autoFollow,
		bpmGrid,
		msPerPx,
		canUndo,
		canRedo,
		undoLabel = null,
		redoLabel = null,
		onTogglePlay,
		onSeek,
		onSeekRelative,
		onToggleLoop,
		onPlaybackRateChange,
		onVolumeChange,
		onWaveformModeChange,
		onToggleVad,
		onToggleSnap,
		onAutoFollowChange,
		onBpmGridChange,
		onTapTempo,
		onResetBpmGrid,
		onZoomIn,
		onZoomOut,
		onZoomChange,
		onFitAll,
		onUndo,
		onRedo,
		class: className = ''
	}: TimelineToolbarProps = $props();

	let bpmPopoverOpen = $state(false);
	let lastNonZeroVolume = $state(1.0);
	let tapFeedbackCount = $state(0);
	let bpmPopoverWrapper: HTMLDivElement | undefined = $state();

	// Logarithmic zoom slider: 0 = zoomed out (MAX_MS_PER_PX), 100 = zoomed in (MIN_MS_PER_PX)
	const LOG_MIN = Math.log(MIN_MS_PER_PX);
	const LOG_MAX = Math.log(MAX_MS_PER_PX);

	let zoomSliderValue = $derived.by(() => {
		const clamped = Math.max(MIN_MS_PER_PX, Math.min(MAX_MS_PER_PX, msPerPx));
		const t = (LOG_MAX - Math.log(clamped)) / (LOG_MAX - LOG_MIN);
		return Math.round(t * 100);
	});

	function handleZoomSliderInput(e: Event): void {
		const target = e.currentTarget as HTMLInputElement;
		const t = Number(target.value) / 100;
		const nextMsPerPx = Math.exp(LOG_MAX - t * (LOG_MAX - LOG_MIN));
		onZoomChange?.(nextMsPerPx);
	}

	function handleMuteToggle(): void {
		if (volume > 0) {
			lastNonZeroVolume = volume;
			onVolumeChange?.(0);
		} else {
			onVolumeChange?.(lastNonZeroVolume > 0 ? lastNonZeroVolume : 1.0);
		}
	}

	function handleTapClick(): void {
		tapFeedbackCount += 1;
		onTapTempo?.();
	}

	function handleWindowPointerDown(e: PointerEvent): void {
		if (!bpmPopoverOpen) return;
		const target = e.target as Node | null;
		if (bpmPopoverWrapper && target && !bpmPopoverWrapper.contains(target)) {
			bpmPopoverOpen = false;
		}
	}

	function handleWindowKeyDown(e: KeyboardEvent): void {
		if (e.key === 'Escape' && bpmPopoverOpen) {
			bpmPopoverOpen = false;
		}
	}
</script>

<svelte:window onpointerdown={handleWindowPointerDown} onkeydown={handleWindowKeyDown} />

<div
	class="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-slate-800 bg-[#111520] px-2.5 py-1.5 text-xs text-slate-200 select-none {className}"
>
	<!-- Transport controls -->
	<div class="flex items-center gap-0.5 rounded-md border border-slate-800 bg-slate-950/70 p-0.5">
		<button
			type="button"
			class="rounded p-1.5 text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:opacity-40"
			title="Jump to start (Home)"
			aria-label="Jump to start"
			onclick={() => onSeek?.(0)}
		>
			<SkipBack class="h-3.5 w-3.5" />
		</button>
		<button
			type="button"
			class="rounded px-1.5 py-1 font-mono text-[11px] text-slate-300 transition hover:bg-slate-800 hover:text-white"
			title="Back 5 seconds"
			onclick={() => onSeekRelative?.(-5000)}
		>
			-5s
		</button>
		<button
			type="button"
			class="inline-flex items-center gap-0.5 rounded px-1.5 py-1 font-mono text-[11px] text-slate-300 transition hover:bg-slate-800 hover:text-white"
			title="Back 1 second"
			onclick={() => onSeekRelative?.(-1000)}
		>
			<Rewind class="h-3 w-3" />
			-1s
		</button>
		<button
			type="button"
			class="mx-0.5 inline-flex h-7 w-8 items-center justify-center rounded transition {isPlaying
				? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
				: 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'} disabled:opacity-40"
			title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
			aria-label={isPlaying ? 'Pause' : 'Play'}
			disabled={!hasAudio}
			onclick={() => onTogglePlay?.()}
		>
			{#if isPlaying}
				<Pause class="h-3.5 w-3.5 fill-current" />
			{:else}
				<Play class="h-3.5 w-3.5 fill-current" />
			{/if}
		</button>
		<button
			type="button"
			class="inline-flex items-center gap-0.5 rounded px-1.5 py-1 font-mono text-[11px] text-slate-300 transition hover:bg-slate-800 hover:text-white"
			title="Forward 1 second"
			onclick={() => onSeekRelative?.(1000)}
		>
			+1s
			<FastForward class="h-3 w-3" />
		</button>
		<button
			type="button"
			class="rounded px-1.5 py-1 font-mono text-[11px] text-slate-300 transition hover:bg-slate-800 hover:text-white"
			title="Forward 5 seconds"
			onclick={() => onSeekRelative?.(5000)}
		>
			+5s
		</button>
	</div>

	<!-- Time readout -->
	<div
		class="flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 font-mono text-[11px] tabular-nums"
		title="Current time / Total duration"
	>
		<span class="text-cyan-300">{formatMsToTimestamp(currentMs)}</span>
		<span class="text-slate-600">/</span>
		<span class="text-slate-400">{formatMsToTimestamp(durationMs)}</span>
	</div>

	<!-- Loop, Speed, Volume -->
	<div class="flex items-center gap-1.5">
		<button
			type="button"
			class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition {loopEnabled
				? 'border-amber-500/80 bg-amber-500/20 text-amber-300'
				: 'border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700 hover:text-white'} disabled:opacity-40"
			title="Toggle selected line loop (R)"
			aria-pressed={loopEnabled}
			disabled={!hasLoopTarget && !loopEnabled}
			onclick={() => onToggleLoop?.()}
		>
			<Repeat class="h-3.5 w-3.5" />
			<span>Loop</span>
			<kbd class="rounded bg-slate-800/80 px-1 font-mono text-[9px] text-slate-400">R</kbd>
		</button>

		<label class="inline-flex items-center gap-1" title="Playback speed">
			<span class="sr-only">Playback rate</span>
			<select
				aria-label="Playback speed"
				class="rounded-md border border-slate-800 bg-slate-950 px-1.5 py-1 font-mono text-[11px] text-slate-200 focus:border-cyan-500 focus:outline-none"
				value={String(playbackRate)}
				onchange={(e) => onPlaybackRateChange?.(Number(e.currentTarget.value))}
			>
				{#each PLAYBACK_RATES as rate (rate)}
					<option value={String(rate)}>{rate.toFixed(rate === 1 ? 1 : 2).replace(/0$/, '')}x</option>
				{/each}
			</select>
		</label>

		<div class="flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-1.5 py-1">
			<button
				type="button"
				class="text-slate-300 hover:text-white"
				title={volume === 0 ? 'Unmute' : 'Mute'}
				aria-label={volume === 0 ? 'Unmute' : 'Mute'}
				onclick={handleMuteToggle}
			>
				{#if volume === 0}
					<VolumeX class="h-3.5 w-3.5 text-slate-500" />
				{:else}
					<Volume2 class="h-3.5 w-3.5" />
				{/if}
			</button>
			<input
				type="range"
				min="0"
				max="1"
				step="0.02"
				aria-label="Volume"
				class="h-1 w-14 cursor-pointer accent-cyan-400"
				value={volume}
				oninput={(e) => onVolumeChange?.(Number(e.currentTarget.value))}
			/>
		</div>
	</div>

	<div class="h-4 w-px bg-slate-800"></div>

	<!-- Waveform source & VAD -->
	<div class="flex items-center gap-1">
		<div
			class="flex items-center rounded-md border border-slate-800 bg-slate-950/70 p-0.5"
			role="group"
			aria-label="Waveform track display"
		>
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition {waveformMode ===
				'original'
					? 'bg-cyan-500/20 text-cyan-300'
					: 'text-slate-400 hover:text-slate-200'}"
				title="Original audio waveform"
				onclick={() => onWaveformModeChange?.('original')}
			>
				<AudioWaveform class="h-3 w-3" />
				<span>原曲</span>
			</button>
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition {waveformMode ===
				'vocals'
					? 'bg-emerald-500/20 text-emerald-300'
					: 'text-slate-400 hover:text-slate-200'} disabled:cursor-not-allowed disabled:opacity-35"
				title={hasVocals ? 'Separated vocals waveform' : 'Separated vocals not available yet'}
				disabled={!hasVocals}
				onclick={() => onWaveformModeChange?.('vocals')}
			>
				<Mic class="h-3 w-3" />
				<span>ボーカル</span>
			</button>
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition {waveformMode ===
				'overlay'
					? 'bg-teal-500/20 text-teal-300'
					: 'text-slate-400 hover:text-slate-200'} disabled:cursor-not-allowed disabled:opacity-35"
				title={hasVocals ? 'Overlay original + vocals' : 'Separated vocals not available yet'}
				disabled={!hasVocals}
				onclick={() => onWaveformModeChange?.('overlay')}
			>
				<Layers class="h-3 w-3" />
				<span>重ね</span>
			</button>
		</div>

		<button
			type="button"
			class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition {showVad
				? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
				: 'border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200'}"
			title={hasVad ? 'Toggle VAD singing bands' : 'Toggle VAD band overlay (no VAD segments yet)'}
			aria-pressed={showVad}
			onclick={() => onToggleVad?.()}
		>
			<Activity class="h-3.5 w-3.5" />
			<span>VAD</span>
		</button>
	</div>

	<div class="h-4 w-px bg-slate-800"></div>

	<!-- Snap, Auto-follow, BPM Grid Popover -->
	<div class="flex items-center gap-1">
		<button
			type="button"
			class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition {snapEnabled
				? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-300'
				: 'border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200'}"
			title="Magnetic snap ON/OFF (hold Alt while dragging to bypass)"
			aria-pressed={snapEnabled}
			onclick={() => onToggleSnap?.()}
		>
			<Magnet class="h-3.5 w-3.5" />
			<span>Snap</span>
		</button>

		<label
			class="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-1.5 py-0.5 text-[11px] text-slate-400"
			title="Auto-follow playhead mode"
		>
			<Crosshair class="h-3 w-3 text-slate-500" />
			<select
				aria-label="Auto-follow mode"
				class="bg-transparent py-0.5 text-[11px] text-slate-200 focus:outline-none"
				value={autoFollow}
				onchange={(e) => onAutoFollowChange?.(e.currentTarget.value as AutoFollowMode)}
			>
				<option class="bg-slate-900" value="page">Follow: Page</option>
				<option class="bg-slate-900" value="center">Follow: Center</option>
				<option class="bg-slate-900" value="off">Follow: Off</option>
			</select>
		</label>

		<!-- BPM Grid Popover Trigger & Panel -->
		<div bind:this={bpmPopoverWrapper} class="relative">
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition {bpmGrid.enabled
					? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
					: 'border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200'}"
				title="BPM grid & tap tempo settings"
				aria-expanded={bpmPopoverOpen}
				onclick={() => (bpmPopoverOpen = !bpmPopoverOpen)}
			>
				<Grid3x3 class="h-3.5 w-3.5" />
				<span>{bpmGrid.enabled ? `${bpmGrid.bpm} BPM` : 'BPM'}</span>
			</button>

			{#if bpmPopoverOpen}
				<div
					role="dialog"
					aria-label="BPM grid settings"
					class="absolute top-full left-0 z-50 mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-slate-700 bg-[#141824] p-3 shadow-2xl"
				>
					<div class="mb-2.5 flex items-center justify-between">
						<span class="text-xs font-semibold text-slate-100">BPM グリッド設定</span>
						<button
							type="button"
							class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
							title="Reset BPM grid settings"
							onclick={() => onResetBpmGrid?.()}
						>
							<RotateCcw class="h-3 w-3" />
							Reset
						</button>
					</div>

					<div class="space-y-2.5">
						<!-- Enable + Snap toggles -->
						<div class="flex items-center justify-between gap-2">
							<label class="flex cursor-pointer items-center gap-1.5 text-xs text-slate-200">
								<input
									type="checkbox"
									class="accent-amber-400"
									checked={bpmGrid.enabled}
									onchange={(e) => onBpmGridChange?.({ enabled: e.currentTarget.checked })}
								/>
								<span>グリッド表示</span>
							</label>
							<label class="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
								<input
									type="checkbox"
									class="accent-amber-400"
									checked={bpmGrid.snapEnabled}
									disabled={!bpmGrid.enabled}
									onchange={(e) => onBpmGridChange?.({ snapEnabled: e.currentTarget.checked })}
								/>
								<span class:opacity-40={!bpmGrid.enabled}>BPM スナップ</span>
							</label>
						</div>

						<!-- BPM value + Tap Tempo -->
						<div class="flex items-end gap-2">
							<label class="flex-1">
								<span class="mb-1 block text-[10px] text-slate-400">BPM ({MIN_BPM}–{MAX_BPM})</span>
								<input
									type="number"
									min={MIN_BPM}
									max={MAX_BPM}
									step="0.5"
									class="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 focus:border-amber-400 focus:outline-none"
									value={bpmGrid.bpm}
									oninput={(e) => {
										const v = Number(e.currentTarget.value);
										if (Number.isFinite(v) && v > 0) {
											onBpmGridChange?.({ bpm: v });
										}
									}}
								/>
							</label>
							<button
								type="button"
								class="inline-flex items-center gap-1 rounded border border-amber-500/60 bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-200 transition hover:bg-amber-500/25 active:scale-95"
								title="Click repeatedly to detect tempo"
								onclick={handleTapClick}
							>
								<Hand class="h-3.5 w-3.5" />
								<span>Tap</span>
								{#if tapFeedbackCount > 0}
									<span class="font-mono text-[10px] text-amber-400">#{tapFeedbackCount}</span>
								{/if}
							</button>
						</div>

						<!-- Beat 1 offset -->
						<div class="flex items-end gap-2">
							<label class="flex-1">
								<span class="mb-1 block text-[10px] text-slate-400">第1拍オフセット (ms)</span>
								<input
									type="number"
									step="10"
									class="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 focus:border-amber-400 focus:outline-none"
									value={Math.round(bpmGrid.offsetMs)}
									oninput={(e) => {
										const v = Number(e.currentTarget.value);
										if (Number.isFinite(v)) {
											onBpmGridChange?.({ offsetMs: v });
										}
									}}
								/>
							</label>
							<button
								type="button"
								class="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-cyan-500/60 hover:text-cyan-200"
								title="Set offset to current playhead"
								onclick={() => onBpmGridChange?.({ offsetMs: Math.round(currentMs) })}
							>
								現在位置
							</button>
						</div>

						<!-- Beats per bar & Subdivision -->
						<div class="grid grid-cols-2 gap-2">
							<label>
								<span class="mb-1 block text-[10px] text-slate-400">拍子</span>
								<select
									class="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 focus:border-amber-400 focus:outline-none"
									value={bpmGrid.beatsPerBar}
									onchange={(e) =>
										onBpmGridChange?.({ beatsPerBar: Number(e.currentTarget.value) })}
								>
									{#each BEATS_PER_BAR_OPTIONS as b (b)}
										<option value={b}>{b}/4</option>
									{/each}
								</select>
							</label>

							<div>
								<span class="mb-1 block text-[10px] text-slate-400">細分</span>
								<div class="grid grid-cols-3 gap-0.5 rounded border border-slate-700 bg-slate-950 p-0.5">
									{#each SUBDIVISION_OPTIONS as opt (opt.value)}
										<button
											type="button"
											class="rounded py-0.5 font-mono text-[10px] transition {bpmGrid.subdivision ===
											opt.value
												? 'bg-amber-500/25 text-amber-200'
												: 'text-slate-400 hover:text-slate-200'}"
											onclick={() => onBpmGridChange?.({ subdivision: opt.value })}
										>
											{opt.label}
										</button>
									{/each}
								</div>
							</div>
						</div>
					</div>
				</div>
			{/if}
		</div>
	</div>

	<!-- Right side: Zoom + Undo / Redo -->
	<div class="ml-auto flex items-center gap-2">
		<!-- Zoom controls -->
		<div class="flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-1.5 py-0.5">
			<button
				type="button"
				class="rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-white"
				title="Zoom out"
				aria-label="Zoom out"
				onclick={() => onZoomOut?.()}
			>
				<ZoomOut class="h-3.5 w-3.5" />
			</button>
			<input
				type="range"
				min="0"
				max="100"
				step="1"
				aria-label="Timeline zoom"
				class="h-1 w-20 cursor-pointer accent-cyan-400"
				value={zoomSliderValue}
				oninput={handleZoomSliderInput}
			/>
			<button
				type="button"
				class="rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-white"
				title="Zoom in"
				aria-label="Zoom in"
				onclick={() => onZoomIn?.()}
			>
				<ZoomIn class="h-3.5 w-3.5" />
			</button>
			<button
				type="button"
				class="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800 hover:text-white"
				title="Fit entire track in view"
				onclick={() => onFitAll?.()}
			>
				<Maximize2 class="h-3 w-3" />
				<span>Fit</span>
			</button>
		</div>

		<!-- Undo / Redo with history label -->
		<div class="flex items-center gap-0.5 rounded-md border border-slate-800 bg-slate-950/70 p-0.5">
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
				disabled={!canUndo}
				title={undoLabel ? `Undo: ${undoLabel} (Ctrl+Z)` : 'Undo (Ctrl+Z)'}
				onclick={() => onUndo?.()}
			>
				<Undo2 class="h-3.5 w-3.5" />
				{#if undoLabel}
					<span class="hidden max-w-[96px] truncate text-[10px] text-slate-400 xl:inline">
						{undoLabel}
					</span>
				{/if}
			</button>
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
				disabled={!canRedo}
				title={redoLabel ? `Redo: ${redoLabel} (Ctrl+Shift+Z)` : 'Redo (Ctrl+Shift+Z)'}
				onclick={() => onRedo?.()}
			>
				<Redo2 class="h-3.5 w-3.5" />
				{#if redoLabel}
					<span class="hidden max-w-[96px] truncate text-[10px] text-slate-400 xl:inline">
						{redoLabel}
					</span>
				{/if}
			</button>
		</div>
	</div>
</div>
