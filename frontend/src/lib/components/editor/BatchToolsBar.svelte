<script lang="ts">
	import {
		ArrowLeftRight,
		ClipboardPaste,
		Clock,
		Copy,
		Crosshair,
		Merge,
		Scissors,
		Timer,
		X
	} from '@lucide/svelte';
	import { formatMsToTimestamp, parseTimestampToMs } from '$lib/formats/timestamp';
	import { cloneLines } from '$lib/stores/lineOperations';
	import { playbackStore } from '$lib/stores/playbackStore.svelte';
	import { projectStore } from '$lib/stores/projectStore.svelte';

	export interface BatchToolsBarProps {
		/** Optional extra CSS classes. */
		class?: string;
	}

	let { class: className = '' }: BatchToolsBarProps = $props();

	let customShiftMs = $state(250);
	let endMarginMs = $state(50);

	// Time scale popover
	let scalePopoverOpen = $state(false);
	let scaleMode = $state<'factor' | 'targetEnd'>('factor');
	let scaleFactor = $state(1.0);
	let targetEndInput = $state('');
	let scalePopoverEl: HTMLDivElement | undefined = $state();

	// End timestamp popover
	let endPopoverOpen = $state(false);
	let endPopoverEl: HTMLDivElement | undefined = $state();

	let selectedLines = $derived(projectStore.selectedLines);
	let selectedCount = $derived(selectedLines.length);
	let hasSelection = $derived(selectedCount > 0);
	let hasClipboard = $derived((projectStore.clipboard?.entries.length ?? 0) > 0);
	let clipboardCount = $derived(projectStore.clipboard?.entries.length ?? 0);

	let canMerge = $derived(selectedCount >= 2);

	let splitCandidate = $derived.by(() => {
		const ms = Math.round(playbackStore.currentMs);
		const target =
			selectedLines.length === 1
				? selectedLines[0]
				: projectStore.activeLine;
		if (!target) return null;
		if (ms <= target.timestamp) return null;
		if (target.endTimestamp !== undefined && ms >= target.endTimestamp) return null;
		return target;
	});

	function handleWindowPointerDown(e: PointerEvent): void {
		const target = e.target as Node | null;
		if (scalePopoverOpen && scalePopoverEl && target && !scalePopoverEl.contains(target)) {
			scalePopoverOpen = false;
		}
		if (endPopoverOpen && endPopoverEl && target && !endPopoverEl.contains(target)) {
			endPopoverOpen = false;
		}
	}

	function handleWindowKeyDown(e: KeyboardEvent): void {
		if (e.key === 'Escape') {
			scalePopoverOpen = false;
			endPopoverOpen = false;
		}
	}

	function shiftBy(deltaMs: number): void {
		if (!hasSelection || !Number.isFinite(deltaMs) || deltaMs === 0) return;
		const sign = deltaMs > 0 ? '+' : '';
		projectStore.shiftSelectedLines(Math.round(deltaMs), `Shift lines ${sign}${Math.round(deltaMs)}ms`);
	}

	function alignStartToPlayhead(): void {
		if (!hasSelection) return;
		const earliestStart = Math.min(...selectedLines.map((l) => l.timestamp));
		const deltaMs = Math.round(playbackStore.currentMs) - earliestStart;
		if (deltaMs === 0) return;
		projectStore.shiftSelectedLines(deltaMs, 'Align selection to playhead');
	}

	function openScalePopover(): void {
		scalePopoverOpen = !scalePopoverOpen;
		if (scalePopoverOpen && selectedLines.length > 0) {
			const maxEnd = Math.max(...selectedLines.map((l) => l.endTimestamp ?? l.timestamp));
			targetEndInput = formatMsToTimestamp(maxEnd);
		}
	}

	function applyScale(): void {
		if (!hasSelection) return;
		if (scaleMode === 'factor') {
			if (!Number.isFinite(scaleFactor) || scaleFactor <= 0 || scaleFactor === 1) return;
			projectStore.scaleSelectedLines({ factor: scaleFactor }, `Scale selection ×${scaleFactor}`);
			scalePopoverOpen = false;
			return;
		}

		const parsedEnd = parseTimestampToMs(targetEndInput);
		if (parsedEnd === null) return;
		const srcStart = Math.min(...selectedLines.map((l) => l.timestamp));
		if (parsedEnd <= srcStart) return;
		projectStore.scaleSelectedLines(
			{ targetStartMs: srcStart, targetEndMs: parsedEnd },
			'Scale selection to target end'
		);
		scalePopoverOpen = false;
	}

	function assignEndTimestamps(): void {
		const lines = projectStore.lines;
		if (lines.length === 0) return;
		const targetIds = hasSelection
			? projectStore.selectedLineIds
			: new Set(lines.map((l) => l.id));
		const margin = Math.max(0, Math.round(Number.isFinite(endMarginMs) ? endMarginMs : 50));
		const durationMs = playbackStore.durationMs || projectStore.project?.durationMs || 0;

		const next = cloneLines(lines);
		let changed = false;

		for (let i = 0; i < next.length; i++) {
			const cur = next[i];
			if (!targetIds.has(cur.id)) continue;
			const following = i + 1 < next.length ? next[i + 1] : null;
			let nextEnd: number;
			if (following) {
				nextEnd = Math.max(cur.timestamp + 1, following.timestamp - margin);
				nextEnd = Math.min(nextEnd, following.timestamp);
			} else if (durationMs > cur.timestamp) {
				nextEnd = Math.max(cur.timestamp + 1, Math.min(durationMs, cur.timestamp + 4000));
			} else {
				nextEnd = cur.timestamp + 3000;
			}
			if (cur.endTimestamp !== nextEnd) {
				cur.endTimestamp = nextEnd;
				changed = true;
			}
		}

		if (changed) {
			projectStore.replaceLines(next, 'Assign end timestamps');
		}
		endPopoverOpen = false;
	}

	function clearEndTimestamps(): void {
		const lines = projectStore.lines;
		if (lines.length === 0) return;
		const targetIds = hasSelection
			? projectStore.selectedLineIds
			: new Set(lines.map((l) => l.id));

		const next = cloneLines(lines);
		let changed = false;
		for (const line of next) {
			if (!targetIds.has(line.id)) continue;
			if (line.endTimestamp !== undefined) {
				delete line.endTimestamp;
				changed = true;
			}
		}

		if (changed) {
			projectStore.replaceLines(next, 'Clear end timestamps');
		}
		endPopoverOpen = false;
	}
