/**
 * Pure lyrics line editing, batch manipulation, verse copy/paste, and constraint-safe
 * move/resize operations.
 *
 * All functions are immutable (never mutate input arrays or line objects) and preserve
 * LyricSlide compatibility constraints:
 * - Non-negative integer millisecond timestamps
 * - Chronological ordering by `timestamp`
 * - Strictly unique `timestamp` values across lines
 * - `endTimestamp > timestamp` when present
 */

import { ensureUniqueWordTimings } from '$lib/formats/validator';
import type { LineFormatProps, StudioLyricsLine, WordTiming } from '$lib/types/lyrics';

export interface ClipboardWordOffset {
	text: string;
	startOffsetMs: number;
	endOffsetMs?: number;
	confidence?: number;
}

export interface ClipboardLineEntry {
	/** Offset from `clipboard.baseTimestampMs` (>= 0). */
	offsetMs: number;
	/** Original duration (`endTimestamp - timestamp`) if `endTimestamp` was defined. */
	durationMs?: number;
	text: string;
	confidence?: number;
	formatProps?: LineFormatProps;
	wordOffsets?: ClipboardWordOffset[];
	sourceLine: StudioLyricsLine;
}

export interface LyricsClipboard {
	baseTimestampMs: number;
	lines: StudioLyricsLine[];
	entries: ClipboardLineEntry[];
	copiedAt: number;
}

export type ScaleSpec =
	| number
	| {
			factor: number;
			anchorMs?: number;
	  }
	| {
			targetStartMs: number;
			targetEndMs: number;
	  };

export interface PasteLinesResult {
	lines: StudioLyricsLine[];
	insertedIds: string[];
}

export interface PasteTimingResult {
	lines: StudioLyricsLine[];
	updatedIds: string[];
}

export interface SplitLineResult {
	lines: StudioLyricsLine[];
	firstLineId: string;
	secondLineId: string | null;
}

export interface MergeLinesResult {
	lines: StudioLyricsLine[];
	mergedLineId: string | null;
}

export interface ClampMoveOrResizeOptions {
	durationMs?: number;
	minDurationMs?: number;
	preventOverlap?: boolean;
}

const DEFAULT_MIN_DURATION_MS = 50;

let fallbackIdCounter = 0;

export function createLineId(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	fallbackIdCounter += 1;
	return `line-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}`;
}

function toIdSet(ids: ReadonlySet<string> | readonly string[]): ReadonlySet<string> {
	return ids instanceof Set ? ids : new Set(ids);
}

export function cloneWordTiming(word: WordTiming): WordTiming {
	const copy: WordTiming = {
		text: word.text,
		startMs: word.startMs
	};
	if (word.endMs !== undefined) copy.endMs = word.endMs;
	if (word.confidence !== undefined) copy.confidence = word.confidence;
	return copy;
}

export function cloneFormatProps(props: LineFormatProps | undefined): LineFormatProps | undefined {
	if (!props) return undefined;
	const copy: LineFormatProps = {};
	if (props.align !== undefined) copy.align = props.align;
	if (props.verticalAlign !== undefined) copy.verticalAlign = props.verticalAlign;
	if (props.speaker !== undefined) copy.speaker = props.speaker;
	if (props.isBackground !== undefined) copy.isBackground = props.isBackground;
	if (props.words !== undefined) copy.words = props.words.map(cloneWordTiming);
	if (props.style !== undefined) copy.style = { ...props.style };
	return copy;
}

export function cloneLine(line: StudioLyricsLine): StudioLyricsLine {
	const copy: StudioLyricsLine = {
		id: line.id,
		timestamp: line.timestamp,
		text: line.text
	};
	if (line.endTimestamp !== undefined) copy.endTimestamp = line.endTimestamp;
	if (line.confidence !== undefined) copy.confidence = line.confidence;
	if (line.formatProps !== undefined) copy.formatProps = cloneFormatProps(line.formatProps);
	return copy;
}

