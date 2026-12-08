/**
 * Minimal Svelte 5 runes store for transient toast notifications shown by `ToastContainer`.
 */

export type ToastKind = 'success' | 'error' | 'info';

export interface ToastItem {
	id: string;
	kind: ToastKind;
	message: string;
}

const DEFAULT_DURATION_MS = 3200;

function createToastId(): string {
	return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
		? crypto.randomUUID()
		: `toast-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class ToastStore {
	items = $state<ToastItem[]>([]);

	push(kind: ToastKind, message: string, durationMs = DEFAULT_DURATION_MS): string {
		const id = createToastId();
		this.items = [...this.items, { id, kind, message }];
		if (durationMs > 0) {
			setTimeout(() => this.dismiss(id), durationMs);
		}
		return id;
	}

	dismiss(id: string): void {
		this.items = this.items.filter((item) => item.id !== id);
	}
}

export const toastStore = new ToastStore();
