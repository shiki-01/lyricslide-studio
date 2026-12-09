/**
 * Pure immutable update helpers for dragging individual word-timing tick marks
 * within a single `StudioLyricsLine.formatProps.words` array (the ClipTrack
 * word-ticks UI). Every exported function returns a brand-new `lines` array;
 * the input `lines` (and its line/word objects) are never mutated.
 */

import { cloneLine, cloneLines, cloneWordTiming } from '$lib/stores/lineOperations';
import type { StudioLyricsLine, WordTiming } from '$lib/types/lyrics';

/**
 * Max gap (ms) between a word's original `startMs` and the previous word's
 * `endMs` to be treated as an adjacent, linked boundary (ripple-adjustable).
 */
export const WORDS_LINK_TOLERANCE_MS = 5;

export interface AdjustWordStartOptions {
	/**
	 * Ripple-adjust the previous word's `endMs` to the new `startMs` when the
	 * two were originally adjacent (within `WORDS_LINK_TOLERANCE_MS`).
	 * Defaults to `true`; pass `false` (e.g. while Shift is held) to detach.
	 */
	linkPrevEnd?: boolean;
	/** Fallback upper bound (ms) when the line has no `endTimestamp` and this is the last word. */
	maxEndMs?: number;
}

export interface AdjustWordEndOptions {
	/** Fallback upper bound (ms) when the line has no `endTimestamp` and this is the last word. */
	maxEndMs?: number;
}

export interface MoveWordSegmentOptions {
	/** Fallback upper bound (ms) when the line has no `endTimestamp` and this is the last word. */
	maxEndMs?: number;
}

interface ResolvedWord {
	lineIdx: number;
	line: StudioLyricsLine;
	words: readonly WordTiming[];
	word: WordTiming;
	prevWord: WordTiming | undefined;
	nextWord: WordTiming | undefined;
}

function resolveWord(
	lines: readonly StudioLyricsLine[],
	lineId: string,
	wordIndex: number
): ResolvedWord | null {
	const lineIdx = lines.findIndex((l) => l.id === lineId);
	if (lineIdx === -1) return null;
	const line = lines[lineIdx];
	const words = line.formatProps?.words;
	if (!words || wordIndex < 0 || wordIndex >= words.length) return null;
	return {
		lineIdx,
		line,
		words,
		word: words[wordIndex],
		prevWord: wordIndex > 0 ? words[wordIndex - 1] : undefined,
		nextWord: wordIndex + 1 < words.length ? words[wordIndex + 1] : undefined
	};
}

/** Clone `lines`, replacing `lineIdx` with a copy carrying the given replacement word list. */
function withUpdatedWords(
	lines: readonly StudioLyricsLine[],
	lineIdx: number,
	words: WordTiming[]
): StudioLyricsLine[] {
	const result = cloneLines(lines);
	const updatedLine = cloneLine(lines[lineIdx]);
	updatedLine.formatProps = { ...updatedLine.formatProps, words };
	result[lineIdx] = updatedLine;
	return result;
}

/**
 * Drag-adjust word `wordIndex`'s `startMs` within line `lineId`.
 *
 * By default, if the word's original `startMs` was within `WORDS_LINK_TOLERANCE_MS`
 * of the previous word's `endMs`, the previous word's `endMs` ripples along with it
 * (pass `opts.linkPrevEnd: false` to detach, e.g. while Shift is held).
 */