export function cloneLines(lines: readonly StudioLyricsLine[]): StudioLyricsLine[] {
	return lines.map(cloneLine);
}

function shiftLineInternal(line: StudioLyricsLine, deltaMs: number): StudioLyricsLine {
	const next = cloneLine(line);
	const rawStart = Math.round(next.timestamp + deltaMs);
	const clampedStart = Math.max(0, rawStart);
	const appliedDelta = clampedStart - next.timestamp;

	next.timestamp = clampedStart;
	if (next.endTimestamp !== undefined) {
		next.endTimestamp = Math.max(clampedStart + 1, Math.round(next.endTimestamp + appliedDelta));
	}
	if (next.formatProps?.words) {
		next.formatProps.words = next.formatProps.words.map((word) => {
			const startMs = Math.max(0, Math.round(word.startMs + appliedDelta));
			const updated: WordTiming = { ...word, startMs };
			if (word.endMs !== undefined) {
				updated.endMs = Math.max(startMs, Math.round(word.endMs + appliedDelta));
			}
			return updated;
		});
	}
	return next;
}

/**
 * Sort lines chronologically and enforce non-negative, strictly unique integer timestamps.
 * When two lines collide on the same timestamp, the later line is nudged forward by `+1ms`
 * (keeping its duration and word offsets intact).
 */
export function ensureUniqueTimestamps(lines: readonly StudioLyricsLine[]): StudioLyricsLine[] {
	const indexed = lines.map((line, index) => ({
		line: cloneLine(line),
		index
	}));

	indexed.sort((a, b) => {
		const diff = a.line.timestamp - b.line.timestamp;
		return diff !== 0 ? diff : a.index - b.index;
	});

	const result: StudioLyricsLine[] = [];
	let prevTimestamp = -1;

	for (const item of indexed) {
		const cur = item.line;
		const rounded = Math.max(0, Math.round(cur.timestamp));
		const targetTimestamp = rounded <= prevTimestamp ? prevTimestamp + 1 : rounded;
		const bump = targetTimestamp - cur.timestamp;

		const adjusted = bump !== 0 ? shiftLineInternal(cur, bump) : cur;
		adjusted.timestamp = targetTimestamp;
		if (adjusted.endTimestamp !== undefined) {
			adjusted.endTimestamp = Math.max(targetTimestamp + 1, Math.round(adjusted.endTimestamp));
		}

		result.push(adjusted);
		prevTimestamp = targetTimestamp;
	}

	return result;
}

/**
 * Shift selected lines by `deltaMs`.
 * Clamps timestamps at `>= 0` and shifts `endTimestamp` and `formatProps.words` by the
 * same effective delta so each line's internal duration and word offsets stay intact.
 */
export function shiftLines(
	lines: readonly StudioLyricsLine[],
	selectedIds: ReadonlySet<string> | readonly string[],
	deltaMs: number
): StudioLyricsLine[] {
	const idSet = toIdSet(selectedIds);
	if (idSet.size === 0 || !Number.isFinite(deltaMs) || deltaMs === 0) {
		return cloneLines(lines);
	}

	const roundedDelta = Math.round(deltaMs);
	const updated = lines.map((line) =>
		idSet.has(line.id) ? shiftLineInternal(line, roundedDelta) : cloneLine(line)
	);
	return ensureUniqueTimestamps(updated);
}

/**
 * Proportionally scale timing of selected lines either by a `factor` (optionally with an
 * `anchorMs`, defaulting to the earliest selected line's timestamp) or to fit a target
 * `[targetStartMs, targetEndMs]` range. Word timings scale proportionally as well.
 */
