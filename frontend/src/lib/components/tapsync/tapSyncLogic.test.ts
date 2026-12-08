import { describe, expect, it } from 'vitest';
import {
	cancelPendingHold,
	createTapSyncState,
	currentRowText,
	isTapSyncComplete,
	nextRowText,
	recordHoldEnd,
	recordHoldStart,
	recordStepTap,
	resetTapSync,
	setTapSyncMode,
	tapSyncResultLines,
	undoLastTap
} from './tapSyncLogic';

describe('createTapSyncState', () => {
	it('splits plain text into non-empty rows', () => {
		const state = createTapSyncState('line one\n\n  line two  \n\nline three');
		expect(state.rows).toEqual(['line one', 'line two', 'line three']);
		expect(state.cursor).toBe(0);
		expect(state.results).toEqual([]);
		expect(state.mode).toBe('step');
	});
});

describe('recordStepTap', () => {
	it('records the current row at nowMs and advances the cursor', () => {
		let state = createTapSyncState('a\nb\nc');
		state = recordStepTap(state, 1000);
		expect(state.cursor).toBe(1);
		expect(state.results).toEqual([{ id: expect.any(String), timestamp: 1000, text: 'a' }]);

		state = recordStepTap(state, 2000);
		expect(state.cursor).toBe(2);
		expect(state.results[1]).toMatchObject({ timestamp: 2000, text: 'b' });
	});

	it('auto-corrects a duplicate or earlier timestamp to prev.timestamp + 1', () => {
		let state = createTapSyncState('a\nb');
		state = recordStepTap(state, 1000);
		state = recordStepTap(state, 1000); // same ms as previous tap
		expect(state.results[1].timestamp).toBe(1001);
	});

	it('also corrects a timestamp earlier than the previous tap', () => {
		let state = createTapSyncState('a\nb');
		state = recordStepTap(state, 5000);
		state = recordStepTap(state, 3000); // playhead moved backwards
		expect(state.results[1].timestamp).toBe(5001);
	});

	it('is a no-op once every row has been tapped', () => {
		let state = createTapSyncState('a');
		state = recordStepTap(state, 1000);
		const after = recordStepTap(state, 2000);
		expect(after).toBe(state);
	});

	it('is a no-op in hold mode', () => {
		const state = createTapSyncState('a', 'hold');
		const after = recordStepTap(state, 1000);
		expect(after).toBe(state);
	});
});

describe('hold mode', () => {
	it('records timestamp on hold start and endTimestamp on hold end', () => {
		let state = createTapSyncState('a\nb', 'hold');
		state = recordHoldStart(state, 1000);
		expect(state.pendingHold).toEqual({ rowIndex: 0, timestamp: 1000 });
		expect(state.results).toEqual([]);

		state = recordHoldEnd(state, 1500);
		expect(state.pendingHold).toBeNull();
		expect(state.cursor).toBe(1);
		expect(state.results[0]).toMatchObject({ timestamp: 1000, endTimestamp: 1500, text: 'a' });
	});

	it('guards endTimestamp from landing at or before timestamp on a racing release', () => {
		let state = createTapSyncState('a', 'hold');
		state = recordHoldStart(state, 1000);
		state = recordHoldEnd(state, 1000); // release reported at/before the press
		expect(state.results[0].endTimestamp).toBe(1001);
	});

	it('ignores a second hold start while one is already pending', () => {
		let state = createTapSyncState('a', 'hold');
		state = recordHoldStart(state, 1000);
		const after = recordHoldStart(state, 1200);
		expect(after.pendingHold).toEqual({ rowIndex: 0, timestamp: 1000 });
	});

	it('ignores hold end with nothing pending', () => {
		const state = createTapSyncState('a', 'hold');
		const after = recordHoldEnd(state, 1000);
		expect(after).toBe(state);
	});

	it('cancelPendingHold clears a pending hold without committing it', () => {
		let state = createTapSyncState('a', 'hold');
		state = recordHoldStart(state, 1000);
		state = cancelPendingHold(state);
		expect(state.pendingHold).toBeNull();
		expect(state.results).toEqual([]);
		expect(state.cursor).toBe(0);
	});

	it('dedupes a hold start against the previous committed tap\'s start timestamp', () => {
		let state = createTapSyncState('a\nb', 'hold');
		state = recordHoldStart(state, 1000);
		state = recordHoldEnd(state, 1500);
		state = recordHoldStart(state, 1000); // same ms as the previous line's timestamp
		expect(state.pendingHold?.timestamp).toBe(1001);
	});
});

describe('setTapSyncMode', () => {
	it('cancels a pending hold when switching modes', () => {
		let state = createTapSyncState('a', 'hold');
		state = recordHoldStart(state, 1000);
		state = setTapSyncMode(state, 'step');
		expect(state.mode).toBe('step');
		expect(state.pendingHold).toBeNull();
	});
});

describe('undoLastTap', () => {
	it('cancels a pending hold first, before touching committed results', () => {
		let state = createTapSyncState('a\nb', 'hold');
		state = recordHoldStart(state, 1000);
		state = undoLastTap(state);
		expect(state.pendingHold).toBeNull();
		expect(state.cursor).toBe(0);
		expect(state.results).toEqual([]);
	});

	it('removes the last committed tap and rewinds the cursor', () => {
		let state = createTapSyncState('a\nb');
		state = recordStepTap(state, 1000);
		state = recordStepTap(state, 2000);
		state = undoLastTap(state);
		expect(state.cursor).toBe(1);
		expect(state.results).toHaveLength(1);
		expect(state.results[0].text).toBe('a');
	});

	it('is a no-op with nothing tapped yet', () => {
		const state = createTapSyncState('a');
		const after = undoLastTap(state);
		expect(after).toBe(state);
	});
});

describe('resetTapSync', () => {
	it('clears results, cursor and pending hold but keeps rows and mode', () => {
		let state = createTapSyncState('a\nb', 'hold');
		state = recordHoldStart(state, 1000);
		state = resetTapSync(state);
		expect(state.results).toEqual([]);
		expect(state.cursor).toBe(0);
		expect(state.pendingHold).toBeNull();
		expect(state.rows).toEqual(['a', 'b']);
		expect(state.mode).toBe('hold');
	});
});

describe('isTapSyncComplete / currentRowText / nextRowText', () => {
	it('tracks progress through the rows', () => {
		let state = createTapSyncState('a\nb');
		expect(isTapSyncComplete(state)).toBe(false);
		expect(currentRowText(state)).toBe('a');
		expect(nextRowText(state)).toBe('b');

		state = recordStepTap(state, 1000);
		expect(currentRowText(state)).toBe('b');
		expect(nextRowText(state)).toBeNull();

		state = recordStepTap(state, 2000);
		expect(isTapSyncComplete(state)).toBe(true);
		expect(currentRowText(state)).toBeNull();
	});
});

describe('tapSyncResultLines', () => {
	it('returns the committed lines in row order, ready to apply to a project', () => {
		let state = createTapSyncState('a\nb');
		state = recordStepTap(state, 1000);
		state = recordStepTap(state, 2000);
		expect(tapSyncResultLines(state).map((l) => l.text)).toEqual(['a', 'b']);
	});
});
