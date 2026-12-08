<script lang="ts">
	import {
		ChevronDown,
		ChevronUp,
		CircleCheck,
		OctagonX,
		Play,
		Plus,
		Replace,
		Search,
		Sparkles,
		TextAlignCenter,
		TextAlignEnd,
		TextAlignStart,
		Trash,
		TriangleExclamationPoint,
		User,
		Wrench,
		X
	} from '@lucide/svelte';
	import { formatMsToTimestamp, parseTimestampToMs } from '$lib/formats/timestamp';
	import { autoFixLines, validateLines, type ValidationIssue } from '$lib/formats/validator';
	import { cloneLines } from '$lib/stores/lineOperations';
	import { playbackStore } from '$lib/stores/playbackStore.svelte';
	import { projectStore, type SelectionMode } from '$lib/stores/projectStore.svelte';
	import type { StudioLyricsLine } from '$lib/types/lyrics';

	export interface LyricsTableProps {
		/** Optional extra CSS classes. */
		class?: string;
	}

	let { class: className = '' }: LyricsTableProps = $props();

	// Search & Replace state
	let showReplace = $state(false);
	let searchQuery = $state('');
	let replaceQuery = $state('');
	let caseSensitive = $state(false);
	let activeMatchIdx = $state(0);

	// Validation drawer state
	let showIssuesList = $state(false);

	// Inline editing state
	type EditField = 'start' | 'end' | 'text';
	let editingCell = $state<{ lineId: string; field: EditField } | null>(null);
	let editDraft = $state('');
	let editError = $state<string | null>(null);
	let editInputEl: HTMLInputElement | HTMLTextAreaElement | undefined = $state();

	// Row element references for auto-scroll
	let rowElements = new Map<string, HTMLTableRowElement>();
	let lastAutoScrolledLineId = $state<string | null>(null);

	function registerRow(node: HTMLTableRowElement, lineId: string) {
		rowElements.set(lineId, node);
		return {
			update(nextId: string) {
				if (nextId !== lineId) {
					rowElements.delete(lineId);
					lineId = nextId;
					rowElements.set(lineId, node);
				}
			},
			destroy() {
				rowElements.delete(lineId);
			}
		};
	}

	let lines = $derived(projectStore.lines);

	let validationIssues = $derived<ValidationIssue[]>(validateLines(lines));
	let errorCount = $derived(validationIssues.filter((i) => i.severity === 'error').length);
	let warningCount = $derived(validationIssues.filter((i) => i.severity === 'warning').length);

	let issuesByLineId = $derived.by(() => {
		const map = new Map<string, ValidationIssue[]>();
		for (const issue of validationIssues) {
			if (!issue.lineId) continue;
			const list = map.get(issue.lineId);
			if (list) list.push(issue);
			else map.set(issue.lineId, [issue]);
		}
		return map;
	});

	// Active playback line (latest line with timestamp <= currentMs and not past endTimestamp)
	let playingLineId = $derived.by<string | null>(() => {
		const ms = playbackStore.currentMs;
		let candidate: StudioLyricsLine | null = null;
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			if (line.timestamp <= ms) {
				candidate = line;
			} else {
				break;
			}
		}
		if (!candidate) return null;
		if (candidate.endTimestamp !== undefined && ms >= candidate.endTimestamp) {
			return null;
		}
		return candidate.id;
	});

	// Search matches
	let matchedLineIds = $derived.by<string[]>(() => {
		const q = searchQuery;
		if (!q) return [];
		const needle = caseSensitive ? q : q.toLowerCase();
		const matched: string[] = [];
		for (const line of lines) {
			const haystack = caseSensitive ? line.text : line.text.toLowerCase();
			if (haystack.includes(needle)) {
				matched.push(line.id);
			}
		}
		return matched;
	});

	let matchedLineIdSet = $derived(new Set(matchedLineIds));

	// Clamp activeMatchIdx when matches change
	$effect(() => {
		if (matchedLineIds.length === 0) {
			activeMatchIdx = 0;
		} else if (activeMatchIdx >= matchedLineIds.length) {
			activeMatchIdx = 0;
		}
	});

	// Auto-scroll active playing row into view during playback
	$effect(() => {
		const id = playingLineId;
		if (!playbackStore.isPlaying || !id || editingCell !== null) return;
		if (id === lastAutoScrolledLineId) return;
		lastAutoScrolledLineId = id;
		const row = rowElements.get(id);
		row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
	});

	// Focus inline input when editing begins
	$effect(() => {
		if (editingCell && editInputEl) {
			editInputEl.focus();
			if (editInputEl instanceof HTMLInputElement) {
				editInputEl.select();
			}
		}
	});

	function scrollToLine(lineId: string): void {
		const row = rowElements.get(lineId);
		row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
	}

	function jumpToMatch(nextIndex: number): void {
		if (matchedLineIds.length === 0) return;
		const wrapped = ((nextIndex % matchedLineIds.length) + matchedLineIds.length) % matchedLineIds.length;
		activeMatchIdx = wrapped;
		const lineId = matchedLineIds[wrapped];
		projectStore.selectLine(lineId, 'replace');
		scrollToLine(lineId);
	}

	function escapeRegExp(str: string): string {
		return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	}

	function handleReplaceCurrent(): void {
		if (!searchQuery || matchedLineIds.length === 0) return;
		const targetId = matchedLineIds[activeMatchIdx] ?? matchedLineIds[0];
		const target = lines.find((l) => l.id === targetId);
		if (!target) return;

		const re = new RegExp(escapeRegExp(searchQuery), caseSensitive ? 'g' : 'gi');
		const nextText = target.text.replace(re, replaceQuery);
		if (nextText !== target.text) {
			projectStore.updateLineText(target.id, nextText, 'Replace text');
		}
	}

	function handleReplaceAll(): void {
		if (!searchQuery || matchedLineIds.length === 0) return;
		const re = new RegExp(escapeRegExp(searchQuery), caseSensitive ? 'g' : 'gi');
		let changed = false;
		const nextLines = cloneLines(lines).map((line) => {
			const replaced = line.text.replace(re, replaceQuery);
			if (replaced !== line.text) {
				changed = true;
				return { ...line, text: replaced };
			}
			return line;
		});
		if (changed) {
			projectStore.replaceLines(nextLines, 'Replace all text');
		}
	}

	function handleAutoFix(): void {
		const fixed = autoFixLines(lines);
		projectStore.replaceLines(fixed, 'Auto-fix validation issues');
	}

	function handleRowClick(e: MouseEvent, lineId: string): void {
		let mode: SelectionMode = 'replace';
		if (e.shiftKey) mode = 'range';
		else if (e.ctrlKey || e.metaKey) mode = 'toggle';
		projectStore.selectLine(lineId, mode);
	}

	function startEdit(line: StudioLyricsLine, field: EditField): void {
		editError = null;
		editingCell = { lineId: line.id, field };
		if (field === 'start') {
			editDraft = formatMsToTimestamp(line.timestamp);
		} else if (field === 'end') {
			editDraft = line.endTimestamp !== undefined ? formatMsToTimestamp(line.endTimestamp) : '';
		} else {
			editDraft = line.text;
		}
	}

	function cancelEdit(): void {
		editingCell = null;
		editError = null;
	}

	function commitEdit(): void {
		if (!editingCell) return;
		const { lineId, field } = editingCell;
		const line = lines.find((l) => l.id === lineId);
		if (!line) {
			editingCell = null;
			return;
		}

		if (field === 'text') {
			editingCell = null;
			if (editDraft !== line.text) {
				projectStore.updateLineText(lineId, editDraft, 'Edit line text');
			}
			return;
		}

		if (field === 'start') {
			const parsed = parseTimestampToMs(editDraft);
			if (parsed === null) {
				editError = 'Invalid timestamp';
				return;
			}
			editingCell = null;
			editError = null;
			if (parsed !== line.timestamp) {
				projectStore.moveOrResizeLine(
					lineId,
					parsed,
					line.endTimestamp !== undefined ? line.endTimestamp : null,
					{ preventOverlap: false },
					'Edit start timestamp'
				);
			}
			return;
		}

		// field === 'end'
		const trimmed = editDraft.trim();
		if (trimmed === '') {
			editingCell = null;
			editError = null;
			if (line.endTimestamp !== undefined) {
				projectStore.moveOrResizeLine(
					lineId,
					line.timestamp,
					null,
					{ preventOverlap: false },
					'Clear end timestamp'
				);
			}
			return;
		}

		const parsed = parseTimestampToMs(trimmed);
		if (parsed === null) {
			editError = 'Invalid timestamp';
			return;
		}
		editingCell = null;
		editError = null;
		if (parsed !== line.endTimestamp) {
			projectStore.moveOrResizeLine(
				lineId,
				line.timestamp,
				Math.max(line.timestamp + 1, parsed),
				{ preventOverlap: true },
				'Edit end timestamp'
			);
		}
	}

	function clearEndTimestamp(e: MouseEvent, line: StudioLyricsLine): void {
		e.stopPropagation();
		projectStore.moveOrResizeLine(
			line.id,
			line.timestamp,
			null,
			{ preventOverlap: false },
			'Clear end timestamp'
		);
	}

	function deleteSingleLine(e: MouseEvent, lineId: string): void {
		e.stopPropagation();
		const remaining = cloneLines(lines).filter((l) => l.id !== lineId);
		projectStore.replaceLines(remaining, 'Delete line');
	}

	function formatDuration(line: StudioLyricsLine, nextLine: StudioLyricsLine | undefined): {
		label: string;
		isOpen: boolean;
	} {
		if (line.endTimestamp !== undefined) {
			const durMs = Math.max(0, line.endTimestamp - line.timestamp);
			return { label: `${(durMs / 1000).toFixed(2)}s`, isOpen: false };
		}
		if (nextLine) {
			const durMs = Math.max(0, nextLine.timestamp - line.timestamp);
			return { label: `~${(durMs / 1000).toFixed(2)}s`, isOpen: true };
		}
		return { label: 'open', isOpen: true };
	}

	function handleAddLineAtPlayhead(): void {
		const id = projectStore.addLine(
			{ timestamp: Math.round(playbackStore.currentMs), text: '' },
			'Add line'
		);
		if (id) {
			const added = projectStore.lines.find((l) => l.id === id);
			if (added) {
				startEdit(added, 'text');
			}
		}
	}
