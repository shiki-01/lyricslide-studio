<script lang="ts">
	import {
		AlertTriangle,
		ArrowLeft,
		ArrowRight,
		Check,
		CheckCheck,
		Filter,
		Sparkles,
		Undo2,
		X
	} from '@lucide/svelte';
	import { formatMsToTimestamp } from '$lib/formats/timestamp';
	import { projectStore } from '$lib/stores/projectStore.svelte';
	import type { AlignedLine } from '$lib/types/api';
	import type { StudioLyricsLine } from '$lib/types/lyrics';
	import {
		DEFAULT_LOW_CONFIDENCE_THRESHOLD,
		applyAlignMerge,
		applyQuickSelection,
		buildAlignDiffRows,
		isUnassignedLine,
		type AlignQuickSelectPreset,
		type DiffRow
	} from './alignMerge';

	export interface AlignDiffMeta {
		engine?: string;
		model?: string;
		durationMs?: number;
		hasVocals?: boolean;
		vocalsLoaded?: boolean;
		vocalsWarning?: string | null;
		vadSegmentCount?: number;
	}

	export interface AlignDiffModalProps {
		open: boolean;
		existingLines: StudioLyricsLine[];
		alignedLines: AlignedLine[];
		meta?: AlignDiffMeta;
		defaultIncludeWords?: boolean;
		/** When true, opens with "行の時刻は固定し、単語タイミングのみ反映" pre-checked. */
		defaultWordsOnly?: boolean;
		lowConfidenceThreshold?: number;
		/** False when the project's line count changed since the job was submitted — disables id-less index-fallback matching. */
		allowIndexFallback?: boolean;
		onApply?: (
			mergedLines: StudioLyricsLine[],
			stats: { appliedCount: number; includeWords: boolean }
		) => void;
		onBack?: () => void;
		onClose: () => void;
	}

	let {
		open,
		existingLines,
		alignedLines,
		meta,
		defaultIncludeWords = true,
		defaultWordsOnly = false,
		lowConfidenceThreshold = DEFAULT_LOW_CONFIDENCE_THRESHOLD,
		allowIndexFallback = true,
		onApply,
		onBack,
		onClose
	}: AlignDiffModalProps = $props();

	let diffRows = $state<DiffRow[]>([]);
	let includeWords = $state(true);
	let wordsOnly = $state(false);
	let onlyLowConfidence = $state(false);

	$effect(() => {
		if (!open) return;
		diffRows = buildAlignDiffRows(existingLines, alignedLines, lowConfidenceThreshold, { allowIndexFallback });
		wordsOnly = defaultWordsOnly;
		includeWords = defaultWordsOnly ? true : defaultIncludeWords;
		onlyLowConfidence = false;
	});

	// Words-only pins line timing, so "単語タイムスタンプも反映" is forced ON and locked while it's active.
	$effect(() => {
		if (wordsOnly) {
			includeWords = true;
		}
	});

	const checkedCount = $derived(diffRows.filter((row) => row.checked).length);
	const lowConfidenceCount = $derived(diffRows.filter((row) => row.isLowConfidence).length);
	const newLineCount = $derived(diffRows.filter((row) => row.existing === undefined).length);
	const linesWithWordsCount = $derived(
		diffRows.filter((row) => row.proposed.words.length > 0).length
	);

	const visibleEntries = $derived(
		diffRows
			.map((row, arrayIndex) => ({ row, arrayIndex }))
			.filter((entry) => (!onlyLowConfidence ? true : entry.row.isLowConfidence))
	);

	function handleQuickSelect(preset: AlignQuickSelectPreset): void {
		diffRows = applyQuickSelection(diffRows, preset);
	}

	function toggleRow(arrayIndex: number): void {
		diffRows = diffRows.map((row, idx) =>
			idx === arrayIndex ? { ...row, checked: !row.checked } : row
		);
	}

	function formatDeltaMs(delta: number | null): string {
		if (delta === null) return '新規';
		if (delta === 0) return '±0ms';
		const sign = delta > 0 ? '+' : '';
		if (Math.abs(delta) >= 10_000) {
			return `${sign}${(delta / 1000).toFixed(2)}s`;
		}
		return `${sign}${delta}ms`;
	}

	function formatConfidencePct(confidence: number): string {
		if (!Number.isFinite(confidence)) return '0%';
		return `${Math.round(Math.max(0, Math.min(1, confidence)) * 100)}%`;
	}

	function handleApply(): void {
		if (checkedCount === 0) return;
		const effectiveIncludeWords = wordsOnly ? true : includeWords;
		const merged = applyAlignMerge(existingLines, diffRows, {
			includeWords: effectiveIncludeWords,
			wordsOnly
		});
		const label = wordsOnly
			? `AI 単語タイミング適用（行固定） (${checkedCount}行)`
			: `AIアライメント適用 (${checkedCount}行)`;

		if (projectStore.project) {
			projectStore.replaceLines(merged, label);
		} else {
			projectStore.createNewProject({
				lines: merged,
				durationMs: meta?.durationMs
			});
		}

		onApply?.(merged, { appliedCount: checkedCount, includeWords: effectiveIncludeWords });
		onClose();
	}

	function handleWindowKeyDown(e: KeyboardEvent): void {
		if (open && e.key === 'Escape') {
			e.preventDefault();
			onClose();
		}
	}
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