export function scaleLines(
	lines: readonly StudioLyricsLine[],
	selectedIds: ReadonlySet<string> | readonly string[],
	factorOrTargetRange: ScaleSpec
): StudioLyricsLine[] {
	const idSet = toIdSet(selectedIds);
	if (idSet.size === 0) {
		return cloneLines(lines);
	}

	const selected = lines.filter((l) => idSet.has(l.id));
	if (selected.length === 0) {
		return cloneLines(lines);
	}

	let mapTime: (t: number) => number;

	if (typeof factorOrTargetRange === 'number') {
		if (!Number.isFinite(factorOrTargetRange) || factorOrTargetRange <= 0) {
			return cloneLines(lines);
		}
		const anchor = Math.min(...selected.map((l) => l.timestamp));
		const factor = factorOrTargetRange;
		mapTime = (t: number) => Math.max(0, Math.round(anchor + (t - anchor) * factor));
	} else if ('factor' in factorOrTargetRange) {
		const { factor, anchorMs } = factorOrTargetRange;
		if (!Number.isFinite(factor) || factor <= 0) {
			return cloneLines(lines);
		}
		const anchor = anchorMs ?? Math.min(...selected.map((l) => l.timestamp));
		mapTime = (t: number) => Math.max(0, Math.round(anchor + (t - anchor) * factor));
	} else {
		const { targetStartMs, targetEndMs } = factorOrTargetRange;
		if (!Number.isFinite(targetStartMs) || !Number.isFinite(targetEndMs)) {
			return cloneLines(lines);
		}
		const srcStart = Math.min(...selected.map((l) => l.timestamp));
		const srcEnd = Math.max(...selected.map((l) => l.endTimestamp ?? l.timestamp));
		const srcSpan = srcEnd - srcStart;
		const dstStart = Math.max(0, targetStartMs);
		const dstEnd = Math.max(dstStart, targetEndMs);

		if (srcSpan <= 0) {
			const shift = dstStart - srcStart;
			mapTime = (t: number) => Math.max(0, Math.round(t + shift));
		} else {
			const factor = (dstEnd - dstStart) / srcSpan;
			mapTime = (t: number) => Math.max(0, Math.round(dstStart + (t - srcStart) * factor));
		}
	}

	const updated = lines.map((line) => {
		if (!idSet.has(line.id)) return cloneLine(line);
		const next = cloneLine(line);
		next.timestamp = mapTime(line.timestamp);
		if (line.endTimestamp !== undefined) {
			next.endTimestamp = Math.max(next.timestamp + 1, mapTime(line.endTimestamp));
		}
		if (line.formatProps?.words && next.formatProps) {
			const scaledWords = line.formatProps.words.map((word) => {
				const startMs = mapTime(word.startMs);
				const scaledWord: WordTiming = { ...word, startMs };
				if (word.endMs !== undefined) {
					scaledWord.endMs = Math.max(startMs, mapTime(word.endMs));
				}
				return scaledWord;
			});
			next.formatProps.words = ensureUniqueWordTimings(scaledWords, {
				minStartMs: next.timestamp,
				maxEndMs: next.endTimestamp
			});
		}
		return next;
	});

	return ensureUniqueTimestamps(updated);
}

/**
 * Create a relative-offset clipboard payload from the selected lines.
 * Returns `null` if no lines are selected.
 */
export function copySelectedLines(
	lines: readonly StudioLyricsLine[],
	selectedIds: ReadonlySet<string> | readonly string[]
): LyricsClipboard | null {
	const idSet = toIdSet(selectedIds);
	if (idSet.size === 0) return null;

	const selected = lines
		.filter((l) => idSet.has(l.id))
		.map(cloneLine)
		.sort((a, b) => a.timestamp - b.timestamp);

	if (selected.length === 0) return null;

	const baseTimestampMs = selected[0].timestamp;
	const entries: ClipboardLineEntry[] = selected.map((line) => {
		const offsetMs = line.timestamp - baseTimestampMs;
		const durationMs =
			line.endTimestamp !== undefined ? Math.max(1, line.endTimestamp - line.timestamp) : undefined;
		const wordOffsets: ClipboardWordOffset[] | undefined = line.formatProps?.words?.map((w) => {
			const offset: ClipboardWordOffset = {
				text: w.text,
				startOffsetMs: w.startMs - line.timestamp
			};
			if (w.endMs !== undefined) offset.endOffsetMs = w.endMs - line.timestamp;
			if (w.confidence !== undefined) offset.confidence = w.confidence;
			return offset;
		});

		const entry: ClipboardLineEntry = {
			offsetMs,
			text: line.text,
			sourceLine: cloneLine(line)
		};
		if (durationMs !== undefined) entry.durationMs = durationMs;
		if (line.confidence !== undefined) entry.confidence = line.confidence;
		if (line.formatProps !== undefined) entry.formatProps = cloneFormatProps(line.formatProps);
		if (wordOffsets !== undefined) entry.wordOffsets = wordOffsets;
		return entry;
	});

	return {
		baseTimestampMs,
		lines: selected,
		entries,
		copiedAt: Date.now()
	};
}

