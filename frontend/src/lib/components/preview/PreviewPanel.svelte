<script lang="ts">
	import { Captions, Eye, EyeOff, ListVideo, Play, Rows3, SlidersHorizontal, User } from '@lucide/svelte';
	import { playbackStore } from '$lib/stores/playbackStore.svelte';
	import { projectStore } from '$lib/stores/projectStore.svelte';
	import { settingsStore } from '$lib/stores/settingsStore.svelte';
	import type { StudioLyricsLine } from '$lib/types/lyrics';
	import type { DisplayMode, HighlightStyle } from '$lib/types/settings';
	import { findActiveLineIndex, findActiveWordState, findNextLineIndex } from './previewMatcher';

	export interface PreviewPanelProps {
		/** Lines to preview. Defaults to the active project's lines. */
		lines?: readonly StudioLyricsLine[];
		/** Playhead position in ms. Defaults to the shared playback clock. */
		currentMs?: number;
		/** Optional extra CSS classes on the root element. */
		class?: string;
	}

	let { lines, currentMs, class: className = '' }: PreviewPanelProps = $props();

	const effectiveLines = $derived<readonly StudioLyricsLine[]>(lines ?? projectStore.lines);
	const effectiveMs = $derived(currentMs ?? playbackStore.currentMs);

	const settings = $derived(settingsStore.settings);
	const extended = $derived(settingsStore.extendedPreview);

	const activeIndex = $derived(findActiveLineIndex(effectiveLines, effectiveMs));
	const nextIndex = $derived(findNextLineIndex(effectiveLines, effectiveMs));
	const activeLine = $derived<StudioLyricsLine | null>(activeIndex >= 0 ? effectiveLines[activeIndex] : null);
	const nextLine = $derived<StudioLyricsLine | null>(nextIndex >= 0 ? effectiveLines[nextIndex] : null);
	// Word-follow highlighting shows in extended preview, or in shiki-01/lyricslide-compatible mode when wordSync is on.
	const showWords = $derived(extended || settings.wordSync);
	const wordState = $derived(showWords ? findActiveWordState(activeLine, effectiveMs) : { wordIndex: -1, progress: 0 });

	let listWrapEl: HTMLDivElement | undefined = $state();

	const DISPLAY_MODES: { value: DisplayMode; label: string }[] = [
		{ value: 'karaoke', label: 'カラオケ' },
		{ value: 'plain', label: 'シンプル' },
		{ value: 'all', label: '全行' },
		{ value: 'follow', label: '追従' }
	];
	const HIGHLIGHT_STYLES: { value: HighlightStyle; label: string }[] = [
		{ value: 'bg', label: '背景' },
		{ value: 'bold', label: '太字' }
	];

	function clampNumber(n: number, min: number, max: number): number {
		return Math.max(min, Math.min(max, n));
	}

	// Mirrors shiki-01/lyricslide's viewer: only 'follow' mode marks an item active/auto-scrolls;
	// 'all' mode renders every line unhighlighted.
	$effect(() => {
		if (settings.displayMode !== 'follow' || activeIndex < 0 || !listWrapEl) return;
		const child = listWrapEl.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
		if (!child) return;
		const anchorRatio = clampNumber(settings.followAnchor, 0.1, 0.9);
		const anchor = listWrapEl.clientHeight * anchorRatio;
		const containerRect = listWrapEl.getBoundingClientRect();
		const childRect = child.getBoundingClientRect();
		const itemTop = childRect.top - containerRect.top + listWrapEl.scrollTop;
		listWrapEl.scrollTo({ top: itemTop - anchor, behavior: 'smooth' });
	});

	const overlayStyle = $derived(
		`--scale:${settings.fontScale};--w:${clampNumber(settings.overlayWidth, 240, 520)}px;--bgA:${clampNumber(settings.overlayBgOpacity, 0, 1)};`
	);

	function alignClass(line: StudioLyricsLine | null | undefined): string {
		const align = line?.formatProps?.align;
		if (align === 'center') return 'text-center';
		if (align === 'right') return 'text-right';
		return 'text-left';
	}

	function wordSpanClass(index: number): string {
		if (index === wordState.wordIndex) {
			return settings.highlightStyle === 'bold'
				? 'font-extrabold text-cyan-300'
				: 'rounded bg-cyan-400/25 font-bold text-cyan-100';
		}
		if (index < wordState.wordIndex) return 'text-slate-400';
		return 'text-slate-100';
	}

	function updateSetting<K extends keyof typeof settings>(key: K, value: (typeof settings)[K]): void {
		settingsStore.updateSettings({ [key]: value } as Partial<typeof settings>);
	}
