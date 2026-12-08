<script lang="ts">
	import { CheckCircle2, Hand, Pause, Play, RotateCcw, Timer, Undo2 } from '@lucide/svelte';
	import { playbackStore } from '$lib/stores/playbackStore.svelte';
	import { projectStore } from '$lib/stores/projectStore.svelte';
	import {
		cancelPendingHold,
		createTapSyncState,
		currentRowText,
		isTapSyncComplete,
		nextRowText,
		recordHoldEnd,
		recordHoldStart,
		recordStepTap,
		resetTapSync,
		setTapSyncMode,
		tapSyncResultLines,
		undoLastTap,
		type TapSyncMode,
		type TapSyncState
	} from './tapSyncLogic';

	export interface TapSyncPanelProps {
		/** Optional extra CSS classes on the root element. */
		class?: string;
	}

	let { class: className = '' }: TapSyncPanelProps = $props();

	let rawText = $state('');
	let active = $state(false);
	let tapState = $state<TapSyncState | null>(null);
	let appliedFeedback = $state(false);

	const progress = $derived(tapState ? `${tapState.cursor} / ${tapState.rows.length}` : '0 / 0');
	const complete = $derived(tapState ? isTapSyncComplete(tapState) : false);
	const canUndo = $derived(!!tapState && (tapState.results.length > 0 || !!tapState.pendingHold));

	function startTapSync(): void {
		if (!rawText.trim()) return;
		tapState = createTapSyncState(rawText, tapState?.mode ?? 'step');
		active = true;
		appliedFeedback = false;
	}

	function stopTapSync(): void {
		active = false;
	}

	function changeMode(mode: TapSyncMode): void {
		if (!tapState) return;
		tapState = setTapSyncMode(tapState, mode);
	}

	function tapStepOrHoldStart(): void {
		if (!tapState || !active) return;
		const nowMs = playbackStore.currentMs;
		tapState = tapState.mode === 'step' ? recordStepTap(tapState, nowMs) : recordHoldStart(tapState, nowMs);
	}

	function holdEnd(): void {
		if (!tapState || !active || tapState.mode !== 'hold') return;
		tapState = recordHoldEnd(tapState, playbackStore.currentMs);
	}

	function cancelHoldIfPending(): void {
		if (!tapState || tapState.mode !== 'hold') return;
		tapState = cancelPendingHold(tapState);
	}

	function undo(): void {
		if (!tapState) return;
		tapState = undoLastTap(tapState);
	}

	function reset(): void {
		if (!tapState) return;
		tapState = resetTapSync(tapState);
		appliedFeedback = false;
	}

	function applyToTimeline(): void {
		if (!tapState || tapState.results.length === 0) return;
		projectStore.replaceLines(tapSyncResultLines(tapState), 'タップ同期を適用');
		appliedFeedback = true;
	}

	function isExcludedTarget(target: EventTarget | null): boolean {
		if (!(target instanceof HTMLElement)) return false;
		if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.tagName === 'SELECT') return true;
		return target.isContentEditable;
	}

	// Any open modal (ProjectDrawer, ImportExportModal, AutoAlignModal, AlignDiffModal,
	// ShortcutsModal) renders a `role="dialog"` element — cheaper than threading a
	// `disabled` prop through every parent that can open one.
	function isModalOpen(): boolean {
		return document.querySelector('[role="dialog"]') !== null;
	}

	function handleKeydown(e: KeyboardEvent): void {
		if (!active || e.repeat) return;
		if (e.key !== 'Enter' && e.key.toLowerCase() !== 't') return;
		if (isExcludedTarget(e.target) || isModalOpen()) return;
		e.preventDefault();
		tapStepOrHoldStart();
	}

	function handleKeyup(e: KeyboardEvent): void {
		if (!active) return;
		if (e.key !== 'Enter' && e.key.toLowerCase() !== 't') return;
		if (isExcludedTarget(e.target) || isModalOpen()) return;
		holdEnd();
	}

	$effect(() => {
		if (!active) return;
		window.addEventListener('keydown', handleKeydown);
		window.addEventListener('keyup', handleKeyup);
		return () => {
			window.removeEventListener('keydown', handleKeydown);
			window.removeEventListener('keyup', handleKeyup);
		};
	});
</script>