/**
 * Standard paste at `playheadMs`: inserts new lines with fresh IDs, preserving relative
 * line offsets, durations, formatProps, and word-level timing offsets. Automatically
 * avoids duplicate timestamps against existing and newly inserted lines.
 */
export function pasteLinesAtPlayhead(
	lines: readonly StudioLyricsLine[],
	clipboard: LyricsClipboard | null,
	playheadMs: number
): PasteLinesResult {
	if (!clipboard || clipboard.entries.length === 0) {
		return { lines: cloneLines(lines), insertedIds: [] };
	}

	const baseMs = Math.max(0, Math.round(Number.isFinite(playheadMs) ? playheadMs : 0));
	const usedTimestamps = new Set<number>(lines.map((l) => Math.round(l.timestamp)));
	const inserted: StudioLyricsLine[] = [];
	const insertedIds: string[] = [];

	for (const entry of clipboard.entries) {
		const id = createLineId();
		let timestamp = Math.max(0, Math.round(baseMs + entry.offsetMs));
		while (usedTimestamps.has(timestamp)) {
			timestamp += 1;
		}
		usedTimestamps.add(timestamp);

		const newLine: StudioLyricsLine = {
			id,
			timestamp,
			text: entry.text
		};
		if (entry.durationMs !== undefined) {
			newLine.endTimestamp = timestamp + entry.durationMs;
		}
		if (entry.confidence !== undefined) {
			newLine.confidence = entry.confidence;
		}
		if (entry.formatProps !== undefined) {
			const fp = cloneFormatProps(entry.formatProps)!;
			if (entry.wordOffsets) {
				fp.words = entry.wordOffsets.map((wo) => {
					const wordStart = Math.max(0, Math.round(timestamp + wo.startOffsetMs));
					const w: WordTiming = {
						text: wo.text,
						startMs: wordStart
					};
					if (wo.endOffsetMs !== undefined) {
						w.endMs = Math.max(wordStart, Math.round(timestamp + wo.endOffsetMs));
					}
					if (wo.confidence !== undefined) {
						w.confidence = wo.confidence;
					}
					return w;
				});
			}
			newLine.formatProps = fp;
		}

		inserted.push(newLine);
		insertedIds.push(id);
	}

	const merged = ensureUniqueTimestamps([...cloneLines(lines), ...inserted]);
	return { lines: merged, insertedIds };
}

/**
 * Timing-only paste at `playheadMs` (Verse 1 -> Verse 2 / Verse 3 workflow):
 * Keeps the target lines' existing text (and non-word metadata) intact while transferring
 * relative start offsets and durations from `clipboard` anchored at `playheadMs`.
 *
 * `targetIdsOrStartIndex` can be:
 * - a `number`: starting line index in `lines` (updates consecutive lines)
 * - a `Set<string>` or `string[]`: explicit target line IDs matched in chronological order
 */
