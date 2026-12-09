/**
 * Pure diff & selective row-level merge logic for AI alignment results.
 *
 * Prevents accidental overwriting of manually refined timeline entries by letting
 * users inspect per-line timestamp deltas, confidence scores, and toggle which
 * proposed rows (and word timings) are merged back into the project.
 */

import { ensureUniqueWordTimings } from '$lib/formats/validator';
import {
	cloneLine,
	createLineId,
	ensureUniqueTimestamps
} from '$lib/stores/lineOperations';
import type { AlignedLine } from '$lib/types/api';
import type { LineFormatProps, StudioLyricsLine, WordTiming } from '$lib/types/lyrics';

export type AlignMergeMode = 'all' | 'unassigned-only' | 'selected';
export type AlignQuickSelectPreset = 'all' | 'none' | 'unassigned-only' | 'high-confidence';

export const DEFAULT_LOW_CONFIDENCE_THRESHOLD = 0.5;

export interface DiffRow {
	index: number;
	id: string | null;
	text: string;
	existing?: StudioLyricsLine;
	proposed: AlignedLine;
	deltaStartMs: number | null;
	deltaEndMs: number | null;
	isLowConfidence: boolean;
	checked: boolean;
}

export interface ApplyAlignMergeOptions {
	includeWords: boolean;
	/**
	 * When true, checked existing rows keep their `timestamp` / `endTimestamp` exactly as-is
	 * (line timing stays pinned) and only `formatProps.words` + `confidence` are updated from
	 * the proposed row. Rows with no matching existing line (`existing === undefined`) are
	 * skipped rather than appended, since there is no fixed line to anchor word timings to.
	 * Defaults to `false`.
	 */
	wordsOnly?: boolean;
}

/**
 * Determine whether an individual existing line is considered unassigned / 0ms.
 */
export function isUnassignedLine(line: StudioLyricsLine | undefined): boolean {
	if (!line) return true;
	return line.timestamp === 0 && (line.endTimestamp === undefined || line.endTimestamp <= 0);
}

/**
 * Identify indices of lines that are unassigned:
 * - Newly generated lines (`existing === undefined`)
 * - Lines sitting at `timestamp === 0` with no positive `endTimestamp`
 * - Contiguous `0, 1, 2, ...` ms placeholder prefixes produced when plain-text lyrics
 *   pass through `ensureUniqueTimestamps` (all without `endTimestamp`).
 */
export function getUnassignedRowIndices(diffRows: readonly DiffRow[]): Set<number> {
	const unassigned = new Set<number>();

	// Detect contiguous 0, 1, 2, ... placeholder prefix from plain-text imports.
	const existingOrder = diffRows
		.map((row, pos) => ({ pos, existing: row.existing }))
		.filter((item): item is { pos: number; existing: StudioLyricsLine } => item.existing !== undefined)
		.sort((a, b) => a.existing.timestamp - b.existing.timestamp);

	const placeholderIds = new Set<string>();
	let expectedPlaceholderMs = 0;
	for (const item of existingOrder) {
		if (
			item.existing.endTimestamp === undefined &&
			item.existing.timestamp === expectedPlaceholderMs
		) {
			placeholderIds.add(item.existing.id);
			expectedPlaceholderMs += 1;
		} else {
			break;
		}
	}

	// Only treat the >0ms entries as placeholders when there are at least 2 consecutive
	// 0ms-based placeholders (0, 1, ...); a single 0ms line is already caught by isUnassignedLine.
	if (placeholderIds.size < 2) {
		placeholderIds.clear();
	}

	for (let i = 0; i < diffRows.length; i++) {
		const existing = diffRows[i].existing;
		if (isUnassignedLine(existing) || (existing !== undefined && placeholderIds.has(existing.id))) {
			unassigned.add(i);
		}
	}

	return unassigned;
}

/**
 * Match AI `alignedLines` against `existingLines` (by `id` first, then by `index`),
 * computing start/end deltas in milliseconds and low-confidence flags.
 */
