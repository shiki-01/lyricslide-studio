import type { StudioLyricsLine, WordTiming } from '../types/lyrics';

export type ValidationSeverity = 'error' | 'warning';

export interface ValidationIssue {
	severity: ValidationSeverity;
	code: string;
	lineId?: string;
	lineIndex: number;
	message: string;
}

const SHORT_DURATION_MS = 200;

function isFiniteNonNegative(n: number): boolean {
	return Number.isFinite(n) && n >= 0;
}

/**
 * Validates lines in their given array order. `next`/`previous` always mean
 * the array neighbor, not a re-sorted neighbor: shiki-01/lyricslide's viewer
 * binary-searches the stored (array) order, so a duplicate or out-of-order
 * timestamp there is the actual bug, not merely a cosmetic one.
 */
export function validateLines(lines: StudioLyricsLine[]): ValidationIssue[] {
	const issues: ValidationIssue[] = [];

	for (let i = 0; i < lines.length; i++) {
		const cur = lines[i];
		const prev = i > 0 ? lines[i - 1] : undefined;
		const next = i + 1 < lines.length ? lines[i + 1] : undefined;

		if (!isFiniteNonNegative(cur.timestamp)) {
			issues.push({
				severity: 'error',
				code: 'NEGATIVE_TIMESTAMP',
				lineId: cur.id,
				lineIndex: i,
				message: `Line ${i} has a negative or non-finite timestamp (${cur.timestamp}).`
			});
		}

		if (typeof cur.endTimestamp === 'number' && cur.endTimestamp <= cur.timestamp) {
			issues.push({
				severity: 'error',
				code: 'END_BEFORE_START',
				lineId: cur.id,
				lineIndex: i,
				message: `Line ${i}'s endTimestamp (${cur.endTimestamp}) is not after its timestamp (${cur.timestamp}).`
			});
		}

		if (typeof cur.endTimestamp === 'number' && next && cur.endTimestamp > next.timestamp) {
			issues.push({
				severity: 'error',
				code: 'END_OVERLAPS_NEXT',
				lineId: cur.id,
				lineIndex: i,
				message: `Line ${i}'s endTimestamp (${cur.endTimestamp}) overlaps the next line's start (${next.timestamp}).`
			});
		}

		if (next && next.timestamp === cur.timestamp) {
			issues.push({
				severity: 'error',
				code: 'DUPLICATE_TIMESTAMP',
				lineId: next.id,
				lineIndex: i + 1,
				message: `Line ${i + 1} has the same timestamp as line ${i} (${cur.timestamp}); the viewer's binary search would hide one of them permanently.`
			});
		}

		if (prev && cur.timestamp < prev.timestamp) {
			issues.push({
				severity: 'warning',
				code: 'UNSORTED_TIMESTAMPS',
				lineId: cur.id,
				lineIndex: i,
				message: `Line ${i}'s timestamp (${cur.timestamp}) is earlier than the previous line's (${prev.timestamp}).`
			});
		}

		if (cur.text.trim().length === 0) {
			issues.push({
				severity: 'warning',
				code: 'EMPTY_TEXT',
				lineId: cur.id,
				lineIndex: i,
				message: `Line ${i} has no text.`
			});
		}

		const effectiveEnd = typeof cur.endTimestamp === 'number' ? cur.endTimestamp : next?.timestamp;
		if (typeof effectiveEnd === 'number' && isFiniteNonNegative(cur.timestamp)) {
			const duration = effectiveEnd - cur.timestamp;
			if (duration >= 0 && duration < SHORT_DURATION_MS) {
				issues.push({
					severity: 'warning',
					code: 'SHORT_DURATION',
					lineId: cur.id,
					lineIndex: i,
					message: `Line ${i} is only displayed for ${duration}ms (< ${SHORT_DURATION_MS}ms).`
				});
			}
		}

		const words = cur.formatProps?.words;
		if (words && words.length) {
			const lineEnd = typeof cur.endTimestamp === 'number' ? cur.endTimestamp : undefined;
			const offending = words.find((w) => {
				if (w.startMs < cur.timestamp) return true;
				if (typeof lineEnd === 'number' && typeof w.endMs === 'number' && w.endMs > lineEnd) return true;
				if (typeof w.endMs === 'number' && w.endMs < w.startMs) return true;
				return false;
			});
			if (offending) {
				issues.push({
					severity: 'warning',
					code: 'WORD_OUT_OF_RANGE',
					lineId: cur.id,
					lineIndex: i,
					message: `Line ${i} has a word ("${offending.text}") whose timing is outside the line's range or reversed.`
				});
			}

			for (let wIdx = 1; wIdx < words.length; wIdx++) {
				if (words[wIdx].startMs <= words[wIdx - 1].startMs) {
					issues.push({
						severity: 'warning',
						code: 'DUPLICATE_WORD_TIMESTAMP',
						lineId: cur.id,
						lineIndex: i,
						message: `Line ${i} has words ("${words[wIdx - 1].text}", "${words[wIdx].text}") starting at the same or non-increasing timestamp (${words[wIdx].startMs}ms).`
					});
					break;
				}
			}
		}
	}

	return issues;
}

export interface NormalizeWordTimingsOptions {
	minStartMs?: number;
	maxEndMs?: number;
}