export function pasteTimingOnlyAtPlayhead(
	lines: readonly StudioLyricsLine[],
	clipboard: LyricsClipboard | null,
	targetIdsOrStartIndex: number | ReadonlySet<string> | readonly string[],
	playheadMs: number
): PasteTimingResult {
	if (!clipboard || clipboard.entries.length === 0 || lines.length === 0) {
		return { lines: cloneLines(lines), updatedIds: [] };
	}

	const baseMs = Math.max(0, Math.round(Number.isFinite(playheadMs) ? playheadMs : 0));
	const working = cloneLines(lines);

	let targetIndices: number[] = [];
	if (typeof targetIdsOrStartIndex === 'number') {
		const startIdx = Math.max(0, Math.floor(targetIdsOrStartIndex));
		const count = Math.min(clipboard.entries.length, Math.max(0, working.length - startIdx));
		for (let i = 0; i < count; i++) {
			targetIndices.push(startIdx + i);
		}
	} else {
		const idSet = toIdSet(targetIdsOrStartIndex);
		for (let i = 0; i < working.length; i++) {
			if (idSet.has(working[i].id)) {
				targetIndices.push(i);
			}
		}
		targetIndices = targetIndices.slice(0, clipboard.entries.length);
	}

	if (targetIndices.length === 0) {
		return { lines: working, updatedIds: [] };
	}

	const updatedIds: string[] = [];
	for (let i = 0; i < targetIndices.length; i++) {
		const lineIdx = targetIndices[i];
		const entry = clipboard.entries[i];
		const target = working[lineIdx];

		const nextTimestamp = Math.max(0, Math.round(baseMs + entry.offsetMs));
		target.timestamp = nextTimestamp;
		if (entry.durationMs !== undefined) {
			target.endTimestamp = nextTimestamp + entry.durationMs;
		} else {
			delete target.endTimestamp;
		}

		// Clear stale word timings since the line retains its own (different) lyric text.
		if (target.formatProps?.words) {
			delete target.formatProps.words;
			if (Object.keys(target.formatProps).length === 0) {
				delete target.formatProps;
			}
		}

		updatedIds.push(target.id);
	}

	return {
		lines: ensureUniqueTimestamps(working),
		updatedIds
	};
}

/**
 * Split a line at `splitMs` into two chronological lines.
 *
 * Text splitting priority:
 * 1. Explicit `textSplitIndex` if provided
 * 2. Word-level boundary if `formatProps.words` has words on both sides of `splitMs`
 * 3. First `\n` if multiline text; otherwise keeps full text on the first line and `""` on the second
 */
export function splitLineAt(
	lines: readonly StudioLyricsLine[],
	lineId: string,
	splitMs: number,
	textSplitIndex?: number
): SplitLineResult {
	const idx = lines.findIndex((l) => l.id === lineId);
	if (idx === -1 || !Number.isFinite(splitMs)) {
		return { lines: cloneLines(lines), firstLineId: lineId, secondLineId: null };
	}

	const target = lines[idx];
	const roundedSplit = Math.round(splitMs);

	if (roundedSplit <= target.timestamp) {
		return { lines: cloneLines(lines), firstLineId: lineId, secondLineId: null };
	}
	if (target.endTimestamp !== undefined && roundedSplit >= target.endTimestamp) {
		return { lines: cloneLines(lines), firstLineId: lineId, secondLineId: null };
	}

	const words = target.formatProps?.words;
	let firstWords: WordTiming[] | undefined;
	let secondWords: WordTiming[] | undefined;
	if (words && words.length > 0) {
		firstWords = words.filter((w) => w.startMs < roundedSplit).map(cloneWordTiming);
		secondWords = words.filter((w) => w.startMs >= roundedSplit).map(cloneWordTiming);
		// Clamp the last word of first half so it doesn't spill past roundedSplit.
		if (firstWords.length > 0) {
			const last = firstWords[firstWords.length - 1];
			if (last.endMs !== undefined && last.endMs > roundedSplit) {
				last.endMs = roundedSplit;
			}
		}
	}

	let firstText: string;
	let secondText: string;

	if (textSplitIndex !== undefined && Number.isFinite(textSplitIndex)) {
		const pos = Math.max(0, Math.min(target.text.length, Math.floor(textSplitIndex)));
		firstText = target.text.slice(0, pos).trimEnd();
		secondText = target.text.slice(pos).trimStart();
	} else if (firstWords && secondWords && firstWords.length > 0 && secondWords.length > 0) {
		firstText = firstWords.map((w) => w.text).join(' ').trim();
		secondText = secondWords.map((w) => w.text).join(' ').trim();
	} else if (target.text.includes('\n')) {
		const nlIdx = target.text.indexOf('\n');
		firstText = target.text.slice(0, nlIdx);
		secondText = target.text.slice(nlIdx + 1);
	} else {
		firstText = target.text;
		secondText = '';
	}

	const firstLine = cloneLine(target);
	firstLine.text = firstText;
	if (target.endTimestamp !== undefined) {
		firstLine.endTimestamp = roundedSplit;
	}
	if (firstLine.formatProps) {
		if (firstWords && firstWords.length > 0) {
			firstLine.formatProps.words = firstWords;
		} else if (firstLine.formatProps.words) {
			delete firstLine.formatProps.words;
		}
	}

	const secondId = createLineId();
	const secondLine: StudioLyricsLine = {
		id: secondId,
		timestamp: roundedSplit,
		text: secondText
	};
	if (target.endTimestamp !== undefined) {
		secondLine.endTimestamp = target.endTimestamp;
	}
	if (target.confidence !== undefined) {
		secondLine.confidence = target.confidence;
	}
	if (target.formatProps) {
		const secondProps = cloneFormatProps(target.formatProps)!;
		if (secondWords && secondWords.length > 0) {
			secondProps.words = secondWords;
		} else {
			delete secondProps.words;
		}
		if (Object.keys(secondProps).length > 0) {
			secondLine.formatProps = secondProps;
		}
	}

	const working = cloneLines(lines);
	working.splice(idx, 1, firstLine, secondLine);

	return {
		lines: ensureUniqueTimestamps(working),
		firstLineId: firstLine.id,
		secondLineId: secondId
	};
}