export function buildAlignDiffRows(
	existingLines: readonly StudioLyricsLine[],
	alignedLines: readonly AlignedLine[],
	lowConfidenceThreshold = DEFAULT_LOW_CONFIDENCE_THRESHOLD,
	options?: { allowIndexFallback?: boolean }
): DiffRow[] {
	const allowIndexFallback = options?.allowIndexFallback ?? true;
	const existingById = new Map<string, StudioLyricsLine>();
	for (const line of existingLines) {
		existingById.set(line.id, line);
	}

	const matchedExisting = new Array<StudioLyricsLine | undefined>(alignedLines.length);
	const claimedIds = new Set<string>();

	// Pass 1: Match by explicit line id.
	for (let i = 0; i < alignedLines.length; i++) {
		const aligned = alignedLines[i];
		if (aligned.id && existingById.has(aligned.id) && !claimedIds.has(aligned.id)) {
			const match = existingById.get(aligned.id)!;
			matchedExisting[i] = match;
			claimedIds.add(match.id);
		}
	}

	// Pass 2: Fallback match by index for rows without an id match. Skipped when the
	// line count has changed since the job was submitted (e.g. the user edited lines
	// while an AI alignment job was running) — an index-based guess at that point
	// would silently attach a proposed row to the wrong (shifted) existing line.
	if (allowIndexFallback) {
		for (let i = 0; i < alignedLines.length; i++) {
			if (matchedExisting[i] !== undefined) continue;
			const aligned = alignedLines[i];
			const candidateIdx =
				Number.isInteger(aligned.index) && aligned.index >= 0 ? aligned.index : i;
			const candidate = existingLines[candidateIdx];
			if (candidate && !claimedIds.has(candidate.id)) {
				matchedExisting[i] = candidate;
				claimedIds.add(candidate.id);
			}
		}
	}

	return alignedLines.map((aligned, i) => {
		const existing = matchedExisting[i];
		const proposedStart = Math.max(0, Math.round(aligned.timestamp));
		const proposedEnd =
			aligned.endTimestamp !== null && aligned.endTimestamp !== undefined
				? Math.max(proposedStart + 1, Math.round(aligned.endTimestamp))
				: null;

		const deltaStartMs = existing !== undefined ? proposedStart - existing.timestamp : null;
		const deltaEndMs =
			existing !== undefined && existing.endTimestamp !== undefined && proposedEnd !== null
				? proposedEnd - existing.endTimestamp
				: null;

		const isLowConfidence =
			!Number.isFinite(aligned.confidence) || aligned.confidence < lowConfidenceThreshold;

		const rowIndex =
			Number.isInteger(aligned.index) && aligned.index >= 0 ? aligned.index : i;

		return {
			index: rowIndex,
			id: existing?.id ?? aligned.id ?? null,
			text: aligned.text,
			existing,
			proposed: aligned,
			deltaStartMs,
			deltaEndMs,
			isLowConfidence,
			checked: true
		};
	});
}

/**
 * Return a new array of `DiffRow` with `checked` updated according to a quick-select preset.
 */
export function applyQuickSelection(
	diffRows: readonly DiffRow[],
	preset: AlignQuickSelectPreset
): DiffRow[] {
	if (preset === 'all') {
		return diffRows.map((row) => ({ ...row, checked: true }));
	}
	if (preset === 'none') {
		return diffRows.map((row) => ({ ...row, checked: false }));
	}
	if (preset === 'high-confidence') {
		return diffRows.map((row) => ({ ...row, checked: !row.isLowConfidence }));
	}
	// 'unassigned-only'
	const unassignedIndices = getUnassignedRowIndices(diffRows);
	return diffRows.map((row, idx) => ({
		...row,
		checked: unassignedIndices.has(idx)
	}));
}

/**
 * Return a new array of `DiffRow` with `checked` updated according to `AlignMergeMode`.
 */
export function applyMergeModeSelection(
	diffRows: readonly DiffRow[],
	mode: AlignMergeMode,
	selectedIds?: ReadonlySet<string>
): DiffRow[] {
	if (mode === 'all') {
		return applyQuickSelection(diffRows, 'all');
	}
	if (mode === 'unassigned-only') {
		return applyQuickSelection(diffRows, 'unassigned-only');
	}
	if (!selectedIds) {
		return diffRows.map((row) => ({ ...row }));
	}
	return diffRows.map((row) => ({
		...row,
		checked: row.id !== null && selectedIds.has(row.id)
	}));
}

function toWordTimings(proposed: AlignedLine): WordTiming[] {
	const mapped = proposed.words.map((w) => {
		const startMs = Math.max(0, Math.round(w.startMs));
		const endMs = Math.max(startMs, Math.round(w.endMs));
		return {
			text: w.text,
			startMs,
			endMs,
			confidence: w.confidence
		};
	});
	return ensureUniqueWordTimings(mapped);
}

