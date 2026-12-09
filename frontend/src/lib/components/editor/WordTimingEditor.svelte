<script lang="ts">
	import {
		Crosshair,
		Merge,
		Play,
		Plus,
		Scissors,
		Sparkles,
		Trash,
		X
	} from '@lucide/svelte';
	import { formatMsToTimestamp, parseTimestampToMs } from '$lib/formats/timestamp';
	import { ensureUniqueWordTimings } from '$lib/formats/validator';
	import type { StudioLyricsLine, WordTiming } from '$lib/types/lyrics';

	export interface WordTimingEditorProps {
		line: StudioLyricsLine;
		currentMs: number;
		nextLineTimestamp?: number;
		durationMs?: number;
		onChange: (words: WordTiming[] | undefined, label: string) => void;
		onSeek?: (ms: number) => void;
		class?: string;
	}

	let {
		line,
		currentMs,
		nextLineTimestamp,
		durationMs = 0,
		onChange,
		onSeek,
		class: className = ''
	}: WordTimingEditorProps = $props();

	let words = $derived<WordTiming[]>(line.formatProps?.words ?? []);

	let effectiveEndMs = $derived.by(() => {
		if (line.endTimestamp !== undefined && line.endTimestamp > line.timestamp) {
			return line.endTimestamp;
		}
		if (nextLineTimestamp !== undefined && nextLineTimestamp > line.timestamp) {
			return nextLineTimestamp;
		}
		if (durationMs > line.timestamp) {
			return Math.min(durationMs, line.timestamp + 4000);
		}
		return line.timestamp + 3000;
	});

	function cloneWords(list: readonly WordTiming[]): WordTiming[] {
		return list.map((w) => {
			const copy: WordTiming = { text: w.text, startMs: w.startMs };
			if (w.endMs !== undefined) copy.endMs = w.endMs;
			if (w.confidence !== undefined) copy.confidence = w.confidence;
			return copy;
		});
	}

	function generateWords(mode: 'space' | 'char'): void {
		const raw = line.text.trim();
		if (!raw) return;

		const tokens =
			mode === 'space'
				? raw.split(/\s+/).filter((t) => t.length > 0)
				: Array.from(raw.replace(/\r?\n/g, ' ')).filter((ch) => ch.trim().length > 0);

		if (tokens.length === 0) return;

		const start = line.timestamp;
		const span = Math.max(tokens.length * 50, effectiveEndMs - start);
		const step = span / tokens.length;

		const generated: WordTiming[] = tokens.map((text, i) => {
			const s = Math.round(start + i * step);
			const e = Math.max(s + 1, Math.round(start + (i + 1) * step));
			return { text, startMs: s, endMs: e };
		});

		onChange(
			generated,
			mode === 'space' ? 'Auto-generate word timings' : 'Auto-generate character timings'
		);
	}

	function updateWordText(index: number, nextText: string): void {
		const next = cloneWords(words);
		if (!next[index] || next[index].text === nextText) return;
		next[index].text = nextText;
		onChange(next, 'Edit word text');
	}

	function updateWordStart(index: number, raw: string, inputEl?: HTMLInputElement): void {
		const parsed = parseTimestampToMs(raw);
		if (parsed === null) {
			if (inputEl && words[index]) {
				inputEl.value = formatMsToTimestamp(words[index].startMs);
			}
			return;
		}
		const next = cloneWords(words);
		const target = next[index];
		if (!target) return;
		const clamped = Math.max(0, Math.round(parsed));
		target.startMs = clamped;
		if (target.endMs !== undefined && target.endMs < clamped) {
			target.endMs = clamped;
		}
		const normalized = ensureUniqueWordTimings(next);
		if (inputEl && normalized[index]) {
			inputEl.value = formatMsToTimestamp(normalized[index].startMs);
		}
		const changed = normalized.some(
			(w, i) => w.startMs !== words[i]?.startMs || w.endMs !== words[i]?.endMs
		);
		if (!changed) return;
		onChange(normalized, 'Edit word start time');
	}

	function updateWordEnd(index: number, raw: string): void {
		const next = cloneWords(words);
		const target = next[index];
		if (!target) return;
		const trimmed = raw.trim();
		if (trimmed === '') {
			if (target.endMs === undefined) return;
			delete target.endMs;
			onChange(next, 'Clear word end time');
			return;
		}
		const parsed = parseTimestampToMs(trimmed);
		if (parsed === null) return;
		const clamped = Math.max(target.startMs, Math.round(parsed));
		if (clamped === target.endMs) return;
		target.endMs = clamped;
		onChange(next, 'Edit word end time');
	}

	function setWordStartToPlayhead(index: number): void {
		const next = cloneWords(words);
		const target = next[index];
		if (!target) return;
		const ms = Math.max(0, Math.round(currentMs));
		target.startMs = ms;
		if (target.endMs !== undefined && target.endMs < ms) {
			target.endMs = ms;
		}
		const normalized = ensureUniqueWordTimings(next);
		onChange(normalized, 'Set word start to playhead');
	}

	function setWordEndToPlayhead(index: number): void {
		const next = cloneWords(words);
		const target = next[index];
		if (!target) return;
		const ms = Math.max(target.startMs, Math.round(currentMs));
		target.endMs = ms;
		onChange(next, 'Set word end to playhead');
	}

	function addWord(): void {
		const next = cloneWords(words);
		const last = next[next.length - 1];
		const startMs = last ? Math.max(last.startMs + 1, last.endMs ?? last.startMs + 250) : line.timestamp;
		const endMs = Math.max(startMs + 200, Math.min(effectiveEndMs, startMs + 400));
		next.push({ text: '', startMs, endMs });
		onChange(next, 'Add word timing');
	}

	function splitWord(index: number): void {
		const next = cloneWords(words);
		const target = next[index];
		if (!target) return;

		const chars = Array.from(target.text);
		const midChar = Math.max(1, Math.floor(chars.length / 2));
		const firstText = chars.length > 1 ? chars.slice(0, midChar).join('') : target.text;
		const secondText = chars.length > 1 ? chars.slice(midChar).join('') : '';

		const endMs = target.endMs ?? next[index + 1]?.startMs ?? target.startMs + 400;
		const midMs = Math.max(target.startMs + 1, Math.round((target.startMs + endMs) / 2));

		const first: WordTiming = {
			text: firstText,
			startMs: target.startMs,
			endMs: midMs
		};
		const second: WordTiming = {
			text: secondText,
			startMs: midMs,
			...(target.endMs !== undefined ? { endMs: Math.max(midMs, target.endMs) } : {})
		};

		next.splice(index, 1, first, second);
		onChange(ensureUniqueWordTimings(next), 'Split word timing');
	}

	function mergeWithNext(index: number): void {
		if (index < 0 || index + 1 >= words.length) return;
		const next = cloneWords(words);
		const cur = next[index];
		const following = next[index + 1];
		const needsSpace =
			cur.text.length > 0 &&
			following.text.length > 0 &&
			/[A-Za-z0-9]$/.test(cur.text) &&
			/^[A-Za-z0-9]/.test(following.text);

		const merged: WordTiming = {
			text: needsSpace ? `${cur.text} ${following.text}` : `${cur.text}${following.text}`,
			startMs: cur.startMs
		};
		if (following.endMs !== undefined) {
			merged.endMs = Math.max(cur.startMs, following.endMs);
		} else if (cur.endMs !== undefined) {
			merged.endMs = Math.max(cur.startMs, cur.endMs);
		}

		next.splice(index, 2, merged);
		onChange(next, 'Merge word timings');
	}

	function deleteWord(index: number): void {
		const next = cloneWords(words);
		next.splice(index, 1);
		onChange(next.length > 0 ? next : undefined, 'Delete word timing');
	}

	function clearAllWords(): void {
		if (words.length === 0) return;
		onChange(undefined, 'Clear word timings');
	}