/**
 * Merge selected lines into a single line (keeping the earliest line's ID and timestamp).
 * Joins texts with `separator` (defaults to `'\n'`, can be `' '`), takes the last line's
 * `endTimestamp`, and concatenates `formatProps.words` if present.
 */
export function mergeLines(
	lines: readonly StudioLyricsLine[],
	lineIds: ReadonlySet<string> | readonly string[],
	separator = '\n'
): MergeLinesResult {
	const idSet = toIdSet(lineIds);
	if (idSet.size < 2) {
		return { lines: cloneLines(lines), mergedLineId: null };
	}

	const selected = lines
		.filter((l) => idSet.has(l.id))
		.sort((a, b) => a.timestamp - b.timestamp);

	if (selected.length < 2) {
		return { lines: cloneLines(lines), mergedLineId: null };
	}

	const first = selected[0];
	const last = selected[selected.length - 1];

	const merged: StudioLyricsLine = {
		id: first.id,
		timestamp: first.timestamp,
		text: selected.map((l) => l.text).join(separator)
	};

	if (last.endTimestamp !== undefined) {
		merged.endTimestamp = Math.max(merged.timestamp + 1, last.endTimestamp);
	}

	const confidences = selected
		.map((l) => l.confidence)
		.filter((c): c is number => typeof c === 'number' && Number.isFinite(c));
	if (confidences.length > 0) {
		merged.confidence = confidences.reduce((sum, c) => sum + c, 0) / confidences.length;
	}

	const collectedWords: WordTiming[] = [];
	for (const line of selected) {
		if (line.formatProps?.words) {
			for (const w of line.formatProps.words) {
				collectedWords.push(cloneWordTiming(w));
			}
		}
	}

	const baseProps = cloneFormatProps(first.formatProps);
	if (collectedWords.length > 0) {
		collectedWords.sort((a, b) => a.startMs - b.startMs);
		merged.formatProps = {
			...(baseProps ?? {}),
			words: ensureUniqueWordTimings(collectedWords, {
				minStartMs: merged.timestamp,
				maxEndMs: merged.endTimestamp
			})
		};
	} else if (baseProps) {
		merged.formatProps = baseProps;
	}

	const remaining = lines
		.filter((l) => !idSet.has(l.id) || l.id === first.id)
		.map((l) => (l.id === first.id ? merged : cloneLine(l)));

	return {
		lines: ensureUniqueTimestamps(remaining),
		mergedLineId: merged.id
	};
}