export function adjustWordStart(
	lines: readonly StudioLyricsLine[],
	lineId: string,
	wordIndex: number,
	targetStartMs: number,
	opts: AdjustWordStartOptions = {}
): StudioLyricsLine[] {
	const resolved = resolveWord(lines, lineId, wordIndex);
	if (!resolved || !Number.isFinite(targetStartMs)) return cloneLines(lines);
	const { lineIdx, line, words, word, prevWord, nextWord } = resolved;

	const linkPrevEnd = opts.linkPrevEnd ?? true;
	const isAdjacent =
		prevWord !== undefined &&
		prevWord.endMs !== undefined &&
		Math.abs(prevWord.endMs - word.startMs) <= WORDS_LINK_TOLERANCE_MS;
	const shouldLink = linkPrevEnd && isAdjacent;

	const lowerBound = shouldLink
		? (prevWord as WordTiming).startMs + 1
		: Math.max(
				line.timestamp,
				prevWord ? Math.max(prevWord.startMs + 1, prevWord.endMs ?? prevWord.startMs + 1) : line.timestamp
			);

	const effectiveLineEnd = line.endTimestamp ?? opts.maxEndMs ?? Infinity;
	const nextCap = nextWord ? nextWord.startMs - 1 : effectiveLineEnd - 1;
	const upperBound = word.endMs !== undefined ? Math.min(word.endMs - 1, nextCap) : nextCap;

	const clampedStart = Math.round(Math.max(lowerBound, Math.min(upperBound, targetStartMs)));

	const updatedWords = words.map(cloneWordTiming);
	updatedWords[wordIndex] = { ...updatedWords[wordIndex], startMs: clampedStart };
	if (shouldLink) {
		updatedWords[wordIndex - 1] = { ...updatedWords[wordIndex - 1], endMs: clampedStart };
	}

	return withUpdatedWords(lines, lineIdx, updatedWords);
}

/** Drag-adjust word `wordIndex`'s `endMs` within line `lineId`. */
export function adjustWordEnd(
	lines: readonly StudioLyricsLine[],
	lineId: string,
	wordIndex: number,
	targetEndMs: number,
	opts: AdjustWordEndOptions = {}
): StudioLyricsLine[] {
	const resolved = resolveWord(lines, lineId, wordIndex);
	if (!resolved || !Number.isFinite(targetEndMs)) return cloneLines(lines);
	const { lineIdx, line, words, word, nextWord } = resolved;

	const lowerBound = word.startMs + 1;
	const upperBound = nextWord ? nextWord.startMs : line.endTimestamp ?? opts.maxEndMs ?? Infinity;

	const clampedEnd = Math.round(Math.max(lowerBound, Math.min(upperBound, targetEndMs)));

	const updatedWords = words.map(cloneWordTiming);
	updatedWords[wordIndex] = { ...updatedWords[wordIndex], endMs: clampedEnd };

	return withUpdatedWords(lines, lineIdx, updatedWords);
}

/**
 * Slide word `wordIndex`'s whole segment (both `startMs` and, when present, `endMs`)
 * by `deltaMs`, preserving its original duration.
 */
export function moveWordSegment(
	lines: readonly StudioLyricsLine[],
	lineId: string,
	wordIndex: number,
	deltaMs: number,
	opts: MoveWordSegmentOptions = {}
): StudioLyricsLine[] {
	const resolved = resolveWord(lines, lineId, wordIndex);
	if (!resolved || !Number.isFinite(deltaMs)) return cloneLines(lines);
	const { lineIdx, line, words, word, prevWord, nextWord } = resolved;

	const lowerBound = prevWord
		? Math.max(prevWord.startMs + 1, prevWord.endMs ?? prevWord.startMs + 1)
		: line.timestamp;
	const upperBound = nextWord ? nextWord.startMs : line.endTimestamp ?? opts.maxEndMs ?? Infinity;

	const hasDuration = word.endMs !== undefined;
	const duration = hasDuration ? Math.max(0, Math.round((word.endMs as number) - word.startMs)) : 0;
	const upperBoundForStart =
		hasDuration && duration > 0
			? upperBound - duration
			: nextWord
				? nextWord.startMs - 1
				: upperBound;

	const rawTargetStart = word.startMs + deltaMs;
	const clampedStart = Math.round(Math.max(lowerBound, Math.min(upperBoundForStart, rawTargetStart)));

	const updatedWords = words.map(cloneWordTiming);
	updatedWords[wordIndex] = {
		...updatedWords[wordIndex],
		startMs: clampedStart,
		...(hasDuration ? { endMs: clampedStart + duration } : {})
	};

	return withUpdatedWords(lines, lineIdx, updatedWords);
}