</script>

<svelte:window onpointerdown={handleWindowPointerDown} onkeydown={handleWindowKeyDown} />

<div
	role="toolbar"
	aria-label="Batch lyrics editing tools"
	class="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border border-slate-800 bg-[#121723] px-2.5 py-1.5 text-xs text-slate-200 select-none {className}"
>
	<!-- Selection counter -->
	<div class="flex items-center gap-1.5 pr-1">
		<span
			class="rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold {hasSelection
				? 'bg-emerald-500/20 text-emerald-300'
				: 'bg-slate-800 text-slate-400'}"
		>
			{selectedCount} 選択
		</span>
		{#if hasSelection}
			<button
				type="button"
				class="text-[10px] text-slate-500 hover:text-slate-200"
				title="Clear selection"
				onclick={() => projectStore.clearSelection()}
			>
				解除
			</button>
		{/if}
	</div>

	<div class="h-4 w-px bg-slate-800"></div>

	<!-- Batch Shift Controls -->
	<div class="flex items-center gap-0.5 rounded-md border border-slate-800 bg-slate-950/70 p-0.5">
		<span class="px-1 text-[10px] text-slate-500">シフト</span>
		{#each [-100, -50, 50, 100] as delta (delta)}
			<button
				type="button"
				class="rounded px-1.5 py-0.5 font-mono text-[10px] text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
				disabled={!hasSelection}
				onclick={() => shiftBy(delta)}
			>
				{delta > 0 ? `+${delta}` : delta}ms
			</button>
		{/each}
		<div class="ml-0.5 flex items-center gap-0.5 border-l border-slate-800 pl-1">
			<input
				type="number"
				step="10"
				aria-label="Custom shift milliseconds"
				bind:value={customShiftMs}
				class="w-16 rounded border border-slate-700/80 bg-slate-950 px-1 py-0.5 font-mono text-[10px] text-slate-100 focus:border-cyan-500 focus:outline-none"
			/>
			<button
				type="button"
				class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-cyan-300 hover:bg-slate-700 disabled:opacity-35"
				disabled={!hasSelection}
				onclick={() => shiftBy(customShiftMs)}
			>
				適用
			</button>
		</div>
	</div>

	<!-- Align start to playhead + Time scale -->
	<div class="flex items-center gap-1">
		<button
			type="button"
			class="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-[11px] text-slate-200 transition hover:border-cyan-500/60 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-35"
			disabled={!hasSelection}
			title="Shift selected lines so the first selected line starts at the current playhead"
			onclick={alignStartToPlayhead}
		>
			<Crosshair class="h-3.5 w-3.5 text-cyan-400" />
			<span>先頭を再生位置へ</span>
		</button>

		<div bind:this={scalePopoverEl} class="relative">
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition {scalePopoverOpen
					? 'border-cyan-500/70 bg-cyan-500/15 text-cyan-200'
					: 'border-slate-800 bg-slate-950/70 text-slate-200 hover:border-slate-700'} disabled:cursor-not-allowed disabled:opacity-35"
				disabled={!hasSelection}
				aria-expanded={scalePopoverOpen}
				onclick={openScalePopover}
			>
				<ArrowLeftRight class="h-3.5 w-3.5" />
				<span>スケール</span>
			</button>

			{#if scalePopoverOpen}
				<div
					role="dialog"
					aria-label="Scale selection timing"
					class="absolute top-full left-0 z-50 mt-1.5 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-slate-700 bg-[#141824] p-3 shadow-2xl"
				>
					<div class="mb-2 flex items-center justify-between">
						<span class="text-xs font-semibold text-slate-100">時間スケーリング</span>
						<button
							type="button"
							class="text-slate-500 hover:text-slate-200"
							aria-label="Close"
							onclick={() => (scalePopoverOpen = false)}
						>
							<X class="h-3.5 w-3.5" />
						</button>
					</div>

					<div class="mb-2 grid grid-cols-2 gap-1 rounded bg-slate-950 p-0.5 text-[11px]">
						<button
							type="button"
							class="rounded py-1 transition {scaleMode === 'factor'
								? 'bg-cyan-500/20 text-cyan-200'
								: 'text-slate-400 hover:text-slate-200'}"
							onclick={() => (scaleMode = 'factor')}
						>
							倍率指定
						</button>
						<button
							type="button"
							class="rounded py-1 transition {scaleMode === 'targetEnd'
								? 'bg-cyan-500/20 text-cyan-200'
								: 'text-slate-400 hover:text-slate-200'}"
							onclick={() => (scaleMode = 'targetEnd')}
						>
							目標終了時刻
						</button>
					</div>

					{#if scaleMode === 'factor'}
						<div class="space-y-2">
							<label class="block">
								<span class="mb-1 block text-[10px] text-slate-400">倍率 (例: 0.95 / 1.05)</span>
								<input
									type="number"
									min="0.1"
									max="5"
									step="0.01"
									bind:value={scaleFactor}
									class="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
								/>
							</label>
							<div class="flex gap-1">
								{#each [0.9, 0.95, 1.05, 1.1] as preset (preset)}
									<button
										type="button"
										class="flex-1 rounded border border-slate-800 bg-slate-900 py-0.5 font-mono text-[10px] text-slate-300 hover:border-cyan-500/60"
										onclick={() => (scaleFactor = preset)}
									>
										×{preset}
									</button>
								{/each}
							</div>
						</div>
					{:else}
						<div class="space-y-2">
							<label class="block">
								<span class="mb-1 block text-[10px] text-slate-400">目標終了時刻 (M:SS.mmm)</span>
								<div class="flex gap-1">
									<input
										type="text"
										bind:value={targetEndInput}
										class="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
									/>
									<button
										type="button"
										class="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300 hover:text-cyan-200"
										onclick={() => (targetEndInput = formatMsToTimestamp(playbackStore.currentMs))}
									>
										現在位置
									</button>
								</div>
							</label>
						</div>
					{/if}

					<button
						type="button"
						class="mt-3 w-full rounded bg-cyan-500 py-1 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
						onclick={applyScale}
					>
						スケールを適用
					</button>
				</div>
			{/if}
		</div>
	</div>

	<div class="h-4 w-px bg-slate-800"></div>

	<!-- Verse 2/3 Copy / Paste / Timing-Only Paste -->
	<div class="flex items-center gap-1">
		<button
			type="button"
			class="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-[11px] text-slate-200 transition hover:border-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
			disabled={!hasSelection && !projectStore.activeLine}
			title="Copy selected lines with relative timing offsets (Ctrl+C)"
			onclick={() => projectStore.copySelection()}
		>
			<Copy class="h-3.5 w-3.5" />
			<span>コピー</span>
			{#if hasClipboard}
				<span class="rounded bg-slate-800 px-1 font-mono text-[9px] text-cyan-300">
					{clipboardCount}
				</span>
			{/if}
		</button>

		<button
			type="button"
			class="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-[11px] text-slate-200 transition hover:border-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
			disabled={!hasClipboard}
			title="Paste copied lines at playhead (Ctrl+V)"
			onclick={() => projectStore.pasteAtPlayhead(playbackStore.currentMs)}
		>
			<ClipboardPaste class="h-3.5 w-3.5" />
			<span>貼付</span>
		</button>

		<button
			type="button"
			class="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-35"
			disabled={!hasClipboard || projectStore.lines.length === 0}
			title="Paste relative timing only onto selected/consecutive lines at playhead, keeping their text (Ctrl+Shift+V)"
			onclick={() => projectStore.pasteTimingOnly(playbackStore.currentMs)}
		>
			<Timer class="h-3.5 w-3.5" />
			<span>タイミングのみ貼付</span>
		</button>
	</div>

	<div class="h-4 w-px bg-slate-800"></div>

	<!-- End timestamp batch assign / clear, Merge, Split -->
	<div class="flex items-center gap-1">
		<div bind:this={endPopoverEl} class="relative">
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition {endPopoverOpen
					? 'border-cyan-500/70 bg-cyan-500/15 text-cyan-200'
					: 'border-slate-800 bg-slate-950/70 text-slate-200 hover:border-slate-700'} disabled:opacity-35"
				disabled={projectStore.lines.length === 0}
				aria-expanded={endPopoverOpen}
				onclick={() => (endPopoverOpen = !endPopoverOpen)}
			>
				<Clock class="h-3.5 w-3.5" />
				<span>終了時刻一括</span>
			</button>

			{#if endPopoverOpen}
				<div
					role="dialog"
					aria-label="Batch end timestamp settings"
					class="absolute top-full right-0 z-50 mt-1.5 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-slate-700 bg-[#141824] p-3 shadow-2xl"
				>
					<div class="mb-2 text-xs font-semibold text-slate-100">
						終了時刻の一括操作 ({hasSelection ? `選択 ${selectedCount} 行` : '全行'})
					</div>
					<label class="mb-2.5 block">
						<span class="mb-1 block text-[10px] text-slate-400">次行開始とのマージン (ms)</span>
						<input
							type="number"
							min="0"
							max="2000"
							step="10"
							bind:value={endMarginMs}
							class="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
						/>
					</label>
					<div class="flex flex-col gap-1.5">
						<button
							type="button"
							class="w-full rounded bg-cyan-500 py-1 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
							onclick={assignEndTimestamps}
						>
							次行開始 - {endMarginMs}ms で一括付与
						</button>
						<button
							type="button"
							class="w-full rounded border border-rose-500/50 bg-rose-500/10 py-1 text-xs text-rose-300 hover:bg-rose-500/20"
							onclick={clearEndTimestamps}
						>
							終了時刻を一括クリア（オープンエンド化）
						</button>
					</div>
				</div>
			{/if}
		</div>

		<button
			type="button"
			class="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-[11px] text-slate-200 transition hover:border-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
			disabled={!canMerge}
			title="Merge selected lines (M)"
			onclick={() => projectStore.mergeSelectedLines('\n')}
		>
			<Merge class="h-3.5 w-3.5" />
			<span>結合</span>
			<kbd class="rounded bg-slate-800 px-1 font-mono text-[9px] text-slate-400">M</kbd>
		</button>

		<button
			type="button"
			class="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-[11px] text-slate-200 transition hover:border-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
			disabled={!splitCandidate}
			title="Split active line at current playhead (S)"
			onclick={() => {
				if (splitCandidate) {
					projectStore.splitLine(splitCandidate.id, Math.round(playbackStore.currentMs));
				}
			}}
		>
			<Scissors class="h-3.5 w-3.5" />
			<span>分割</span>
			<kbd class="rounded bg-slate-800 px-1 font-mono text-[9px] text-slate-400">S</kbd>
		</button>
	</div>
</div>