{#if open}
	<div
		role="presentation"
		class="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-xs md:items-center md:p-4"
		onclick={(e) => {
			if (e.target === e.currentTarget) {
				onClose();
			}
		}}
	>
		<div
			role="dialog"
			aria-modal="true"
			aria-labelledby="align-diff-modal-title"
			class="flex max-h-[92dvh] w-full max-w-5xl flex-col overflow-hidden rounded-t-2xl border border-slate-700 bg-[#121723] text-slate-100 shadow-2xl md:max-h-[90vh] md:rounded-xl"
		>
			<!-- Header -->
			<div
				class="flex items-center justify-between gap-3 border-b border-slate-800 bg-[#161c2b] px-5 py-3.5"
			>
				<div class="flex min-w-0 items-center gap-2.5">
					<Sparkles class="h-4 w-4 shrink-0 text-emerald-400" />
					<h2 id="align-diff-modal-title" class="truncate text-sm font-semibold">
						AI アライメント差分プレビュー＆行単位マージ
					</h2>
					{#if meta?.engine || meta?.model}
						<span
							class="hidden rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 font-mono text-[11px] text-slate-300 sm:inline-block"
						>
							{[meta.engine, meta.model].filter(Boolean).join(' · ')}
						</span>
					{/if}
				</div>
				<button
					type="button"
					class="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
					aria-label="閉じる"
					onclick={onClose}
				>
					<X class="h-4 w-4" />
				</button>
			</div>

			<!-- Status & metadata strip -->
			{#if meta?.vocalsLoaded || meta?.vocalsWarning || (meta?.vadSegmentCount ?? 0) > 0}
				<div
					class="flex flex-wrap items-center gap-2 border-b border-slate-800/80 bg-slate-950/60 px-5 py-2 text-[11px]"
				>
					{#if meta?.vocalsLoaded}
						<span
							class="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-emerald-300"
						>
							<Check class="h-3 w-3" />
							分離ボーカル音源を自動読込・保存済み
						</span>
					{/if}
					{#if (meta?.vadSegmentCount ?? 0) > 0}
						<span
							class="inline-flex items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 text-cyan-300"
						>
							VAD 区間 {meta?.vadSegmentCount}件をタイムラインへ反映済み
						</span>
					{/if}
					{#if meta?.vocalsWarning}
						<span
							class="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-amber-300"
						>
							<AlertTriangle class="h-3 w-3" />
							{meta.vocalsWarning}
						</span>
					{/if}
				</div>
			{/if}

			<!-- Quick selection & filter bar -->
			<div
				class="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-800 bg-[#141a28] px-5 py-3"
			>
				<div class="flex flex-wrap items-center gap-1.5">
					<button
						type="button"
						class="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-800"
						onclick={() => handleQuickSelect('all')}
					>
						全選択
					</button>
					<button
						type="button"
						class="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-800"
						onclick={() => handleQuickSelect('none')}
					>
						全解除
					</button>
					<button
						type="button"
						class="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-cyan-500/60 hover:bg-slate-800"
						onclick={() => handleQuickSelect('unassigned-only')}
					>
						未配置/0ms行のみ
					</button>
					<button
						type="button"
						class="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-emerald-500/60 hover:bg-slate-800"
						onclick={() => handleQuickSelect('high-confidence')}
					>
						高信頼度行のみ (&ge;{Math.round(lowConfidenceThreshold * 100)}%)
					</button>
					<button
						type="button"
						class="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition {onlyLowConfidence
							? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
							: 'border-slate-700 bg-slate-900 text-slate-300 hover:border-amber-500/50 hover:bg-slate-800'}"
						onclick={() => {
							onlyLowConfidence = !onlyLowConfidence;
						}}
					>
						<Filter class="h-3 w-3" />
						低信頼度行だけ確認
						<span
							class="rounded-full px-1.5 py-0.2 text-[10px] font-semibold {lowConfidenceCount > 0
								? 'bg-amber-500/25 text-amber-200'
								: 'bg-slate-800 text-slate-400'}"
						>
							{lowConfidenceCount}
						</span>
					</button>
				</div>

				<div class="flex flex-wrap items-center gap-1.5">
					<label
						class="inline-flex cursor-pointer items-center gap-2 rounded-md border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-xs text-cyan-100 select-none"
					>
						<input
							type="checkbox"
							class="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 accent-cyan-400"
							bind:checked={wordsOnly}
						/>
						<span>行の時刻は固定し、単語タイミングのみ反映</span>
					</label>

					<label
						class="inline-flex items-center gap-2 rounded-md border border-slate-800 bg-slate-950/70 px-2.5 py-1 text-xs select-none {wordsOnly
							? 'cursor-not-allowed text-slate-500'
							: 'cursor-pointer text-slate-200'}"
					>
						<input
							type="checkbox"
							disabled={wordsOnly}
							class="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 accent-emerald-400 disabled:opacity-60"
							checked={includeWords}
							onchange={(e) => {
								includeWords = (e.currentTarget as HTMLInputElement).checked;
							}}
						/>
						<span>単語タイムスタンプも反映{wordsOnly ? '（固定ON）' : ''}</span>
						<span class="font-mono text-[10px] text-slate-400">({linesWithWordsCount}行)</span>
					</label>
				</div>
			</div>

			<!-- Summary strip -->
			<div
				class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/70 bg-slate-950/40 px-5 py-1.5 text-[11px] text-slate-400"
			>
				<div class="flex flex-wrap items-center gap-3">
					<span>
						選択中: <strong class="font-mono text-emerald-300">{checkedCount}</strong> / {diffRows.length} 行
					</span>
					{#if newLineCount > 0}
						<span>新規行: <strong class="font-mono text-cyan-300">{newLineCount}</strong></span>
					{/if}
					{#if lowConfidenceCount > 0}
						<span class="inline-flex items-center gap-1 text-amber-300">
							<AlertTriangle class="h-3 w-3" />
							低信頼度 (&lt;{Math.round(lowConfidenceThreshold * 100)}%): {lowConfidenceCount}行
						</span>
					{/if}
				</div>
				<span class="text-slate-500">
					未チェックの既存行と形式プロパティ (speaker / align / style 等) は保持されます
				</span>
			</div>

			<!-- Diff table -->
			<div class="min-h-0 flex-1 overflow-auto">
				{#if visibleEntries.length === 0}
					<div class="flex flex-col items-center justify-center gap-2 py-16 text-sm text-slate-400">
						{#if onlyLowConfidence}
							<CheckCheck class="h-7 w-7 text-emerald-400" />
							<p>低信頼度 (&lt;{Math.round(lowConfidenceThreshold * 100)}%) の行はありません。</p>
							<button
								type="button"
								class="mt-1 rounded-md border border-slate-700 bg-slate-900 px-3 py-1 text-xs text-slate-200 hover:bg-slate-800"
								onclick={() => {
									onlyLowConfidence = false;
								}}
							>
								すべての行を表示
							</button>
						{:else}
							<p>アライメント結果が空です。</p>
						{/if}
					</div>
				{:else}
					<table class="w-full border-collapse text-left text-xs">
						<thead
							class="sticky top-0 z-10 border-b border-slate-800 bg-[#161c2b] text-[11px] font-medium text-slate-400"
						>
							<tr>
								<th class="w-10 px-3 py-2 text-center">適用</th>
								<th class="w-12 px-2 py-2 text-right">#</th>
								<th class="px-3 py-2">歌詞テキスト</th>
								<th class="w-36 px-2 py-2 font-mono">既存時刻</th>
								<th class="w-6 px-1 py-2 text-center"></th>
								<th class="w-36 px-2 py-2 font-mono">{wordsOnly ? '行時刻' : 'AI 提案時刻'}</th>
								<th class="w-24 px-2 py-2 text-right font-mono">{wordsOnly ? '単語/文字数' : '差分'}</th>
								<th class="w-20 px-2 py-2 text-right">信頼度</th>
								<th class="w-16 px-3 py-2 text-right">単語数</th>
							</tr>
						</thead>
						<tbody class="divide-y divide-slate-800/70">
							{#each visibleEntries as { row, arrayIndex } (`${row.index}-${row.id ?? 'new'}-${arrayIndex}`)}
								<tr
									class="transition-colors {row.isLowConfidence
										? 'bg-amber-500/[0.06] hover:bg-amber-500/[0.11]'
										: row.checked
											? 'bg-transparent hover:bg-slate-800/40'
											: 'bg-slate-950/50 opacity-60 hover:bg-slate-900/50'}"
								>
									<td class="px-3 py-2 text-center">
										<input
											type="checkbox"
											aria-label={`行 ${row.index + 1} を選択`}
											class="h-3.5 w-3.5 cursor-pointer rounded border-slate-600 bg-slate-900 accent-emerald-400"
											checked={row.checked}
											onchange={() => toggleRow(arrayIndex)}
										/>
									</td>
									<td class="px-2 py-2 text-right font-mono text-[11px] text-slate-500">
										{row.index + 1}
									</td>
									<td class="max-w-xs px-3 py-2">
										<div class="flex items-center gap-1.5">
											<span class="truncate font-medium text-slate-100" title={row.text}>
												{row.text}
											</span>
											{#if !row.existing}
												<span
													class="shrink-0 rounded border border-cyan-500/40 bg-cyan-500/15 px-1.5 py-0.2 text-[10px] text-cyan-300"
												>
													新規
												</span>
												{#if wordsOnly}
													<span
														class="shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.2 text-[10px] text-slate-400"
														title="行固定モードでは既存行がない新規行は適用されません"
													>
														行固定のため対象外
													</span>
												{/if}
											{/if}
											{#if row.existing?.formatProps?.speaker}
												<span
													class="shrink-0 rounded border border-violet-500/30 bg-violet-500/10 px-1.5 py-0.2 text-[10px] text-violet-300"
													title="話者プロパティを保持します"
												>
													{row.existing.formatProps.speaker}
												</span>
											{/if}
										</div>
									</td>
									<td class="px-2 py-2 font-mono text-[11px] text-slate-400">
										{#if !row.existing || isUnassignedLine(row.existing)}
											<span class="text-slate-500">
												{row.existing ? formatMsToTimestamp(row.existing.timestamp) : '—'}
												<span class="ml-1 text-[10px] text-slate-600">(未配置)</span>
											</span>
										{:else}
											<div>{formatMsToTimestamp(row.existing.timestamp)}</div>
											{#if row.existing.endTimestamp !== undefined}
												<div class="text-[10px] text-slate-500">
													– {formatMsToTimestamp(row.existing.endTimestamp)}
												</div>
											{/if}
										{/if}
									</td>
									<td class="px-1 py-2 text-center text-slate-600">
										<ArrowRight class="mx-auto h-3 w-3" />
									</td>
									<td class="px-2 py-2 font-mono text-[11px] text-emerald-300">
										{#if wordsOnly}
											<span class="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300">
												行時刻固定（変更なし）
											</span>
										{:else}
											<div>{formatMsToTimestamp(row.proposed.timestamp)}</div>
											{#if row.proposed.endTimestamp !== null}
												<div class="text-[10px] text-emerald-400/70">
													– {formatMsToTimestamp(row.proposed.endTimestamp)}
												</div>
											{/if}
										{/if}
									</td>
									<td class="px-2 py-2 text-right font-mono text-[11px]">
										{#if wordsOnly}
											<span
												class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200"
											>
												{row.proposed.words.length}単語/文字
											</span>
										{:else}
											<div
												class={row.deltaStartMs === null
													? 'text-cyan-300'
													: Math.abs(row.deltaStartMs) <= 80
														? 'text-emerald-300'
														: Math.abs(row.deltaStartMs) <= 400
															? 'text-sky-300'
															: 'text-amber-300'}
											>
												{formatDeltaMs(row.deltaStartMs)}
											</div>
											{#if row.deltaEndMs !== null}
												<div class="text-[10px] text-slate-500">
													終 {formatDeltaMs(row.deltaEndMs)}
												</div>
											{/if}
										{/if}
									</td>
									<td class="px-2 py-2 text-right">
										<span
											class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium {row.isLowConfidence
												? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
												: row.proposed.confidence >= 0.8
													? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
													: 'border-sky-500/40 bg-sky-500/15 text-sky-300'}"
										>
											{#if row.isLowConfidence}
												<AlertTriangle class="h-2.5 w-2.5" />
											{/if}
											{formatConfidencePct(row.proposed.confidence)}
										</span>
									</td>
									<td class="px-3 py-2 text-right font-mono text-[11px]">
										{#if row.proposed.words.length > 0}
											<span
												class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] {includeWords
													? 'text-slate-200'
													: 'text-slate-500 line-through'}"
											>
												{row.proposed.words.length}語
											</span>
										{:else}
											<span class="text-slate-600">-</span>
										{/if}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				{/if}
			</div>

			<!-- Footer -->
			<div
				class="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 bg-[#161c2b] px-5 py-3"
			>
				<div class="flex items-center gap-2">
					{#if onBack}
						<button
							type="button"
							class="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
							onclick={onBack}
						>
							<ArrowLeft class="h-3.5 w-3.5" />
							設定に戻る
						</button>
					{/if}
					<span class="hidden items-center gap-1 text-[11px] text-slate-400 sm:inline-flex">
						<Undo2 class="h-3 w-3 text-slate-500" />
						適用後も Ctrl+Z 1回で元に戻せます
					</span>
				</div>

				<div class="flex items-center gap-2">
					<button
						type="button"
						class="rounded-md border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
						onclick={onClose}
					>
						キャンセル
					</button>
					<button
						type="button"
						disabled={checkedCount === 0}
						class="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
						onclick={handleApply}
					>
						<Check class="h-3.5 w-3.5" />
						選択行をタイムラインへ適用 ({checkedCount}行)
					</button>
				</div>
			</div>
		</div>
	</div>
{/if}