</script>

<div class="space-y-2 {className}">
	<div class="flex flex-wrap items-center justify-between gap-1.5">
		<div class="flex items-center gap-1.5">
			<Sparkles class="h-3.5 w-3.5 text-emerald-400" />
			<span class="text-xs font-semibold text-slate-200">
				単語タイムスタンプ
				<span class="font-mono text-[10px] font-normal text-slate-400">({words.length})</span>
			</span>
		</div>

		<div class="flex flex-wrap items-center gap-1">
			<button
				type="button"
				class="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-emerald-500/60 hover:text-emerald-200 disabled:opacity-35"
				disabled={line.text.trim().length === 0}
				title="Auto-generate evenly spaced word timings split by spaces"
				onclick={() => generateWords('space')}
			>
				スペース分割生成
			</button>
			<button
				type="button"
				class="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-emerald-500/60 hover:text-emerald-200 disabled:opacity-35"
				disabled={line.text.trim().length === 0}
				title="Auto-generate evenly spaced timings per character (ideal for Japanese)"
				onclick={() => generateWords('char')}
			>
				文字単位生成
			</button>
			<button
				type="button"
				class="inline-flex items-center gap-0.5 rounded border border-emerald-500/50 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-200 hover:bg-emerald-500/25"
				title="Append new word timing"
				onclick={addWord}
			>
				<Plus class="h-3 w-3" />
				<span>追加</span>
			</button>
			{#if words.length > 0}
				<button
					type="button"
					class="inline-flex items-center gap-0.5 rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20"
					title="Clear all word timings on this line"
					onclick={clearAllWords}
				>
					<X class="h-3 w-3" />
					<span>全クリア</span>
				</button>
			{/if}
		</div>
	</div>

	{#if words.length === 0}
		<div class="rounded border border-dashed border-slate-800 bg-slate-950/50 px-3 py-3 text-center text-[11px] text-slate-500">
			単語タイムスタンプはありません。自動生成または「追加」で ELRC / ASS \k / VTT 向けの単語同期を作成できます。
		</div>
	{:else}
		<div class="max-h-56 space-y-1 overflow-y-auto pr-0.5">
			{#each words as word, idx (`${idx}-${word.startMs}`)}
				{@const lowConf = word.confidence !== undefined && word.confidence < 0.5}
				<div
					class="flex flex-wrap items-center gap-1 rounded border bg-slate-950/75 px-1.5 py-1 text-[11px] {lowConf
						? 'border-amber-500/50'
						: 'border-slate-800'}"
				>
					<!-- Seek to word start -->
					<button
						type="button"
						class="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-cyan-300"
						title="Seek to word start"
						aria-label="Seek to word {idx + 1}"
						onclick={() => onSeek?.(word.startMs)}
					>
						<Play class="h-3 w-3 fill-current" />
					</button>

					<!-- Word text -->
					<input
						type="text"
						aria-label="Word {idx + 1} text"
						value={word.text}
						class="min-w-[60px] flex-1 rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-100 focus:border-cyan-500 focus:outline-none"
						onchange={(e) => updateWordText(idx, e.currentTarget.value)}
					/>

					<!-- Start time + set to playhead -->
					<div class="flex items-center gap-0.5">
						<input
							type="text"
							aria-label="Word {idx + 1} start"
							value={formatMsToTimestamp(word.startMs)}
							class="w-[72px] rounded border border-slate-800 bg-slate-900 px-1 py-0.5 font-mono text-[10px] text-cyan-300 focus:border-cyan-500 focus:outline-none"
							onchange={(e) => updateWordStart(idx, e.currentTarget.value, e.currentTarget)}
						/>
						<button
							type="button"
							class="rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-cyan-300"
							title="Set start to playhead"
							aria-label="Set word {idx + 1} start to playhead"
							onclick={() => setWordStartToPlayhead(idx)}
						>
							<Crosshair class="h-3 w-3" />
						</button>
					</div>

					<span class="text-slate-600">→</span>

					<!-- End time + set to playhead -->
					<div class="flex items-center gap-0.5">
						<input
							type="text"
							aria-label="Word {idx + 1} end"
							placeholder="—"
							value={word.endMs !== undefined ? formatMsToTimestamp(word.endMs) : ''}
							class="w-[72px] rounded border border-slate-800 bg-slate-900 px-1 py-0.5 font-mono text-[10px] text-slate-300 placeholder-slate-600 focus:border-cyan-500 focus:outline-none"
							onchange={(e) => updateWordEnd(idx, e.currentTarget.value)}
						/>
						<button
							type="button"
							class="rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-emerald-300"
							title="Set end to playhead"
							aria-label="Set word {idx + 1} end to playhead"
							onclick={() => setWordEndToPlayhead(idx)}
						>
							<Crosshair class="h-3 w-3" />
						</button>
					</div>

					<!-- Split / Merge / Delete -->
					<div class="flex items-center gap-0.5 pl-0.5">
						<button
							type="button"
							class="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
							title="Split word"
							aria-label="Split word {idx + 1}"
							onclick={() => splitWord(idx)}
						>
							<Scissors class="h-3 w-3" />
						</button>
						<button
							type="button"
							class="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
							disabled={idx >= words.length - 1}
							title="Merge with next word"
							aria-label="Merge word {idx + 1} with next"
							onclick={() => mergeWithNext(idx)}
						>
							<Merge class="h-3 w-3" />
						</button>
						<button
							type="button"
							class="rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
							title="Delete word"
							aria-label="Delete word {idx + 1}"
							onclick={() => deleteWord(idx)}
						>
							<Trash class="h-3 w-3" />
						</button>
					</div>
				</div>
			{/each}
		</div>
	{/if}
</div>