/**
 * Constraint-protected move or resize of a single line on the timeline.
 *
 * Protects LyricSlide invariants:
 * - `timestamp >= 0` (and `<= durationMs` if provided)
 * - No overlap with adjacent lines (`prev.endTimestamp`/`prev.timestamp + 1` and `next.timestamp`)
 * - Minimum line duration when `endTimestamp` is set
 * - Keeps `formatProps.words` synchronized (shifted on move, proportionally remapped on resize)
 */
export function clampMoveOrResize(
	lines: readonly StudioLyricsLine[],
	lineId: string,
	nextStart: number,
	nextEnd?: number | null,
	options: ClampMoveOrResizeOptions = {}
): StudioLyricsLine[] {
	const idx = lines.findIndex((l) => l.id === lineId);
	if (idx === -1 || !Number.isFinite(nextStart)) {
		return cloneLines(lines);
	}

	const preventOverlap = options.preventOverlap ?? true;
	const requestedMinDur = Math.max(1, Math.round(options.minDurationMs ?? DEFAULT_MIN_DURATION_MS));
	const maxTrackMs =
		options.durationMs !== undefined && Number.isFinite(options.durationMs) && options.durationMs > 0
			? Math.round(options.durationMs)
			: Number.POSITIVE_INFINITY;

	const current = lines[idx];
	const prev = idx > 0 ? lines[idx - 1] : null;
	const next = idx < lines.length - 1 ? lines[idx + 1] : null;

	const minStart =
		preventOverlap && prev
			? Math.max(0, prev.timestamp + 1, prev.endTimestamp ?? prev.timestamp + 1)
			: 0;

	const maxEnd =
		preventOverlap && next
			? Math.min(maxTrackMs, Math.max(minStart + 1, next.timestamp))
			: maxTrackMs;

	const maxStartOnly =
		preventOverlap && next
			? Math.max(minStart, Math.min(maxTrackMs, next.timestamp - 1))
			: maxTrackMs;

	const availableSpan = Number.isFinite(maxEnd) ? Math.max(1, maxEnd - minStart) : Infinity;
	const effectiveMinDur = Math.min(requestedMinDur, availableSpan);

	const rawStart = Math.round(nextStart);
	const origStart = current.timestamp;
	const origEnd = current.endTimestamp;

	let finalStart: number;
	let finalEnd: number | undefined;

	if (nextEnd === null) {
		// Explicitly clear endTimestamp.
		finalStart = Math.max(minStart, Math.min(maxStartOnly, rawStart));
		finalEnd = undefined;
	} else if (nextEnd === undefined) {
		// Start-only move: if line already had endTimestamp, move both preserving duration.
		if (origEnd !== undefined) {
			const origDur = Math.max(effectiveMinDur, origEnd - origStart);
			const clampedDur = Math.min(origDur, availableSpan);
			const maxMoveStart = Number.isFinite(maxEnd)
				? Math.max(minStart, maxEnd - clampedDur)
				: maxTrackMs;
			finalStart = Math.max(minStart, Math.min(maxMoveStart, rawStart));
			finalEnd = finalStart + clampedDur;
		} else {
			finalStart = Math.max(minStart, Math.min(maxStartOnly, rawStart));
			finalEnd = undefined;
		}
	} else {
		const rawEnd = Math.round(nextEnd);
		const isResizeLeft = origEnd !== undefined && rawEnd === origEnd && rawStart !== origStart;
		const isResizeRight = rawStart === origStart && rawEnd !== origEnd;

		if (isResizeLeft) {
			finalEnd = Math.max(minStart + effectiveMinDur, Math.min(maxEnd, rawEnd));
			finalStart = Math.max(minStart, Math.min(finalEnd - effectiveMinDur, rawStart));
		} else if (isResizeRight) {
			finalStart = Math.max(minStart, Math.min(maxStartOnly, origStart));
			finalEnd = Math.max(finalStart + effectiveMinDur, Math.min(maxEnd, rawEnd));
		} else {
			// Block move (or simultaneous start & end edit): preserve requested duration if it fits.
			const requestedDur = Math.max(effectiveMinDur, rawEnd - rawStart);
			const clampedDur = Math.min(requestedDur, availableSpan);
			const maxMoveStart = Number.isFinite(maxEnd)
				? Math.max(minStart, maxEnd - clampedDur)
				: maxTrackMs;
			finalStart = Math.max(minStart, Math.min(maxMoveStart, rawStart));
			finalEnd = finalStart + clampedDur;
		}
	}

	const updated = cloneLine(current);
	updated.timestamp = finalStart;
	if (finalEnd !== undefined) {
		updated.endTimestamp = Math.max(finalStart + 1, finalEnd);
	} else {
		delete updated.endTimestamp;
	}

	// Synchronize word timings.
	if (current.formatProps?.words && updated.formatProps) {
		const oldDur = origEnd !== undefined ? origEnd - origStart : 0;
		const newDur = updated.endTimestamp !== undefined ? updated.endTimestamp - finalStart : 0;

		if (oldDur > 0 && newDur > 0 && newDur !== oldDur) {
			const scale = newDur / oldDur;
			const scaledWords = current.formatProps.words.map((word) => {
				const startMs = Math.max(
					finalStart,
					Math.min(updated.endTimestamp!, Math.round(finalStart + (word.startMs - origStart) * scale))
				);
				const w: WordTiming = { ...word, startMs };
				if (word.endMs !== undefined) {
					w.endMs = Math.max(
						startMs,
						Math.min(updated.endTimestamp!, Math.round(finalStart + (word.endMs - origStart) * scale))
					);
				}
				return w;
			});
			updated.formatProps.words = ensureUniqueWordTimings(scaledWords, {
				minStartMs: finalStart,
				maxEndMs: updated.endTimestamp
			});
		} else {
			const delta = finalStart - origStart;
			updated.formatProps.words = current.formatProps.words.map((word) => {
				const startMs = Math.max(0, Math.round(word.startMs + delta));
				const w: WordTiming = { ...word, startMs };
				if (word.endMs !== undefined) {
					w.endMs = Math.max(startMs, Math.round(word.endMs + delta));
				}
				return w;
			});
		}
	}

	const result = cloneLines(lines);
	result[idx] = updated;
	return preventOverlap ? result : ensureUniqueTimestamps(result);
}