<div class={`flex flex-col gap-3 rounded-lg border border-slate-800 bg-slate-900 p-3 ${className}`}>
	<div class="flex items-center gap-2 text-sm font-medium text-slate-200">
		<Hand size={16} class="text-cyan-400" />
		タップ同期
	</div>

	{#if !active}
		<textarea
			bind:value={rawText}
			rows={6}
			placeholder="未同期のプレーン歌詞を1行ずつ貼り付けてください"
			class="w-full resize-none rounded-md border border-slate-700 bg-slate-950 p-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-400/60 focus:outline-none"
		></textarea>
		<button
			type="button"
			class="self-start rounded-md border border-cyan-400/60 bg-cyan-400/10 px-3 py-1.5 text-sm font-medium text-cyan-300 transition-colors hover:bg-cyan-400/20 disabled:cursor-not-allowed disabled:opacity-40"
			disabled={!rawText.trim()}
			onclick={startTapSync}
		>
			タップ同期開始
		</button>
	{:else if tapState}
		<div class="flex items-center justify-between text-xs text-slate-400">
			<span>進行: {progress}</span>
			<button type="button" class="text-slate-400 underline-offset-2 hover:text-slate-200 hover:underline" onclick={stopTapSync}>
				終了して戻る
			</button>
		</div>

		<div class="flex gap-1.5">
			<button
				type="button"
				class={`flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors ${
					tapState.mode === 'step'
						? 'border-cyan-400/60 bg-cyan-400/10 text-cyan-300'
						: 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
				}`}
				onclick={() => changeMode('step')}
			>
				<Timer size={12} />
				ステップ打刻
			</button>
			<button
				type="button"
				class={`flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors ${
					tapState.mode === 'hold'
						? 'border-cyan-400/60 bg-cyan-400/10 text-cyan-300'
						: 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
				}`}
				onclick={() => changeMode('hold')}
			>
				<Hand size={12} />
				ホールド打刻
			</button>
			<button
				type="button"
				class="ml-auto flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-300 transition-colors hover:bg-slate-700"
				onclick={() => playbackStore.togglePlay()}
			>
				{#if playbackStore.isPlaying}
					<Pause size={12} />
				{:else}
					<Play size={12} />
				{/if}
				{playbackStore.isPlaying ? '一時停止' : '再生'}
			</button>
		</div>

		<div class="rounded-md border border-slate-800 bg-slate-950/60 p-4 text-center">
			{#if complete}
				<div class="flex flex-col items-center gap-1.5 text-emerald-400">
					<CheckCircle2 size={28} />
					<div class="text-sm font-medium">すべての行を打刻しました</div>
				</div>
			{:else}
				<div class="text-lg leading-snug font-bold text-slate-50">{currentRowText(tapState)}</div>
				<div class="mt-1.5 text-sm leading-snug text-slate-500">
					{#if nextRowText(tapState)}
						次: {nextRowText(tapState)}
					{/if}
				</div>
			{/if}
		</div>

		<button
			type="button"
			class={`w-full rounded-md border py-3 text-sm font-semibold transition-colors select-none ${
				complete
					? 'cursor-not-allowed border-slate-800 bg-slate-800/50 text-slate-500'
					: tapState.pendingHold
						? 'border-rose-400/60 bg-rose-400/10 text-rose-300'
						: 'border-cyan-400/60 bg-cyan-400/10 text-cyan-300 hover:bg-cyan-400/20'
			}`}
			disabled={complete}
			onpointerdown={tapStepOrHoldStart}
			onpointerup={holdEnd}
			onpointerleave={cancelHoldIfPending}
		>
			{#if tapState.mode === 'hold'}
				{tapState.pendingHold ? '離して打刻終了' : '押して打刻開始（ホールド）'}
			{:else}
				打刻する（Enter / T）
			{/if}
		</button>

		<div class="flex gap-1.5">
			<button
				type="button"
				class="flex flex-1 items-center justify-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-slate-300 transition-colors hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
				disabled={!canUndo}
				onclick={undo}
			>
				<Undo2 size={13} />
				1行戻る
			</button>
			<button
				type="button"
				class="flex flex-1 items-center justify-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-slate-300 transition-colors hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
				disabled={tapState.results.length === 0 && !tapState.pendingHold}
				onclick={reset}
			>
				<RotateCcw size={13} />
				やり直す
			</button>
			<button
				type="button"
				class="flex flex-1 items-center justify-center gap-1 rounded-md border border-emerald-400/60 bg-emerald-400/10 px-2 py-1.5 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:opacity-40"
				disabled={tapState.results.length === 0}
				onclick={applyToTimeline}
			>
				<CheckCircle2 size={13} />
				タイムラインに反映
			</button>
		</div>

		{#if appliedFeedback}
			<div class="text-xs text-emerald-400">タイムラインに反映しました（Undoで1回戻せます）。</div>
		{/if}
	{/if}
</div>