</script>

<div class={`flex flex-col gap-3 rounded-lg border border-slate-800 bg-slate-900 p-3 ${className}`}>
	<div class="flex items-center justify-between gap-2">
		<div class="flex items-center gap-2 text-sm font-medium text-slate-200">
			<Captions size={16} class="text-cyan-400" />
			ライブプレビュー
		</div>
		<button
			type="button"
			class={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
				extended
					? 'border-cyan-400/60 bg-cyan-400/10 text-cyan-300'
					: 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
			}`}
			aria-pressed={extended}
			onclick={() => settingsStore.setExtendedPreview(!extended)}
		>
			{#if extended}
				<Eye size={14} />
			{:else}
				<EyeOff size={14} />
			{/if}
			拡張プレビュー
		</button>
	</div>

	<!-- YouTube-style dark video canvas with the overlay positioned like the real extension. -->
	<div class="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-md bg-black">
		<Play size={40} class="text-white/15" />

		<div
			class="absolute right-3 bottom-3 max-w-[90%] overflow-hidden rounded-md p-3 font-sans text-white"
			style={`${overlayStyle} width:var(--w);background:rgba(51,51,51,var(--bgA));`}
			data-hl={settings.highlightStyle}
		>
			<div class="mb-1.5 text-[11px] opacity-70">LyricSlide</div>

			{#if effectiveLines.length === 0}
				<div class="text-[13px] opacity-75">歌詞がありません</div>
			{:else if settings.displayMode === 'all' || settings.displayMode === 'follow'}
				<div bind:this={listWrapEl} class="max-h-56 overflow-auto rounded-md bg-white/5 p-1.5">
					{#each effectiveLines as line, i (line.id)}
						<div
							data-index={i}
							class={`rounded px-2 py-1 leading-snug whitespace-pre-wrap opacity-85 ${extended ? alignClass(line) : 'text-left'} ${
								extended && line.formatProps?.isBackground ? 'italic opacity-60' : ''
							} ${
								settings.displayMode === 'follow' && i === activeIndex
									? settings.highlightStyle === 'bold'
										? '!opacity-100 font-extrabold'
										: '!opacity-100 rounded bg-white/15 font-bold'
									: ''
							}`}
							style={`font-size:calc(14px * var(--scale));`}
						>
							{#if extended && line.formatProps?.speaker}
								<span class="mr-1.5 inline-flex items-center gap-0.5 rounded bg-slate-700/70 px-1 py-0.5 text-[10px] text-emerald-300">
									<User size={10} />{line.formatProps.speaker}
								</span>
							{/if}
							{#if showWords && i === activeIndex && line.formatProps?.words?.length}
								{#each line.formatProps.words as word, wi (wi)}<span class={wordSpanClass(wi)}>{word.text}</span>{/each}
							{:else}
								{line.text}
							{/if}
						</div>
					{/each}
				</div>
			{:else}
				<div class={`flex flex-col ${extended ? alignClass(activeLine) : 'text-left'}`}>
					<div
						class={`leading-snug whitespace-pre-wrap ${extended && activeLine?.formatProps?.isBackground ? 'italic opacity-70' : ''}`}
						style={`font-size:calc(16px * var(--scale));`}
					>
						{#if extended && activeLine?.formatProps?.speaker}
							<span class="mr-1.5 inline-flex items-center gap-0.5 rounded bg-slate-700/70 px-1 py-0.5 text-[10px] text-emerald-300">
								<User size={10} />{activeLine.formatProps.speaker}
							</span>
						{/if}
						{#if activeLine}
							{#if showWords && activeLine.formatProps?.words?.length}
								{#each activeLine.formatProps.words as word, wi (wi)}<span class={wordSpanClass(wi)}>{word.text}</span>{/each}
							{:else}
								{activeLine.text}
							{/if}
						{:else}
							…
						{/if}
					</div>
					<div class="mt-1.5 leading-snug whitespace-pre-wrap opacity-75" style={`font-size:calc(13px * var(--scale));`}>
						{#if nextLine}
							{settings.displayMode === 'plain' ? nextLine.text : `次: ${nextLine.text}`}
						{/if}
					</div>
				</div>
			{/if}
		</div>
	</div>

	<!-- Settings controls, mirrored into settingsStore. -->
	<div class="flex flex-col gap-2.5 rounded-md border border-slate-800 bg-slate-950/60 p-2.5">
		<div class="flex items-center gap-1.5 text-xs font-medium text-slate-400">
			<SlidersHorizontal size={13} />
			表示設定
		</div>

		<div class="flex flex-wrap gap-1.5">
			{#each DISPLAY_MODES as mode (mode.value)}
				<button
					type="button"
					class={`rounded-md border px-2 py-1 text-xs transition-colors ${
						settings.displayMode === mode.value
							? 'border-cyan-400/60 bg-cyan-400/10 text-cyan-300'
							: 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
					}`}
					aria-pressed={settings.displayMode === mode.value}
					onclick={() => updateSetting('displayMode', mode.value)}
				>
					{mode.label}
				</button>
			{/each}
		</div>

		<div class="flex items-center gap-1.5">
			<Rows3 size={13} class="text-slate-500" />
			<span class="text-xs text-slate-400">ハイライト:</span>
			{#each HIGHLIGHT_STYLES as hl (hl.value)}
				<button
					type="button"
					class={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
						settings.highlightStyle === hl.value
							? 'border-cyan-400/60 bg-cyan-400/10 text-cyan-300'
							: 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
					}`}
					aria-pressed={settings.highlightStyle === hl.value}
					onclick={() => updateSetting('highlightStyle', hl.value)}
				>
					{hl.label}
				</button>
			{/each}
		</div>

		<div class="flex items-center gap-1.5">
			<span class="text-xs text-slate-400">単語追従:</span>
			<button
				type="button"
				class={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
					settings.wordSync
						? 'border-cyan-400/60 bg-cyan-400/10 text-cyan-300'
						: 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
				}`}
				aria-pressed={settings.wordSync}
				onclick={() => updateSetting('wordSync', !settings.wordSync)}
			>
				{settings.wordSync ? 'ON' : 'OFF'}
			</button>
		</div>

		<label class="flex items-center gap-2 text-xs text-slate-400">
			<span class="w-24 shrink-0">文字サイズ</span>
			<input
				type="range"
				min="0.8"
				max="1.4"
				step="0.05"
				value={settings.fontScale}
				class="flex-1 accent-cyan-400"
				oninput={(e) => updateSetting('fontScale', Number(e.currentTarget.value))}
			/>
			<span class="w-10 text-right tabular-nums">{settings.fontScale.toFixed(2)}</span>
		</label>

		<label class="flex items-center gap-2 text-xs text-slate-400">
			<span class="w-24 shrink-0">追従位置</span>
			<input
				type="range"
				min="0.1"
				max="0.9"
				step="0.05"
				value={settings.followAnchor}
				class="flex-1 accent-cyan-400"
				oninput={(e) => updateSetting('followAnchor', Number(e.currentTarget.value))}
			/>
			<span class="w-10 text-right tabular-nums">{settings.followAnchor.toFixed(2)}</span>
		</label>

		<label class="flex items-center gap-2 text-xs text-slate-400">
			<span class="w-24 shrink-0">オーバーレイ幅</span>
			<input
				type="range"
				min="240"
				max="520"
				step="10"
				value={settings.overlayWidth}
				class="flex-1 accent-cyan-400"
				oninput={(e) => updateSetting('overlayWidth', Number(e.currentTarget.value))}
			/>
			<span class="w-10 text-right tabular-nums">{settings.overlayWidth}px</span>
		</label>

		<label class="flex items-center gap-2 text-xs text-slate-400">
			<span class="w-24 shrink-0">背景の濃さ</span>
			<input
				type="range"
				min="0"
				max="1"
				step="0.05"
				value={settings.overlayBgOpacity}
				class="flex-1 accent-cyan-400"
				oninput={(e) => updateSetting('overlayBgOpacity', Number(e.currentTarget.value))}
			/>
			<span class="w-10 text-right tabular-nums">{settings.overlayBgOpacity.toFixed(2)}</span>
		</label>

		{#if extended}
			<div class="flex items-center gap-1.5 pt-1 text-[11px] text-emerald-400">
				<ListVideo size={12} />
				拡張プレビュー: 配置・話者・背景コーラスを追加表示中
			</div>
		{/if}
	</div>
</div>