/**
 * Insert a new line (auto-assigning an `id` if omitted) while ensuring chronological order
 * and unique timestamps.
 */
export function addLine(
	lines: readonly StudioLyricsLine[],
	input: Omit<StudioLyricsLine, 'id'> & { id?: string }
): { lines: StudioLyricsLine[]; addedLineId: string } {
	const id = input.id ?? createLineId();
	const newLine: StudioLyricsLine = cloneLine({
		...input,
		id,
		timestamp: Math.max(0, Math.round(input.timestamp))
	});
	return {
		lines: ensureUniqueTimestamps([...cloneLines(lines), newLine]),
		addedLineId: id
	};
}

/**
 * Remove lines whose IDs are in `selectedIds`.
 */
export function deleteLines(
	lines: readonly StudioLyricsLine[],
	selectedIds: ReadonlySet<string> | readonly string[]
): StudioLyricsLine[] {
	const idSet = toIdSet(selectedIds);
	if (idSet.size === 0) return cloneLines(lines);
	return lines.filter((l) => !idSet.has(l.id)).map(cloneLine);
}

/**
 * Update a single line's text.
 */
export function updateLineText(
	lines: readonly StudioLyricsLine[],
	lineId: string,
	text: string
): StudioLyricsLine[] {
	return lines.map((l) => (l.id === lineId ? { ...cloneLine(l), text } : cloneLine(l)));
}