</script>

<section
	aria-label="Lyrics lines table"
	class="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-slate-800 bg-[#10141e] {className}"
>
	<!-- Top bar 1: Search & Replace -->
	<div class="flex flex-wrap items-center gap-1.5 border-b border-slate-800 bg-[#141926] px-2.5 py-1.5 text-xs">
		<div class="relative flex min-w-[160px] flex-1 items-center">
			<Search class="pointer-events-none absolute left-2 h-3.5 w-3.5 text-slate-500" />
			<input
				type="text"
				placeholder="歌詞を検索…"
				aria-label="Search lyrics"
				bind:value={searchQuery}
				class="w-full rounded border border-slate-700/80 bg-slate-950 py-1 pr-14 pl-7 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
				onkeydown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						jumpToMatch(e.shiftKey ? activeMatchIdx - 1 : activeMatchIdx + 1);
					}
				}}
			/>
			{#if searchQuery}
				<span class="pointer-events-none absolute right-6 font-mono text-[10px] text-slate-400">
					{matchedLineIds.length > 0 ? `${activeMatchIdx + 1}/${matchedLineIds.length}` : '0'}
				</span>
				<button
					type="button"
					class="absolute right-1.5 text-slate-500 hover:text-slate-200"
					aria-label="Clear search"
					onclick={() => (searchQuery = '')}
				>
					<X class="h-3 w-3" />
				</button>
			{/if}
		</div>

		<button
			type="button"
			class="rounded border px-1.5 py-1 font-mono text-[10px] transition {caseSensitive
				? 'border-cyan-500/70 bg-cyan-500/15 text-cyan-300'
				: 'border-slate-700/80 bg-slate-950 text-slate-400 hover:text-slate-200'}"
			title="Case sensitive"
			aria-pressed={caseSensitive}
			onclick={() => (caseSensitive = !caseSensitive)}
		>
			Aa
		</button>

		<div class="flex items-center gap-0.5">
			<button
				type="button"
				class="rounded border border-slate-700/80 bg-slate-950 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-35"
				disabled={matchedLineIds.length === 0}
				title="Previous match"
				aria-label="Previous match"
				onclick={() => jumpToMatch(activeMatchIdx - 1)}
			>
				<ChevronUp class="h-3.5 w-3.5" />
			</button>
			<button
				type="button"
				class="rounded border border-slate-700/80 bg-slate-950 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-35"
				disabled={matchedLineIds.length === 0}
				title="Next match"
				aria-label="Next match"
				onclick={() => jumpToMatch(activeMatchIdx + 1)}
			>
				<ChevronDown class="h-3.5 w-3.5" />
			</button>
		</div>

		<button
			type="button"
			class="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] transition {showReplace
				? 'border-cyan-500/70 bg-cyan-500/15 text-cyan-300'
				: 'border-slate-700/80 bg-slate-950 text-slate-300 hover:text-white'}"
			aria-expanded={showReplace}
			onclick={() => (showReplace = !showReplace)}
		>
			<Replace class="h-3 w-3" />
			<span>置換</span>
		</button>

		<button
			type="button"
			class="ml-auto inline-flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/25"
			title="Add new line at current playhead"
			onclick={handleAddLineAtPlayhead}
		>
			<Plus class="h-3 w-3" />
			<span>行追加</span>
		</button>
	</div>

	{#if showReplace}
		<div class="flex flex-wrap items-center gap-1.5 border-b border-slate-800 bg-[#121723] px-2.5 py-1.5 text-xs">
			<input
				type="text"
				placeholder="置換後のテキスト…"
				aria-label="Replacement text"
				bind:value={replaceQuery}
				class="min-w-[160px] flex-1 rounded border border-slate-700/80 bg-slate-950 px-2 py-1 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
			/>
			<button
				type="button"
				class="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800 disabled:opacity-35"
				disabled={!searchQuery || matchedLineIds.length === 0}
				onclick={handleReplaceCurrent}
			>
				置換
			</button>
			<button
				type="button"
				class="rounded border border-cyan-500/60 bg-cyan-500/15 px-2 py-1 text-[11px] text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-35"
				disabled={!searchQuery || matchedLineIds.length === 0}
				onclick={handleReplaceAll}
			>
				すべて置換 ({matchedLineIds.length})
			</button>
		</div>
	{/if}

	<!-- Top bar 2: Validation status bar -->
	<div class="flex items-center justify-between gap-2 border-b border-slate-800 bg-[#0d111a] px-2.5 py-1 text-[11px]">
		<div class="flex items-center gap-2">
			{#if errorCount === 0 && warningCount === 0}
				<span class="inline-flex items-center gap-1 text-emerald-400">
					<CircleCheck class="h-3.5 w-3.5" />
					<span>検証 OK ({lines.length} 行)</span>
				</span>
			{:else}
				<button
					type="button"
					class="inline-flex items-center gap-2 rounded px-1 py-0.5 hover:bg-slate-800/80"
					onclick={() => (showIssuesList = !showIssuesList)}
				>
					{#if errorCount > 0}
						<span class="inline-flex items-center gap-1 font-medium text-rose-400">
							<OctagonX class="h-3.5 w-3.5" />
							<span>Error {errorCount}</span>
						</span>
					{/if}
					{#if warningCount > 0}
						<span class="inline-flex items-center gap-1 font-medium text-amber-400">
							<TriangleExclamationPoint class="h-3.5 w-3.5" />
							<span>Warn {warningCount}</span>
						</span>
					{/if}
					<span class="text-[10px] text-slate-500">
						{showIssuesList ? '▲ 閉じる' : '▼ 詳細'}
					</span>
				</button>
			{/if}
		</div>

		{#if errorCount > 0 || warningCount > 0}
			<button
				type="button"
				class="inline-flex items-center gap-1 rounded border border-amber-500/60 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/25"
				title="Sort timestamps, remove duplicates, clamp overlapping end timestamps and word ranges"
				onclick={handleAutoFix}
			>
				<Wrench class="h-3 w-3" />
				<span>自動修正</span>
			</button>
		{/if}
	</div>

	<!-- Collapsible validation issue list -->
	{#if showIssuesList && validationIssues.length > 0}
		<div class="max-h-32 overflow-y-auto border-b border-slate-800 bg-slate-950/90 px-2 py-1 text-[11px]">
			{#each validationIssues as issue, idx (`${issue.code}-${issue.lineIndex}-${idx}`)}
				<button
					type="button"
					class="flex w-full items-center gap-2 rounded px-1.5 py-0.5 text-left hover:bg-slate-800/70"
					onclick={() => {
						if (issue.lineId) {
							projectStore.selectLine(issue.lineId, 'replace');
							scrollToLine(issue.lineId);
						}
					}}
				>
					<span
						class="shrink-0 font-mono text-[10px] font-semibold {issue.severity === 'error'
							? 'text-rose-400'
							: 'text-amber-400'}"
					>
						#{issue.lineIndex + 1}
					</span>
					<span class="truncate text-slate-300">{issue.message}</span>
				</button>
			{/each}
		</div>
	{/if}

	<!-- Table body -->
	<div class="min-h-0 flex-1 overflow-auto">
		<table class="w-full border-collapse text-left text-xs md:table">
			<thead class="sticky top-0 z-10 hidden border-b border-slate-800 bg-[#131824] text-[10px] uppercase tracking-wider text-slate-400 md:table-header-group">
				<tr>
					<th class="w-9 px-2 py-1.5 text-right font-mono">#</th>
					<th class="w-24 px-2 py-1.5 font-mono">開始</th>
					<th class="w-28 px-2 py-1.5 font-mono">終了</th>
					<th class="w-16 px-2 py-1.5 text-right font-mono">長さ</th>
					<th class="px-2 py-1.5">歌詞テキスト</th>
					<th class="w-32 px-2 py-1.5">属性</th>
					<th class="w-16 px-2 py-1.5 text-right">操作</th>
				</tr>
			</thead>
			<tbody class="flex flex-col gap-2 p-2 md:table-row-group md:gap-0 md:divide-y md:divide-slate-800/60 md:p-0">
				{#if lines.length === 0}
					<tr class="md:table-row">
						<td colspan="7" class="block px-4 py-10 text-center text-xs text-slate-500 md:table-cell">
							歌詞行がありません。「行追加」ボタンまたはタイムライン上のダブルクリックで追加できます。
						</td>
					</tr>
				{/if}

				{#each lines as line, idx (line.id)}
					{@const nextLine = idx + 1 < lines.length ? lines[idx + 1] : undefined}
					{@const isSelected = projectStore.selectedLineIds.has(line.id)}
					{@const isPlayingLine = playingLineId === line.id}
					{@const isMatch = matchedLineIdSet.has(line.id)}
					{@const isActiveMatch =
						matchedLineIds.length > 0 && matchedLineIds[activeMatchIdx] === line.id}
					{@const lineIssues = issuesByLineId.get(line.id) ?? []}
					{@const hasError = lineIssues.some((i) => i.severity === 'error')}
					{@const hasWarning = !hasError && lineIssues.length > 0}
					{@const isLowConf = line.confidence !== undefined && line.confidence < 0.5}
					{@const dur = formatDuration(line, nextLine)}
					{@const fp = line.formatProps}

					<tr
						use:registerRow={line.id}
						tabindex="0"
						class="group flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md p-2 cursor-pointer transition-colors focus:outline-none md:table-row md:flex-none md:rounded-none md:p-0 {isSelected
							? 'bg-emerald-950/45'
							: isPlayingLine
								? 'bg-cyan-950/35'
								: isActiveMatch
									? 'bg-amber-950/45'
									: isMatch
										? 'bg-amber-950/20'
										: 'bg-slate-900/40 hover:bg-slate-900/60 md:bg-transparent md:hover:bg-slate-900/75'} {hasError
							? 'border-l-2 border-l-rose-500'
							: isPlayingLine
								? 'border-l-2 border-l-cyan-400'
								: isSelected
									? 'border-l-2 border-l-emerald-400'
									: 'border-l-2 border-l-transparent'}"
						onclick={(e) => handleRowClick(e, line.id)}
						onkeydown={(e) => {
							if (e.key === 'Enter' && editingCell === null) {
								e.preventDefault();
								startEdit(line, 'text');
							}
						}}
					>
						<!-- # -->
						<td class="order-1 block shrink-0 px-1 font-mono text-[10px] text-slate-500 md:table-cell md:px-2 md:py-1.5 md:text-right md:text-[11px]">
							{idx + 1}
						</td>

						<!-- Start timestamp -->
						<td
							class="order-2 block shrink-0 px-2 py-1.5 font-mono text-[11px] tabular-nums md:table-cell"
							ondblclick={(e) => {
								e.stopPropagation();
								startEdit(line, 'start');
							}}
						>
							{#if editingCell?.lineId === line.id && editingCell.field === 'start'}
								<input
									bind:this={editInputEl}
									bind:value={editDraft}
									type="text"
									aria-label="Edit start timestamp"
									class="w-20 rounded border bg-slate-950 px-1 py-0.5 font-mono text-[11px] text-cyan-200 focus:outline-none {editError
										? 'border-rose-500'
										: 'border-cyan-400'}"
									onclick={(e) => e.stopPropagation()}
									onkeydown={(e) => {
										e.stopPropagation();
										if (e.key === 'Enter') {
											e.preventDefault();
											commitEdit();
										} else if (e.key === 'Escape') {
											e.preventDefault();
											cancelEdit();
										}
									}}
									onblur={commitEdit}
								/>
							{:else}
								<button
									type="button"
									class="rounded px-1 py-0.5 text-cyan-300 hover:bg-slate-800/80"
									title="Click to edit start timestamp"
									onclick={(e) => {
										e.stopPropagation();
										projectStore.selectLine(line.id, 'replace');
										startEdit(line, 'start');
									}}
								>
									{formatMsToTimestamp(line.timestamp)}
								</button>
							{/if}
						</td>

						<!-- End timestamp (optional + one-click clear) -->
						<td class="order-3 block shrink-0 px-2 py-1.5 font-mono text-[11px] tabular-nums md:table-cell">
							{#if editingCell?.lineId === line.id && editingCell.field === 'end'}
								<input
									bind:this={editInputEl}
									bind:value={editDraft}
									type="text"
									placeholder="mm:ss.mmm"
									aria-label="Edit end timestamp"
									class="w-20 rounded border bg-slate-950 px-1 py-0.5 font-mono text-[11px] text-slate-100 focus:outline-none {editError
										? 'border-rose-500'
										: 'border-cyan-400'}"
									onclick={(e) => e.stopPropagation()}
									onkeydown={(e) => {
										e.stopPropagation();
										if (e.key === 'Enter') {
											e.preventDefault();
											commitEdit();
										} else if (e.key === 'Escape') {
											e.preventDefault();
											cancelEdit();
										}
									}}
									onblur={commitEdit}
								/>
							{:else if line.endTimestamp !== undefined}
								<div class="inline-flex items-center gap-0.5">
									<button
										type="button"
										class="rounded px-1 py-0.5 text-slate-300 hover:bg-slate-800/80"
										title="Click to edit end timestamp"
										onclick={(e) => {
											e.stopPropagation();
											projectStore.selectLine(line.id, 'replace');
											startEdit(line, 'end');
										}}
									>
										{formatMsToTimestamp(line.endTimestamp)}
									</button>
									<button
										type="button"
										class="rounded p-0.5 text-slate-500 opacity-60 transition hover:bg-slate-800 hover:text-rose-400 group-hover:opacity-100"
										title="Clear end timestamp (make open-end)"
										aria-label="Clear end timestamp"
										onclick={(e) => clearEndTimestamp(e, line)}
									>
										<X class="h-3 w-3" />
									</button>
								</div>
							{:else}
								<button
									type="button"
									class="rounded px-1.5 py-0.5 text-slate-600 hover:bg-slate-800/80 hover:text-slate-300"
									title="Click to set explicit end timestamp"
									onclick={(e) => {
										e.stopPropagation();
										projectStore.selectLine(line.id, 'replace');
										startEdit(line, 'end');
									}}
								>
									—
								</button>
							{/if}
						</td>

						<!-- Duration -->
						<td
							class="order-4 block shrink-0 px-2 py-1.5 font-mono text-[11px] tabular-nums md:table-cell md:text-right {dur.isOpen
								? 'text-slate-500'
								: 'text-slate-300'}"
						>
							{dur.label}
						</td>

						<!-- Lyrics text (multi-line supported) -->
						<td class="order-6 block w-full basis-full px-2 py-1.5 md:order-none md:table-cell md:w-auto md:basis-auto">
							{#if editingCell?.lineId === line.id && editingCell.field === 'text'}
								<textarea
									bind:this={editInputEl}
									bind:value={editDraft}
									rows={Math.max(1, editDraft.split('\n').length)}
									aria-label="Edit lyrics text"
									class="w-full resize-y rounded border border-cyan-400 bg-slate-950 px-1.5 py-1 text-xs leading-snug text-slate-100 focus:outline-none"
									onclick={(e) => e.stopPropagation()}
									onkeydown={(e) => {
										e.stopPropagation();
										if (e.key === 'Enter' && !e.shiftKey) {
											e.preventDefault();
											commitEdit();
										} else if (e.key === 'Escape') {
											e.preventDefault();
											cancelEdit();
										}
									}}
									onblur={commitEdit}
								></textarea>
							{:else}
								<button
									type="button"
									class="block w-full rounded px-1 py-0.5 text-left whitespace-pre-wrap break-words leading-snug hover:bg-slate-800/50 {line.text
										? 'text-slate-100'
										: 'italic text-slate-500'}"
									title="Click or press Enter to edit (Shift+Enter for newline)"
									onclick={(e) => {
										if (e.shiftKey || e.ctrlKey || e.metaKey) return;
										e.stopPropagation();
										projectStore.selectLine(line.id, 'replace');
										startEdit(line, 'text');
									}}
								>
									{line.text || '(空行)'}
								</button>
							{/if}
						</td>

						<!-- Badges: align, speaker, words, confidence, validation -->
						<td class="order-7 block w-full basis-full px-2 py-1.5 md:order-none md:table-cell md:w-auto md:basis-auto">
							<div class="flex flex-wrap items-center gap-1">
								{#if hasError}
									<span
										class="inline-flex items-center text-rose-400"
										title={lineIssues.map((i) => i.message).join('\n')}
									>
										<OctagonX class="h-3.5 w-3.5" />
									</span>
								{:else if hasWarning}
									<span
										class="inline-flex items-center text-amber-400"
										title={lineIssues.map((i) => i.message).join('\n')}
									>
										<TriangleExclamationPoint class="h-3.5 w-3.5" />
									</span>
								{/if}

								{#if isLowConf}
									<span
										class="rounded bg-amber-500/20 px-1 py-0.25 font-mono text-[9px] text-amber-300"
										title="Low AI alignment confidence"
									>
										{Math.round((line.confidence ?? 0) * 100)}%
									</span>
								{/if}

								{#if fp?.align === 'left'}
									<span class="text-slate-400" title="Align left">
										<TextAlignStart class="h-3 w-3" />
									</span>
								{:else if fp?.align === 'center'}
									<span class="text-slate-400" title="Align center">
										<TextAlignCenter class="h-3 w-3" />
									</span>
								{:else if fp?.align === 'right'}
									<span class="text-slate-400" title="Align right">
										<TextAlignEnd class="h-3 w-3" />
									</span>
								{/if}

								{#if fp?.speaker}
									<span
										class="inline-flex max-w-[76px] items-center gap-0.5 truncate rounded bg-slate-800 px-1 py-0.25 text-[10px] text-cyan-300"
										title="Speaker: {fp.speaker}"
									>
										<User class="h-2.5 w-2.5 shrink-0" />
										<span class="truncate">{fp.speaker}</span>
									</span>
								{/if}

								{#if fp?.isBackground}
									<span class="rounded bg-indigo-950 px-1 text-[9px] text-indigo-300">BG</span>
								{/if}

								{#if fp?.words && fp.words.length > 0}
									<span
										class="inline-flex items-center gap-0.5 rounded bg-emerald-950/80 px-1 text-[10px] text-emerald-300"
										title="{fp.words.length} word timings"
									>
										<Sparkles class="h-2.5 w-2.5" />
										{fp.words.length}
									</span>
								{/if}
							</div>
						</td>

						<!-- Row actions: Seek & Delete -->
						<td class="order-5 block shrink-0 px-2 py-1.5 text-right md:table-cell">
							<div class="inline-flex items-center gap-0.5">
								<button
									type="button"
									class="rounded p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-cyan-300 md:p-1"
									title="Seek playhead to this line"
									aria-label="Seek to line {idx + 1}"
									onclick={(e) => {
										e.stopPropagation();
										playbackStore.seek(line.timestamp);
									}}
								>
									<Play class="h-3 w-3 fill-current" />
								</button>
								<button
									type="button"
									class="rounded p-1.5 text-slate-500 transition hover:bg-slate-800 hover:text-rose-400 md:p-1"
									title="Delete line"
									aria-label="Delete line {idx + 1}"
									onclick={(e) => deleteSingleLine(e, line.id)}
								>
									<Trash class="h-3 w-3" />
								</button>
							</div>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
</section>
