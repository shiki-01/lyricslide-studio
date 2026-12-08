import { generateLineId } from '../../formats/id';
import type { StudioLyricsLine } from '../../types/lyrics';

/**
 * Pure state machine for manual tap-sync: breaks plain (timestamp-less) lyrics into
 * rows, then taps them in order to `StudioLyricsLine`s as the song plays.
 */
export type TapSyncMode = 'step' | 'hold';

export interface PendingHold {
	rowIndex: number;
	timestamp: number;
}

export interface TapSyncState {
	rows: string[];
	mode: TapSyncMode;
	results: StudioLyricsLine[];
	cursor: number;
	pendingHold: PendingHold | null;
}

/** Splits plain lyrics text into non-empty rows and starts a fresh tap-sync session. */
export function createTapSyncState(text: string, mode: TapSyncMode = 'step'): TapSyncState {
	const rows = String(text ?? '')
		.replace(/\r\n/g, '\n')
		.replace(/\r/g, '\n')
		.split('\n')
		.map((r) => r.trim())
		.filter((r) => r.length > 0);
	return { rows, mode, results: [], cursor: 0, pendingHold: null };
}

/** Switches step/hold mode. Cancels any pending hold (it can no longer be completed). */
export function setTapSyncMode(state: TapSyncState, mode: TapSyncMode): TapSyncState {
	if (state.mode === mode && !state.pendingHold) return state;
	return { ...state, mode, pendingHold: null };
}

export function isTapSyncComplete(state: TapSyncState): boolean {
	return state.cursor >= state.rows.length;
}

export function currentRowText(state: TapSyncState): string | null {
	return state.rows[state.cursor] ?? null;
}

export function nextRowText(state: TapSyncState): string | null {
	return state.rows[state.cursor + 1] ?? null;
}

/** Ensures `timestamp` is strictly after the last committed tap, auto-bumping a duplicate/earlier tap. */
function dedupeTimestamp(state: TapSyncState, timestamp: number): number {
	const last = state.results[state.results.length - 1];
	return last && timestamp <= last.timestamp ? last.timestamp + 1 : timestamp;
}

/** Step mode: one press records the current row at `nowMs` and advances to the next row. */
export function recordStepTap(state: TapSyncState, nowMs: number): TapSyncState {
	if (state.mode !== 'step' || isTapSyncComplete(state)) return state;
	const text = state.rows[state.cursor];
	const timestamp = dedupeTimestamp(state, nowMs);
	const line: StudioLyricsLine = { id: generateLineId(), timestamp, text };
	return { ...state, results: [...state.results, line], cursor: state.cursor + 1 };
}

/** Hold mode, key/press down: records the current row's start. No-op if a hold is already pending. */
export function recordHoldStart(state: TapSyncState, nowMs: number): TapSyncState {
	if (state.mode !== 'hold' || isTapSyncComplete(state) || state.pendingHold) return state;
	const timestamp = dedupeTimestamp(state, nowMs);
	return { ...state, pendingHold: { rowIndex: state.cursor, timestamp } };
}

/** Hold mode, key/press up: records the pending row's end and commits it. No-op if nothing is pending. */
export function recordHoldEnd(state: TapSyncState, nowMs: number): TapSyncState {
	if (state.mode !== 'hold' || !state.pendingHold) return state;
	const { rowIndex, timestamp } = state.pendingHold;
	// Guard: endTimestamp must land strictly after timestamp even if release races the press.
	const endTimestamp = Math.max(nowMs, timestamp + 1);
	const line: StudioLyricsLine = {
		id: generateLineId(),
		timestamp,
		endTimestamp,
		text: state.rows[rowIndex]
	};
	return { ...state, results: [...state.results, line], cursor: rowIndex + 1, pendingHold: null };
}

/** Cancels a pending hold without committing it. No-op if nothing is pending. */
export function cancelPendingHold(state: TapSyncState): TapSyncState {
	return state.pendingHold ? { ...state, pendingHold: null } : state;
}

/** Undo Tap: cancels a pending hold if any, otherwise removes the last committed tap. */
export function undoLastTap(state: TapSyncState): TapSyncState {
	if (state.pendingHold) return cancelPendingHold(state);
	if (state.results.length === 0) return state;
	return { ...state, results: state.results.slice(0, -1), cursor: state.cursor - 1 };
}

/** Clears every committed tap and pending hold, keeping the loaded rows and mode. */
export function resetTapSync(state: TapSyncState): TapSyncState {
	return { ...state, results: [], cursor: 0, pendingHold: null };
}

/** The committed taps so far, in row order, ready to apply to a project's lines. */
export function tapSyncResultLines(state: TapSyncState): StudioLyricsLine[] {
	return state.results;
}
