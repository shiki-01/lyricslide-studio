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
		}
	}

	return issues;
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
		const clamped: WordTiming[] = words.map((w) => {
			let startMs = Math.max(lo, w.startMs);
			if (typeof hi === 'number') startMs = Math.min(startMs, hi);
			let endMs = typeof w.endMs === 'number' ? w.endMs : undefined;
			if (typeof endMs === 'number') {
				endMs = Math.max(lo, endMs);
				if (typeof hi === 'number') endMs = Math.min(endMs, hi);
				if (endMs < startMs) endMs = startMs;
			}
			return { ...w, startMs, endMs };
		});
		line.formatProps = { ...line.formatProps, words: clamped };
	}

	return working;
}