/**
 * Enforces strictly increasing integer `startMs` across words in reading order,
 * clamping into `[minStartMs, maxEndMs]` when provided (whenever the span has room).
 * Never reorders words (word order defines the displayed lyric text) and preserves
 * `endMs === undefined` on open words.
 */
export function ensureUniqueWordTimings(
	words: readonly WordTiming[],
	opts?: NormalizeWordTimingsOptions
): WordTiming[] {
	if (words.length === 0) return [];

	const n = words.length;
	const lo =
		typeof opts?.minStartMs === 'number' && Number.isFinite(opts.minStartMs)
			? Math.max(0, Math.round(opts.minStartMs))
			: 0;
	const hi =
		typeof opts?.maxEndMs === 'number' && Number.isFinite(opts.maxEndMs)
			? Math.max(lo, Math.round(opts.maxEndMs))
			: undefined;

	// Degenerate range with fewer distinct integer ms than words: clamp safely into [lo, hi].
	if (hi !== undefined && hi - lo < n - 1) {
		const out: WordTiming[] = [];
		let prevStart = lo;
		for (const w of words) {
			const rawStart = Number.isFinite(w.startMs) ? Math.round(w.startMs) : lo;
			const startMs = Math.max(prevStart, Math.min(hi, Math.max(lo, rawStart)));
			const copy: WordTiming = { text: w.text, startMs };
			if (typeof w.endMs === 'number' && Number.isFinite(w.endMs)) {
				copy.endMs = Math.max(startMs, Math.min(hi, Math.round(w.endMs)));
			}
			if (w.confidence !== undefined) copy.confidence = w.confidence;
			out.push(copy);
			prevStart = startMs;
		}
		return out;
	}

	const hasFullDurationRoom = hi === undefined || hi - lo >= n;
	const starts: number[] = [];

	for (let i = 0; i < n; i++) {
		const rawStart = Number.isFinite(words[i].startMs) ? Math.round(words[i].startMs) : lo;
		let s = Math.max(lo, rawStart);
		if (hi !== undefined) {
			const maxS = hasFullDurationRoom ? hi - (n - i) : hi - (n - 1 - i);
			s = Math.min(s, maxS);
		}
		if (i > 0 && s <= starts[i - 1]) {
			s = starts[i - 1] + 1;
		}
		starts.push(s);
	}

	return words.map((w, i) => {
		const startMs = starts[i];
		const nextStart = i + 1 < n ? starts[i + 1] : undefined;
		const upperEnd = nextStart !== undefined ? nextStart : hi;
		const copy: WordTiming = { text: w.text, startMs };

		if (typeof w.endMs === 'number' && Number.isFinite(w.endMs)) {
			const minEnd = upperEnd === undefined || upperEnd > startMs ? startMs + 1 : startMs;
			let endMs = Math.max(minEnd, Math.round(w.endMs));
			if (upperEnd !== undefined) {
				endMs = Math.min(endMs, upperEnd);
			}
			copy.endMs = Math.max(startMs, endMs);
		}
		if (w.confidence !== undefined) copy.confidence = w.confidence;
		return copy;
	});
}

export interface AutoFixOptions {
	removeEmptyText?: boolean;
}

function cloneLine(line: StudioLyricsLine): StudioLyricsLine {
	return {
		...line,
		formatProps: line.formatProps
			? {
					...line.formatProps,
					words: line.formatProps.words ? line.formatProps.words.map((w) => ({ ...w })) : undefined
				}
			: undefined
	};
}

/** Pure function: sorts, clamps, and repairs lines so they satisfy `validateLines`'s error rules. */
export function autoFixLines(lines: StudioLyricsLine[], opts?: AutoFixOptions): StudioLyricsLine[] {
	let working = lines.map(cloneLine);

	if (opts?.removeEmptyText) {
		working = working.filter((l) => l.text.trim().length > 0);
	}

	// Stable ascending sort (Array#sort is stable per spec for all current engines).
	working = working
		.map((line, index) => ({ line, index }))
		.sort((a, b) => a.line.timestamp - b.line.timestamp || a.index - b.index)
		.map((x) => x.line);

	for (const line of working) {
		if (!isFiniteNonNegative(line.timestamp)) line.timestamp = 0;
		if (typeof line.endTimestamp === 'number' && !isFiniteNonNegative(line.endTimestamp)) {
			line.endTimestamp = undefined;
		}
	}

	for (let i = 1; i < working.length; i++) {
		if (working[i].timestamp <= working[i - 1].timestamp) {
			working[i].timestamp = working[i - 1].timestamp + 1;
		}
	}

	for (let i = 0; i < working.length; i++) {
		const cur = working[i];
		const next = working[i + 1];
		if (typeof cur.endTimestamp === 'number' && next && cur.endTimestamp > next.timestamp) {
			cur.endTimestamp = next.timestamp;
		}
		if (typeof cur.endTimestamp === 'number' && cur.endTimestamp <= cur.timestamp) {
			cur.endTimestamp = undefined;
		}
	}

	for (const line of working) {
		const words = line.formatProps?.words;
		if (!words || !words.length) continue;
		const lo = line.timestamp;
		const hi = typeof line.endTimestamp === 'number' ? line.endTimestamp : undefined;
		const clamped = ensureUniqueWordTimings(words, { minStartMs: lo, maxEndMs: hi });
		line.formatProps = { ...line.formatProps, words: clamped };
	}

	return working;
}
