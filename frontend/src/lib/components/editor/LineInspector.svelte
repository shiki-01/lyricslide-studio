<script lang="ts">
	import {
		AlignVerticalJustifyCenter,
		AlignVerticalJustifyEnd,
		AlignVerticalJustifyStart,
		Crosshair,
		RotateCcw,
		SlidersHorizontal,
		TextAlignCenter,
		TextAlignEnd,
		TextAlignStart,
		User,
		X
	} from '@lucide/svelte';
	import WordTimingEditor from '$lib/components/editor/WordTimingEditor.svelte';
	import { formatMsToTimestamp, parseTimestampToMs } from '$lib/formats/timestamp';
	import { cloneLines } from '$lib/stores/lineOperations';
	import { playbackStore } from '$lib/stores/playbackStore.svelte';
	import { projectStore } from '$lib/stores/projectStore.svelte';
	import type {
		HorizontalAlign,
		LineFormatProps,
		LineStyleOverride,
		StudioLyricsLine,
		VerticalAlign,
		WordTiming
	} from '$lib/types/lyrics';

	export interface LineInspectorProps {
		/** Optional extra CSS classes. */
		class?: string;
	}

	let { class: className = '' }: LineInspectorProps = $props();

	const NUDGE_DELTAS = [-100, -50, -10, 10, 50, 100] as const;

	let selectedLines = $derived(projectStore.selectedLines);
	let targetLines = $derived<StudioLyricsLine[]>(
		selectedLines.length > 0
			? selectedLines
			: projectStore.activeLine
				? [projectStore.activeLine]
				: []
	);
	let singleLine = $derived<StudioLyricsLine | null>(
		targetLines.length === 1 ? targetLines[0] : null
	);
	let isMulti = $derived(targetLines.length > 1);

	let singleLineNextTimestamp = $derived.by<number | undefined>(() => {
		if (!singleLine) return undefined;
		const idx = projectStore.lines.findIndex((l) => l.id === singleLine.id);
		if (idx === -1 || idx + 1 >= projectStore.lines.length) return undefined;
		return projectStore.lines[idx + 1].timestamp;
	});

	// Collect all existing speakers across project lines for datalist autocomplete
	let existingSpeakers = $derived.by<string[]>(() => {
		const set = new Set<string>();
		for (const line of projectStore.lines) {
			const s = line.formatProps?.speaker?.trim();
			if (s) set.add(s);
		}
		return [...set].sort((a, b) => a.localeCompare(b));
	});

	// Shared/mixed property helpers for single & multi-select
	function sharedValue<T>(getter: (line: StudioLyricsLine) => T | undefined): T | 'mixed' | undefined {
		if (targetLines.length === 0) return undefined;
		const first = getter(targetLines[0]);
		for (let i = 1; i < targetLines.length; i++) {
			if (getter(targetLines[i]) !== first) return 'mixed';
		}
		return first;
	}

	let currentAlign = $derived(sharedValue((l) => l.formatProps?.align));
	let currentVerticalAlign = $derived(sharedValue((l) => l.formatProps?.verticalAlign));
	let currentSpeaker = $derived(sharedValue((l) => l.formatProps?.speaker ?? ''));
	let currentIsBackground = $derived(sharedValue((l) => Boolean(l.formatProps?.isBackground)));
	let currentColor = $derived(sharedValue((l) => l.formatProps?.style?.color ?? ''));
	let currentSecondaryColor = $derived(
		sharedValue((l) => l.formatProps?.style?.secondaryColor ?? '')
	);
	let currentFontSize = $derived(sharedValue((l) => l.formatProps?.style?.fontSize));

	// Local input drafts synced when singleLine changes
	let startDraft = $state('');
	let endDraft = $state('');
	let textDraft = $state('');
	let speakerDraft = $state('');

	$effect(() => {
		if (singleLine) {
			startDraft = formatMsToTimestamp(singleLine.timestamp);
			endDraft =
				singleLine.endTimestamp !== undefined ? formatMsToTimestamp(singleLine.endTimestamp) : '';
			textDraft = singleLine.text;
		} else {
			startDraft = '';
			endDraft = '';
			textDraft = '';
		}
	});

	$effect(() => {
		speakerDraft = currentSpeaker === 'mixed' ? '' : (currentSpeaker ?? '');
	});

	function cleanFormatProps(fp: LineFormatProps | undefined): LineFormatProps | undefined {
		if (!fp) return undefined;
		const out: LineFormatProps = {};
		if (fp.align !== undefined) out.align = fp.align;
		if (fp.verticalAlign !== undefined) out.verticalAlign = fp.verticalAlign;
		if (fp.speaker !== undefined && fp.speaker.trim() !== '') out.speaker = fp.speaker.trim();
		if (fp.isBackground === true) out.isBackground = true;
		if (fp.words && fp.words.length > 0) out.words = fp.words;
		if (fp.style) {
			const st: LineStyleOverride = {};
			if (fp.style.color && fp.style.color.trim() !== '') st.color = fp.style.color.trim();
			if (fp.style.secondaryColor && fp.style.secondaryColor.trim() !== '') {
				st.secondaryColor = fp.style.secondaryColor.trim();
			}
			if (
				fp.style.fontSize !== undefined &&
				Number.isFinite(fp.style.fontSize) &&
				fp.style.fontSize > 0
			) {
				st.fontSize = Math.round(fp.style.fontSize);
			}
			if (Object.keys(st).length > 0) out.style = st;
		}
		return Object.keys(out).length > 0 ? out : undefined;
	}

	function mutateTargetFormatProps(
		mutator: (fp: LineFormatProps) => void,
		label: string
	): void {
		if (targetLines.length === 0) return;
		const idSet = new Set(targetLines.map((l) => l.id));
		const nextLines = cloneLines(projectStore.lines);
		for (const line of nextLines) {
			if (!idSet.has(line.id)) continue;
			const fp: LineFormatProps = line.formatProps ? { ...line.formatProps } : {};
			if (fp.style) fp.style = { ...fp.style };
			mutator(fp);
			const cleaned = cleanFormatProps(fp);
			if (cleaned) {
				line.formatProps = cleaned;
			} else {
				delete line.formatProps;
			}
		}
		projectStore.replaceLines(nextLines, label);
	}

	function nudgeStart(deltaMs: number): void {
		if (targetLines.length === 0) return;
		if (singleLine) {
			const nextStart = Math.max(0, singleLine.timestamp + deltaMs);
			projectStore.moveOrResizeLine(
				singleLine.id,
				nextStart,
				singleLine.endTimestamp !== undefined ? singleLine.endTimestamp : null,
				{ preventOverlap: false },
				`Nudge start ${deltaMs > 0 ? '+' : ''}${deltaMs}ms`
			);
		} else {
			projectStore.shiftSelectedLines(deltaMs, `Shift selection ${deltaMs > 0 ? '+' : ''}${deltaMs}ms`);
		}
	}

	function nudgeEnd(deltaMs: number): void {
		if (targetLines.length === 0) return;
		if (singleLine) {
			const baseEnd =
				singleLine.endTimestamp ??
				singleLineNextTimestamp ??
				singleLine.timestamp + 2000;
			const nextEnd = Math.max(singleLine.timestamp + 1, baseEnd + deltaMs);
			projectStore.moveOrResizeLine(
				singleLine.id,
				singleLine.timestamp,
				nextEnd,
				{ preventOverlap: true },
				`Nudge end ${deltaMs > 0 ? '+' : ''}${deltaMs}ms`
			);
			return;
		}

		const idSet = new Set(targetLines.map((l) => l.id));
		const nextLines = cloneLines(projectStore.lines);
		for (const line of nextLines) {
			if (!idSet.has(line.id) || line.endTimestamp === undefined) continue;
			line.endTimestamp = Math.max(line.timestamp + 1, line.endTimestamp + deltaMs);
		}
		projectStore.replaceLines(nextLines, `Nudge ends ${deltaMs > 0 ? '+' : ''}${deltaMs}ms`);
	}

	function commitStartInput(): void {
		if (!singleLine) return;
		const parsed = parseTimestampToMs(startDraft);
		if (parsed === null) {
			startDraft = formatMsToTimestamp(singleLine.timestamp);
			return;
		}
		if (parsed !== singleLine.timestamp) {
			projectStore.moveOrResizeLine(
				singleLine.id,
				parsed,
				singleLine.endTimestamp !== undefined ? singleLine.endTimestamp : null,
				{ preventOverlap: false },
				'Edit start timestamp'
			);
		}
	}

	function commitEndInput(): void {
		if (!singleLine) return;
		const trimmed = endDraft.trim();
		if (trimmed === '') {
			if (singleLine.endTimestamp !== undefined) {
				projectStore.moveOrResizeLine(
					singleLine.id,
					singleLine.timestamp,
					null,
					{ preventOverlap: false },
					'Clear end timestamp'
				);
			}
			return;
		}
		const parsed = parseTimestampToMs(trimmed);
		if (parsed === null) {
			endDraft =
				singleLine.endTimestamp !== undefined ? formatMsToTimestamp(singleLine.endTimestamp) : '';
			return;
		}
		if (parsed !== singleLine.endTimestamp) {
			projectStore.moveOrResizeLine(
				singleLine.id,
				singleLine.timestamp,
				Math.max(singleLine.timestamp + 1, parsed),
				{ preventOverlap: true },
				'Edit end timestamp'
			);
		}
	}

	function setStartToPlayhead(): void {
		if (!singleLine) return;
		const ms = Math.max(0, Math.round(playbackStore.currentMs));
		const nextEnd =
			singleLine.endTimestamp !== undefined
				? Math.max(ms + 1, singleLine.endTimestamp)
				: null;
		projectStore.moveOrResizeLine(
			singleLine.id,
			ms,
			nextEnd,
			{ preventOverlap: false },
			'Set start to playhead'
		);
	}

	function setEndToPlayhead(): void {
		if (!singleLine) return;
		const ms = Math.max(singleLine.timestamp + 1, Math.round(playbackStore.currentMs));
		projectStore.moveOrResizeLine(
			singleLine.id,
			singleLine.timestamp,
			ms,
			{ preventOverlap: true },
			'Set end to playhead'
		);
	}

	function clearEndTimestamp(): void {
		if (targetLines.length === 0) return;
		if (singleLine) {
			if (singleLine.endTimestamp === undefined) return;
			projectStore.moveOrResizeLine(
				singleLine.id,
				singleLine.timestamp,
				null,
				{ preventOverlap: false },
				'Clear end timestamp'
			);
			return;
		}
		const idSet = new Set(targetLines.map((l) => l.id));
		const nextLines = cloneLines(projectStore.lines);
		for (const line of nextLines) {
			if (idSet.has(line.id)) delete line.endTimestamp;
		}
		projectStore.replaceLines(nextLines, 'Clear end timestamps');
	}

	function commitTextDraft(): void {
		if (!singleLine) return;
		if (textDraft !== singleLine.text) {
			projectStore.updateLineText(singleLine.id, textDraft, 'Edit line text');
		}
	}

	function setHorizontalAlign(align: HorizontalAlign | undefined): void {
		mutateTargetFormatProps((fp) => {
			fp.align = align;
		}, 'Set horizontal alignment');
	}

	function setVerticalAlign(vAlign: VerticalAlign | undefined): void {
		mutateTargetFormatProps((fp) => {
			fp.verticalAlign = vAlign;
		}, 'Set vertical alignment');
	}

	function commitSpeaker(): void {
		const trimmed = speakerDraft.trim();
		mutateTargetFormatProps((fp) => {
			fp.speaker = trimmed || undefined;
		}, 'Set speaker');
	}

	function toggleBackground(): void {
		const nextVal = currentIsBackground !== true;
		mutateTargetFormatProps((fp) => {
			fp.isBackground = nextVal ? true : undefined;
		}, 'Toggle background vocal');
	}

	function updateStyle(patch: Partial<LineStyleOverride>, label: string): void {
		mutateTargetFormatProps((fp) => {
			fp.style = { ...(fp.style ?? {}), ...patch };
		}, label);
	}

	function clearStyle(): void {
		mutateTargetFormatProps((fp) => {
			delete fp.style;
		}, 'Reset line style');
	}

	function handleWordsChange(words: WordTiming[] | undefined, label: string): void {
		if (!singleLine) return;
		mutateTargetFormatProps((fp) => {
			fp.words = words;
		}, label);
	}
