import { describe, expect, it } from 'vitest';
import { HistoryStack } from './history';

interface DummyState {
	count: number;
	items: string[];
}

describe('HistoryStack', () => {
	it('handles push, undo, redo, and labels accurately', () => {
		const stack = new HistoryStack<DummyState>({ count: 0, items: ['a'] });
		expect(stack.canUndo).toBe(false);
		expect(stack.canRedo).toBe(false);
		expect(stack.undoLabel).toBeNull();
		expect(stack.redoLabel).toBeNull();

		stack.push({ count: 1, items: ['a', 'b'] }, 'Add b');
		stack.push({ count: 2, items: ['a', 'b', 'c'] }, 'Add c');

		expect(stack.canUndo).toBe(true);
		expect(stack.undoCount).toBe(2);
		expect(stack.undoLabel).toBe('Add c');

		const undone1 = stack.undo();
		expect(undone1).toEqual({ count: 1, items: ['a', 'b'] });
		expect(stack.canRedo).toBe(true);
		expect(stack.redoLabel).toBe('Add c');
		expect(stack.undoLabel).toBe('Add b');

		const undone2 = stack.undo();
		expect(undone2).toEqual({ count: 0, items: ['a'] });
		expect(stack.canUndo).toBe(false);
		expect(stack.undo()).toBeNull();

		const redone = stack.redo();
		expect(redone).toEqual({ count: 1, items: ['a', 'b'] });
		expect(stack.redoCount).toBe(1);
	});

	it('clears the redo stack when pushing after undo', () => {
		const stack = new HistoryStack<number>(0);
		stack.push(1, 'Step 1');
		stack.push(2, 'Step 2');
		stack.undo();
		expect(stack.canRedo).toBe(true);

		stack.push(99, 'Branch');
		expect(stack.canRedo).toBe(false);
		expect(stack.redo()).toBeNull();
		expect(stack.current).toBe(99);
		expect(stack.undo()).toBe(1);
	});

	it('enforces maxSize by evicting the oldest undo entries', () => {
		const stack = new HistoryStack<number>(0, { maxSize: 3 });
		stack.push(1);
		stack.push(2);
		stack.push(3);
		stack.push(4);
		stack.push(5);

		expect(stack.undoCount).toBe(3);
		expect(stack.undo()).toBe(4);
		expect(stack.undo()).toBe(3);
		expect(stack.undo()).toBe(2);
		expect(stack.undo()).toBeNull();
	});

	it('isolates snapshots from external mutations', () => {
		const source: DummyState = { count: 1, items: ['x'] };
		const stack = new HistoryStack<DummyState>(source);
		source.items.push('mutated');

		expect(stack.current).toEqual({ count: 1, items: ['x'] });

		const snap = stack.current;
		snap.items.push('mutated-again');
		expect(stack.current).toEqual({ count: 1, items: ['x'] });
	});

	it('batches continuous drag edits into a single transaction', () => {
		const stack = new HistoryStack<DummyState>({ count: 10, items: ['line1'] });

		// Simulate drag start -> multiple live previews -> drag commit.
		stack.beginTransaction({ count: 10, items: ['line1'] });
		expect(stack.isInTransaction).toBe(true);
		// Nested beginTransaction should keep the original base state.
		stack.beginTransaction({ count: 15, items: ['line1'] });

		stack.commitTransaction({ count: 42, items: ['line1'] }, 'Drag line');
		expect(stack.isInTransaction).toBe(false);
		expect(stack.undoCount).toBe(1);
		expect(stack.undoLabel).toBe('Drag line');
		expect(stack.current).toEqual({ count: 42, items: ['line1'] });

		// One undo returns directly to pre-drag base state.
		expect(stack.undo()).toEqual({ count: 10, items: ['line1'] });
		expect(stack.canUndo).toBe(false);

		// Redo returns to committed drag state.
		expect(stack.redo()).toEqual({ count: 42, items: ['line1'] });
	});

	it('restores baseState and leaves history unchanged on cancelTransaction', () => {
		const stack = new HistoryStack<DummyState>({ count: 1, items: ['a'] });
		stack.push({ count: 2, items: ['a', 'b'] }, 'Edit');

		stack.beginTransaction({ count: 2, items: ['a', 'b'] });
		const restored = stack.cancelTransaction();

		expect(restored).toEqual({ count: 2, items: ['a', 'b'] });
		expect(stack.isInTransaction).toBe(false);
		expect(stack.undoCount).toBe(1);
		expect(stack.current).toEqual({ count: 2, items: ['a', 'b'] });
		expect(stack.cancelTransaction()).toBeNull();
	});

	it('clears history and resets baseline when clear() is called', () => {
		const stack = new HistoryStack<number>(1);
		stack.push(2);
		stack.push(3);
		stack.undo();

		stack.clear(100, 'Reset');
		expect(stack.canUndo).toBe(false);
		expect(stack.canRedo).toBe(false);
		expect(stack.current).toBe(100);
	});
});
