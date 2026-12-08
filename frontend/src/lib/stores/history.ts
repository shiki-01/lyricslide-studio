/**
 * Generic Undo/Redo history stack with drag/continuous-edit transaction batching.
 *
 * Pure TypeScript (no framework dependency) so it can be thoroughly unit-tested
 * and used directly from Svelte 5 runes stores.
 */

export interface HistoryEntry<T> {
	state: T;
	label: string;
	timestamp: number;
}

export interface HistoryStackOptions<T> {
	/** Maximum number of undo steps retained in `past`. Defaults to 100. */
	maxSize?: number;
	/** Custom snapshot cloner. Defaults to a proxy-safe deep clone. */
	clone?: (state: T) => T;
	/** Label for the initial snapshot. */
	initialLabel?: string;
}

/**
 * Proxy-safe deep clone for plain state graphs (arrays, plain objects, Set, Map, Date).
 * Avoids `structuredClone`'s `DataCloneError` on Svelte 5 `$state` proxies.
 */
export function deepClone<T>(value: T): T {
	if (value === null || typeof value !== 'object') {
		return value;
	}
	if (value instanceof Date) {
		return new Date(value.getTime()) as unknown as T;
	}
	if (Array.isArray(value)) {
		return value.map((item) => deepClone(item)) as unknown as T;
	}
	if (value instanceof Set) {
		const copy = new Set<unknown>();
		for (const item of value) {
			copy.add(deepClone(item));
		}
		return copy as unknown as T;
	}
	if (value instanceof Map) {
		const copy = new Map<unknown, unknown>();
		for (const [k, v] of value) {
			copy.set(deepClone(k), deepClone(v));
		}
		return copy as unknown as T;
	}
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(value as Record<string, unknown>)) {
		out[key] = deepClone((value as Record<string, unknown>)[key]);
	}
	return out as T;
}

export class HistoryStack<T> {
	private past: HistoryEntry<T>[] = [];
	private present: HistoryEntry<T>;
	private future: HistoryEntry<T>[] = [];
	private transactionBase: T | null = null;
	private readonly maxSize: number;
	private readonly clone: (state: T) => T;

	constructor(initialState: T, options: HistoryStackOptions<T> = {}) {
		this.maxSize = Math.max(1, Math.floor(options.maxSize ?? 100));
		this.clone = options.clone ?? deepClone;
		this.present = {
			state: this.clone(initialState),
			label: options.initialLabel ?? 'Initial',
			timestamp: Date.now()
		};
	}

	get current(): T {
		return this.clone(this.present.state);
	}

	get canUndo(): boolean {
		return this.past.length > 0;
	}

	get canRedo(): boolean {
		return this.future.length > 0;
	}

	get undoCount(): number {
		return this.past.length;
	}

	get redoCount(): number {
		return this.future.length;
	}

	/** Label of the action that will be undone on the next `undo()`. */
	get undoLabel(): string | null {
		return this.past.length > 0 ? this.present.label : null;
	}

	/** Label of the action that will be re-applied on the next `redo()`. */
	get redoLabel(): string | null {
		return this.future.length > 0 ? this.future[this.future.length - 1].label : null;
	}

	get isInTransaction(): boolean {
		return this.transactionBase !== null;
	}

	push(state: T, label = 'Edit'): void {
		// Any open transaction is superseded by an explicit push.
		this.transactionBase = null;

		this.past.push(this.present);
		if (this.past.length > this.maxSize) {
			this.past.splice(0, this.past.length - this.maxSize);
		}
		this.present = {
			state: this.clone(state),
			label,
			timestamp: Date.now()
		};
		this.future = [];
	}

	undo(): T | null {
		if (!this.canUndo) return null;
		this.transactionBase = null;

		const previous = this.past.pop()!;
		this.future.push(this.present);
		this.present = previous;
		return this.clone(this.present.state);
	}

	redo(): T | null {
		if (!this.canRedo) return null;
		this.transactionBase = null;

		const next = this.future.pop()!;
		this.past.push(this.present);
		if (this.past.length > this.maxSize) {
			this.past.splice(0, this.past.length - this.maxSize);
		}
		this.present = next;
		return this.clone(this.present.state);
	}

	/**
	 * Begin batching continuous edits (e.g. pointer drag on the timeline) into a
	 * single undoable transaction. Records `baseState` (or current snapshot if omitted).
	 */
	beginTransaction(baseState?: T): void {
		if (this.transactionBase !== null) {
			// Already inside a transaction: keep the original base snapshot.
			return;
		}
		this.transactionBase = this.clone(baseState !== undefined ? baseState : this.present.state);
	}

	/**
	 * Finalize the active transaction by pushing a single undoable step from the
	 * recorded `baseState` to `finalState`.
	 */
	commitTransaction(finalState: T, label = 'Edit'): void {
		const base = this.transactionBase;
		this.transactionBase = null;

		if (base !== null) {
			this.past.push({
				state: base,
				label: this.present.label,
				timestamp: this.present.timestamp
			});
			if (this.past.length > this.maxSize) {
				this.past.splice(0, this.past.length - this.maxSize);
			}
			this.present = {
				state: this.clone(finalState),
				label,
				timestamp: Date.now()
			};
			this.future = [];
			return;
		}

		// Fallback if commitTransaction is called without an active transaction.
		this.push(finalState, label);
	}

	/**
	 * Abort the active transaction without adding an undo entry, returning a clone
	 * of the pre-transaction base state so the caller can restore live UI state.
	 */
	cancelTransaction(): T | null {
		if (this.transactionBase === null) return null;
		const base = this.transactionBase;
		this.transactionBase = null;
		return this.clone(base);
	}

	/**
	 * Clear undo/redo history (and any open transaction). Optionally replaces the
	 * current baseline state.
	 */
	clear(newInitialState?: T, label = 'Initial'): void {
		this.past = [];
		this.future = [];
		this.transactionBase = null;
		if (newInitialState !== undefined) {
			this.present = {
				state: this.clone(newInitialState),
				label,
				timestamp: Date.now()
			};
		}
	}
}