</script>

<aside
	aria-label="Line properties inspector"
	class="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-slate-800 bg-[#10141e] text-xs text-slate-200 {className}"
>
	<!-- Header -->
	<div class="flex items-center justify-between border-b border-slate-800 bg-[#141926] px-3 py-2">
		<div class="flex items-center gap-1.5">
			<SlidersHorizontal class="h-3.5 w-3.5 text-cyan-400" />
			<h2 class="text-xs font-semibold text-slate-100">インスペクタ</h2>
		</div>
		{#if targetLines.length > 0}
			<span class="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
				{isMulti ? `${targetLines.length} 行一括編集` : '単一行'}
			</span>
		{/if}
	</div>

	{#if targetLines.length === 0}
		<div class="flex flex-1 items-center justify-center p-6 text-center text-xs text-slate-500">
			タイムラインまたはテーブルから歌詞行を選択すると、タイミング・配置・話者・単語タイムスタンプを編集できます。
		</div>
	{:else}
		<div class="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
			<!-- 1. Timing Section -->
			<section class="space-y-2.5">
				<div class="flex items-center justify-between">
					<h3 class="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
						タイミング
					</h3>
					{#if singleLine?.confidence !== undefined}
						<span
							class="rounded px-1.5 py-0.5 font-mono text-[10px] {singleLine.confidence < 0.5
								? 'bg-amber-500/20 text-amber-300'
								: 'bg-emerald-500/15 text-emerald-300'}"
							title="AI alignment confidence score"
						>
							信頼度 {Math.round(singleLine.confidence * 100)}%
						</span>
					{/if}
				</div>

				<!-- Start timestamp -->
				<div class="space-y-1.5 rounded-md border border-slate-800 bg-slate-950/60 p-2">
					<div class="flex items-center justify-between gap-1.5">
						<span class="text-[11px] text-slate-400">開始時刻</span>
						{#if singleLine}
							<div class="flex items-center gap-1">
								<input
									type="text"
									aria-label="Start timestamp"
									bind:value={startDraft}
									class="w-24 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-cyan-300 focus:border-cyan-400 focus:outline-none"
									onkeydown={(e) => {
										if (e.key === 'Enter') {
											e.preventDefault();
											commitStartInput();
										}
									}}
									onblur={commitStartInput}
								/>
								<button
									type="button"
									class="inline-flex items-center gap-1 rounded border border-cyan-500/50 bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-medium text-cyan-200 hover:bg-cyan-500/25"
									title="Set start timestamp to current playhead (I)"
									onclick={setStartToPlayhead}
								>
									<Crosshair class="h-3 w-3" />
									<span>I</span>
								</button>
							</div>
						{/if}
					</div>
					<div class="grid grid-cols-6 gap-1">
						{#each NUDGE_DELTAS as delta (delta)}
							<button
								type="button"
								class="rounded border border-slate-800 bg-slate-900 py-0.5 font-mono text-[10px] text-slate-300 transition hover:border-cyan-500/60 hover:text-white"
								onclick={() => nudgeStart(delta)}
							>
								{delta > 0 ? `+${delta}` : delta}
							</button>
						{/each}
					</div>
				</div>

				<!-- End timestamp -->
				<div class="space-y-1.5 rounded-md border border-slate-800 bg-slate-950/60 p-2">
					<div class="flex items-center justify-between gap-1.5">
						<span class="text-[11px] text-slate-400">終了時刻 (任意)</span>
						<div class="flex items-center gap-1">
							{#if singleLine}
								<input
									type="text"
									aria-label="End timestamp"
									placeholder="open"
									bind:value={endDraft}
									class="w-24 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-200 placeholder-slate-600 focus:border-cyan-400 focus:outline-none"
									onkeydown={(e) => {
										if (e.key === 'Enter') {
											e.preventDefault();
											commitEndInput();
										}
									}}
									onblur={commitEndInput}
								/>
								<button
									type="button"
									class="inline-flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/25"
									title="Set end timestamp to current playhead (O)"
									onclick={setEndToPlayhead}
								>
									<Crosshair class="h-3 w-3" />
									<span>O</span>
								</button>
							{/if}
							<button
								type="button"
								class="rounded border border-slate-700 bg-slate-900 p-1 text-slate-400 hover:border-rose-500/60 hover:text-rose-300"
								title="Clear end timestamp"
								aria-label="Clear end timestamp"
								onclick={clearEndTimestamp}
							>
								<X class="h-3 w-3" />
							</button>
						</div>
					</div>
					<div class="grid grid-cols-6 gap-1">
						{#each NUDGE_DELTAS as delta (delta)}
							<button
								type="button"
								class="rounded border border-slate-800 bg-slate-900 py-0.5 font-mono text-[10px] text-slate-300 transition hover:border-emerald-500/60 hover:text-white"
								onclick={() => nudgeEnd(delta)}
							>
								{delta > 0 ? `+${delta}` : delta}
							</button>
						{/each}
					</div>
				</div>
			</section>

			<!-- 2. Lyrics Text (Single selection) -->
			{#if singleLine}
				<section class="space-y-1.5">
					<label for="inspector-lyrics-text" class="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
						歌詞テキスト
					</label>
					<textarea
						id="inspector-lyrics-text"
						rows="3"
						bind:value={textDraft}
						placeholder="歌詞を入力（複数行可）…"
						class="w-full resize-y rounded-md border border-slate-700/80 bg-slate-950 px-2.5 py-1.5 text-xs leading-relaxed text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
						onblur={commitTextDraft}
						onkeydown={(e) => {
							if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
								e.preventDefault();
								commitTextDraft();
							}
						}}
					></textarea>
				</section>
			{/if}

			<!-- 3. Format-Specific Properties -->
			<section class="space-y-3 border-t border-slate-800 pt-3">
				<h3 class="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
					形式固有プロパティ (VTT / ASS / TTML / ELRC)
				</h3>

				<!-- Horizontal & Vertical Alignment -->
				<div class="grid grid-cols-2 gap-2">
					<div>
						<span class="mb-1 block text-[10px] text-slate-400">水平配置</span>
						<div class="grid grid-cols-4 gap-0.5 rounded-md border border-slate-800 bg-slate-950 p-0.5">
							<button
								type="button"
								class="flex items-center justify-center rounded py-1 text-[10px] transition {currentAlign ===
								undefined
									? 'bg-cyan-500/20 text-cyan-200'
									: 'text-slate-400 hover:text-slate-200'}"
								title="Unset (default)"
								onclick={() => setHorizontalAlign(undefined)}
							>
								—
							</button>
							<button
								type="button"
								class="flex items-center justify-center rounded py-1 transition {currentAlign ===
								'left'
									? 'bg-cyan-500/20 text-cyan-200'
									: 'text-slate-400 hover:text-slate-200'}"
								title="Left"
								aria-label="Align left"
								onclick={() => setHorizontalAlign('left')}
							>
								<TextAlignStart class="h-3.5 w-3.5" />
							</button>
							<button
								type="button"
								class="flex items-center justify-center rounded py-1 transition {currentAlign ===
								'center'
									? 'bg-cyan-500/20 text-cyan-200'
									: 'text-slate-400 hover:text-slate-200'}"
								title="Center"
								aria-label="Align center"
								onclick={() => setHorizontalAlign('center')}
							>
								<TextAlignCenter class="h-3.5 w-3.5" />
							</button>
							<button
								type="button"
								class="flex items-center justify-center rounded py-1 transition {currentAlign ===
								'right'
									? 'bg-cyan-500/20 text-cyan-200'
									: 'text-slate-400 hover:text-slate-200'}"
								title="Right"
								aria-label="Align right"
								onclick={() => setHorizontalAlign('right')}
							>
								<TextAlignEnd class="h-3.5 w-3.5" />
							</button>
						</div>
					</div>

					<div>
						<span class="mb-1 block text-[10px] text-slate-400">垂直配置</span>
						<div class="grid grid-cols-4 gap-0.5 rounded-md border border-slate-800 bg-slate-950 p-0.5">
							<button
								type="button"
								class="flex items-center justify-center rounded py-1 text-[10px] transition {currentVerticalAlign ===
								undefined
									? 'bg-cyan-500/20 text-cyan-200'
									: 'text-slate-400 hover:text-slate-200'}"
								title="Unset (default)"
								onclick={() => setVerticalAlign(undefined)}
							>
								—
							</button>
							<button
								type="button"
								class="flex items-center justify-center rounded py-1 transition {currentVerticalAlign ===
								'top'
									? 'bg-cyan-500/20 text-cyan-200'
									: 'text-slate-400 hover:text-slate-200'}"
								title="Top"
								aria-label="Align top"
								onclick={() => setVerticalAlign('top')}
							>
								<AlignVerticalJustifyStart class="h-3.5 w-3.5" />
							</button>
							<button
								type="button"
								class="flex items-center justify-center rounded py-1 transition {currentVerticalAlign ===
								'middle'
									? 'bg-cyan-500/20 text-cyan-200'
									: 'text-slate-400 hover:text-slate-200'}"
								title="Middle"
								aria-label="Align middle"
								onclick={() => setVerticalAlign('middle')}
							>
								<AlignVerticalJustifyCenter class="h-3.5 w-3.5" />
							</button>
							<button
								type="button"
								class="flex items-center justify-center rounded py-1 transition {currentVerticalAlign ===
								'bottom'
									? 'bg-cyan-500/20 text-cyan-200'
									: 'text-slate-400 hover:text-slate-200'}"
								title="Bottom"
								aria-label="Align bottom"
								onclick={() => setVerticalAlign('bottom')}
							>
								<AlignVerticalJustifyEnd class="h-3.5 w-3.5" />
							</button>
						</div>
					</div>
				</div>

				<!-- Speaker & Background chorus -->
				<div class="flex items-end gap-2">
					<div class="flex-1">
						<label for="inspector-speaker" class="mb-1 flex items-center gap-1 text-[10px] text-slate-400">
							<User class="h-3 w-3" />
							<span>話者 / パート名</span>
						</label>
						<input
							id="inspector-speaker"
							type="text"
							list="studio-speaker-suggestions"
							placeholder={currentSpeaker === 'mixed' ? '(混在)' : '例: Vocal A / Chorus'}
							bind:value={speakerDraft}
							class="w-full rounded border border-slate-700/80 bg-slate-950 px-2 py-1 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
							onchange={commitSpeaker}
							onkeydown={(e) => {
								if (e.key === 'Enter') {
									e.preventDefault();
									commitSpeaker();
								}
							}}
						/>
						<datalist id="studio-speaker-suggestions">
							{#each existingSpeakers as sp (sp)}
								<option value={sp}></option>
							{/each}
						</datalist>
					</div>

					<button
						type="button"
						class="inline-flex h-7 items-center gap-1.5 rounded border px-2.5 text-[11px] font-medium transition {currentIsBackground ===
						true
							? 'border-indigo-500/70 bg-indigo-500/20 text-indigo-200'
							: 'border-slate-700/80 bg-slate-950 text-slate-400 hover:text-slate-200'}"
						aria-pressed={currentIsBackground === true}
						title="Mark line as background chorus (TTML / ASS)"
						onclick={toggleBackground}
					>
						<span>BG コーラス</span>
					</button>
				</div>

				<!-- ASS Style Overrides -->
				<div class="space-y-2 rounded-md border border-slate-800 bg-slate-950/60 p-2">
					<div class="flex items-center justify-between">
						<span class="text-[10px] font-medium text-slate-400">ASS スタイル上書き (任意)</span>
						{#if currentColor || currentSecondaryColor || currentFontSize}
							<button
								type="button"
								class="inline-flex items-center gap-0.5 text-[10px] text-slate-400 hover:text-rose-300"
								onclick={clearStyle}
							>
								<RotateCcw class="h-2.5 w-2.5" />
								リセット
							</button>
						{/if}
					</div>

					<div class="grid grid-cols-3 gap-2">
						<!-- Primary color -->
						<label class="block">
							<span class="mb-0.5 block text-[10px] text-slate-500">メイン色</span>
							<div class="flex items-center gap-1 rounded border border-slate-800 bg-slate-900 px-1 py-0.5">
								<input
									type="color"
									aria-label="Primary color"
									value={currentColor && currentColor !== 'mixed' ? currentColor : '#ffffff'}
									class="h-4 w-5 cursor-pointer border-0 bg-transparent p-0"
									onchange={(e) => updateStyle({ color: e.currentTarget.value }, 'Set line color')}
								/>
								<input
									type="text"
									placeholder="#FFFFFF"
									value={currentColor === 'mixed' ? '' : (currentColor ?? '')}
									class="min-w-0 flex-1 bg-transparent font-mono text-[10px] text-slate-200 placeholder-slate-600 focus:outline-none"
									onchange={(e) =>
										updateStyle({ color: e.currentTarget.value || undefined }, 'Set line color')}
								/>
							</div>
						</label>

						<!-- Secondary color (karaoke) -->
						<label class="block">
							<span class="mb-0.5 block text-[10px] text-slate-500">セカンダリ色</span>
							<div class="flex items-center gap-1 rounded border border-slate-800 bg-slate-900 px-1 py-0.5">
								<input
									type="color"
									aria-label="Secondary karaoke color"
									value={currentSecondaryColor && currentSecondaryColor !== 'mixed'
										? currentSecondaryColor
										: '#22d3ee'}
									class="h-4 w-5 cursor-pointer border-0 bg-transparent p-0"
									onchange={(e) =>
										updateStyle(
											{ secondaryColor: e.currentTarget.value },
											'Set secondary color'
										)}
								/>
								<input
									type="text"
									placeholder="#22D3EE"
									value={currentSecondaryColor === 'mixed' ? '' : (currentSecondaryColor ?? '')}
									class="min-w-0 flex-1 bg-transparent font-mono text-[10px] text-slate-200 placeholder-slate-600 focus:outline-none"
									onchange={(e) =>
										updateStyle(
											{ secondaryColor: e.currentTarget.value || undefined },
											'Set secondary color'
										)}
								/>
							</div>
						</label>

						<!-- Font size -->
						<label class="block">
							<span class="mb-0.5 block text-[10px] text-slate-500">フォント (px)</span>
							<input
								type="number"
								min="8"
								max="200"
								placeholder={currentFontSize === 'mixed' ? '混在' : '既定'}
								value={currentFontSize === 'mixed' || currentFontSize === undefined
									? ''
									: currentFontSize}
								class="w-full rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-200 placeholder-slate-600 focus:border-cyan-400 focus:outline-none"
								onchange={(e) => {
									const raw = e.currentTarget.value.trim();
									const num = raw === '' ? undefined : Number(raw);
									updateStyle(
										{ fontSize: num && Number.isFinite(num) ? num : undefined },
										'Set font size'
									);
								}}
							/>
						</label>
					</div>
				</div>
			</section>

			<!-- 4. Word Timing Editor (Single selection) -->
			{#if singleLine}
				<section class="border-t border-slate-800 pt-3">
					<WordTimingEditor
						line={singleLine}
						currentMs={playbackStore.currentMs}
						nextLineTimestamp={singleLineNextTimestamp}
						durationMs={playbackStore.durationMs || projectStore.project?.durationMs || 0}
						onChange={handleWordsChange}
						onSeek={(ms) => playbackStore.seek(ms)}
					/>
				</section>
			{/if}
		</div>
	{/if}
</aside>