function mergeFormatProps(
	existingProps: LineFormatProps | undefined,
	proposed: AlignedLine,
	includeWords: boolean
): LineFormatProps | undefined {
	// Start from a deep copy of existing formatProps (preserving align, verticalAlign,
	// speaker, isBackground, style, and any existing words when includeWords is false).
	const base: LineFormatProps = existingProps
		? {
				...(existingProps.align !== undefined ? { align: existingProps.align } : {}),
				...(existingProps.verticalAlign !== undefined
					? { verticalAlign: existingProps.verticalAlign }
					: {}),
				...(existingProps.speaker !== undefined ? { speaker: existingProps.speaker } : {}),
				...(existingProps.isBackground !== undefined
					? { isBackground: existingProps.isBackground }
					: {}),
				...(existingProps.style !== undefined ? { style: { ...existingProps.style } } : {}),
				...(existingProps.words !== undefined
					? {
							words: existingProps.words.map((w) => ({
								text: w.text,
								startMs: w.startMs,
								...(w.endMs !== undefined ? { endMs: w.endMs } : {}),
								...(w.confidence !== undefined ? { confidence: w.confidence } : {})
							}))
						}
					: {})
			}
		: {};

	if (includeWords && proposed.words.length > 0) {
		base.words = toWordTimings(proposed);
	}

	return Object.keys(base).length > 0 ? base : undefined;
}

/**
 * Apply checked `diffRows` onto `existingLines`, preserving untouched lines and all
 * existing `formatProps` (`align`, `speaker`, `isBackground`, `style`, etc.).
 *
 * Output lines are sorted chronologically by `timestamp` with strictly unique integer
 * timestamps (minimum 1ms separation for duplicates).
 */
export function applyAlignMerge(
	existingLines: readonly StudioLyricsLine[],
	diffRows: readonly DiffRow[],
	opts: ApplyAlignMergeOptions
): StudioLyricsLine[] {
	const wordsOnly = opts.wordsOnly ?? false;
	const checkedByExistingId = new Map<string, DiffRow>();
	const newLinesToAppend: StudioLyricsLine[] = [];

	for (const row of diffRows) {
		if (!row.checked) {
			continue;
		}

		if (row.existing) {
			checkedByExistingId.set(row.existing.id, row);
		} else if (!wordsOnly) {
			// In wordsOnly mode there is no existing line to pin the word timings to, so
			// rows without a match are skipped instead of being appended as new lines.
			const timestamp = Math.max(0, Math.round(row.proposed.timestamp));
			const newLine: StudioLyricsLine = {
				id: row.id ?? row.proposed.id ?? createLineId(),
				timestamp,
				text: row.proposed.text,
				confidence: row.proposed.confidence
			};
			if (row.proposed.endTimestamp !== null && row.proposed.endTimestamp !== undefined) {
				newLine.endTimestamp = Math.max(timestamp + 1, Math.round(row.proposed.endTimestamp));
			}
			const formatProps = mergeFormatProps(undefined, row.proposed, opts.includeWords);
			if (formatProps) {
				newLine.formatProps = formatProps;
			}
			newLinesToAppend.push(newLine);
		}
	}

	// Every existing line is visited here regardless of whether it has a checked diff row,
	// so lines outside the submitted/selected set (or simply left unchecked) always fall
	// through to `cloneLine(existing)` below and are returned completely untouched.
	const mergedExisting = existingLines.map((existing) => {
		const row = checkedByExistingId.get(existing.id);
		if (!row) {
			return cloneLine(existing);
		}

		if (wordsOnly) {
			// Line timing is pinned: keep timestamp/endTimestamp exactly as they were (including
			// an open-ended `undefined` endTimestamp) and only refresh words + confidence.
			const updated = cloneLine(existing);
			updated.confidence = row.proposed.confidence;
			const formatProps = mergeFormatProps(existing.formatProps, row.proposed, true);
			if (formatProps) {
				updated.formatProps = formatProps;
			} else {
				delete updated.formatProps;
			}
			return updated;
		}

		const timestamp = Math.max(0, Math.round(row.proposed.timestamp));
		const updated: StudioLyricsLine = {
			id: existing.id,
			timestamp,
			text: row.proposed.text || existing.text,
			confidence: row.proposed.confidence
		};

		if (row.proposed.endTimestamp !== null && row.proposed.endTimestamp !== undefined) {
			updated.endTimestamp = Math.max(timestamp + 1, Math.round(row.proposed.endTimestamp));
		}

		const formatProps = mergeFormatProps(existing.formatProps, row.proposed, opts.includeWords);
		if (formatProps) {
			updated.formatProps = formatProps;
		}

		return updated;
	});

	return ensureUniqueTimestamps([...mergedExisting, ...newLinesToAppend]);
}
