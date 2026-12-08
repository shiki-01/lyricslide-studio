import type { StudioLyricsLine, WordTiming } from '../../types/lyrics';

/**
 * Binary-search matchers kept byte-for-byte compatible with shiki-01/lyricslide's
 * viewer (`src/routes/viewer/+page.svelte`): `findLastStartIndex`, `findActiveLineIndex`
 * and `findNextLineIndex`. `lines` must already be in ascending-timestamp array order
 * (the viewer binary-searches the stored order, not a re-sorted one).
 */
export interface TimedLine {
	timestamp: number;
	endTimestamp?: number;
}

/** Index of the last line whose `timestamp` is `<= ms`, or -1 if none. */
export function findLastStartIndex(lines: readonly TimedLine[], ms: number): number {
	let lo = 0;
	let hi = lines.length - 1;
	let ans = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const at = Number(lines[mid]?.timestamp ?? 0);
		if (at <= ms) {
			ans = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return ans;
}

/** Like `findLastStartIndex`, but a line with an `endTimestamp` is only active while `ms < endTimestamp`. */
export function findActiveLineIndex(lines: readonly TimedLine[], ms: number): number {
	const i = findLastStartIndex(lines, ms);
	const end = lines[i]?.endTimestamp;
	if (typeof end === 'number' && Number.isFinite(end)) {
		return ms < end ? i : -1;
	}
	return i;
}

/** Index of the first line whose `timestamp` is `> ms`, or -1 if none. */
export function findNextLineIndex(lines: readonly TimedLine[], ms: number): number {
	let lo = 0;
	let hi = lines.length - 1;
	let ans = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const at = Number(lines[mid]?.timestamp ?? 0);
		if (at > ms) {
			ans = mid;
			hi = mid - 1;
		} else {
			lo = mid + 1;
		}
	}
	return ans;
}

export interface ActiveWordState {
	/** Index into `line.formatProps.words`, or -1 if no word is currently active. */
	wordIndex: number;
	/** Progress through the active word, 0-1. 0 when `wordIndex` is -1. */
	progress: number;
}

function clamp01(n: number): number {
	return Math.max(0, Math.min(1, n));
}

/**
 * Studio extension (no shiki-01/lyricslide equivalent): finds the word within an active
 * line's `formatProps.words` that `ms` falls into, plus how far through it we are.
 * Assumes `words` is in ascending `startMs` order, as produced by the AI aligner and every
 * format parser.
 */
export function findActiveWordState(
	line: StudioLyricsLine | null | undefined,
	ms: number
): ActiveWordState {
	const words = line?.formatProps?.words;
	if (!words || words.length === 0) return { wordIndex: -1, progress: 0 };

	let lo = 0;
	let hi = words.length - 1;
	let ans = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (words[mid].startMs <= ms) {
			ans = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	if (ans < 0) return { wordIndex: -1, progress: 0 };

	const word: WordTiming = words[ans];
	// `ans` is the *last* word with startMs <= ms, so the next word (if any) always starts after ms.
	if (typeof word.endMs === 'number' && ms >= word.endMs) {
		return { wordIndex: -1, progress: 1 };
	}

	const end = typeof word.endMs === 'number' ? word.endMs : words[ans + 1]?.startMs;
	if (typeof end !== 'number' || end <= word.startMs) {
		return { wordIndex: ans, progress: 1 };
	}
	return { wordIndex: ans, progress: clamp01((ms - word.startMs) / (end - word.startMs)) };
}
