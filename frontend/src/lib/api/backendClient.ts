/**
 * Type-safe client for the local AI alignment backend (FastAPI, default `http://127.0.0.1:8765`).
 *
 * Designed for graceful degradation: `checkHealth()` never throws on connection refused,
 * timeout, or non-OK status and instead returns `null` so the app continues cleanly in
 * pure-Web mode.
 */

import { DEFAULT_BACKEND_URL } from '$lib/stores/settingsStore.svelte';
import type {
	AlignJobCreateResponse,
	AlignRequest,
	AudioUploadResponse,
	HealthResponse,
	JobEvent
} from '$lib/types/api';

const TERMINAL_EVENT_TYPES = new Set<JobEvent['type']>(['completed', 'cancelled', 'error']);

export class BackendClientError extends Error {
	readonly status?: number;
	readonly detail?: string;

	constructor(message: string, options?: { status?: number; detail?: string; cause?: unknown }) {
		super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
		this.name = 'BackendClientError';
		this.status = options?.status;
		this.detail = options?.detail;
	}
}

/**
 * Normalize a backend base URL by trimming whitespace and stripping trailing slashes.
 * Falls back to `DEFAULT_BACKEND_URL` when blank.
 */
export function normalizeBaseUrl(baseUrl: string): string {
	const trimmed = String(baseUrl ?? '').trim().replace(/\/+$/, '');
	return trimmed.length > 0 ? trimmed : DEFAULT_BACKEND_URL;
}

/**
 * Join a backend base URL with a relative path (or return an absolute `http(s)://` URL unchanged).
 */
export function resolveBackendUrl(baseUrl: string, relativeOrAbsoluteUrl: string): string {
	const target = String(relativeOrAbsoluteUrl ?? '').trim();
	if (/^https?:\/\//i.test(target)) {
		return target;
	}
	const base = normalizeBaseUrl(baseUrl);
	if (!target) {
		return base;
	}
	const normalizedPath = target.startsWith('/') ? target : `/${target}`;
	return `${base}${normalizedPath}`;
}

async function extractErrorDetail(response: Response): Promise<string | undefined> {
	const contentType = response.headers.get('content-type') ?? '';
	try {
		if (contentType.includes('application/json')) {
			const body = (await response.json()) as { detail?: unknown; message?: unknown };
			if (typeof body?.detail === 'string' && body.detail.trim()) {
				return body.detail.trim();
			}
			if (typeof body?.message === 'string' && body.message.trim()) {
				return body.message.trim();
			}
		} else {
			const text = (await response.text()).trim();
			if (text) return text;
		}
	} catch {
		// Ignore secondary body parsing failures.
	}
	return undefined;
}

async function throwForResponse(response: Response, action: string): Promise<never> {
	const detail = await extractErrorDetail(response);
	const summary = detail
		? `${action} failed (${response.status}): ${detail}`
		: `${action} failed (${response.status} ${response.statusText || 'HTTP Error'})`;
	throw new BackendClientError(summary, {
		status: response.status,
		detail
	});
}

function isValidHealthResponse(value: unknown): value is HealthResponse {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as Partial<HealthResponse>;
	return (
		candidate.status === 'ok' &&
		typeof candidate.version === 'string' &&
		(candidate.device === 'cuda' || candidate.device === 'mps' || candidate.device === 'cpu') &&
		typeof candidate.ffmpegAvailable === 'boolean' &&
		typeof candidate.demucsAvailable === 'boolean' &&
		Array.isArray(candidate.availableEngines)
	);
}

/**
 * Check whether the local AI backend is reachable and healthy.
 * Never throws: returns `null` on timeout, connection refused, or non-2xx / invalid responses.
 */
export async function checkHealth(
	baseUrl: string,
	timeoutMs = 2500
): Promise<HealthResponse | null> {
	const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
	const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 2500;
	const timer =
		controller !== null
			? setTimeout(() => {
					controller.abort();
				}, safeTimeout)
			: null;

	try {
		const url = resolveBackendUrl(baseUrl, '/api/health');
		const response = await fetch(url, {
			method: 'GET',
			headers: { Accept: 'application/json' },
			signal: controller?.signal
		});
		if (!response.ok) {
			return null;
		}
		const payload: unknown = await response.json();
		return isValidHealthResponse(payload) ? payload : null;
	} catch {
		return null;
	} finally {
		if (timer !== null) {
			clearTimeout(timer);
		}
	}
}

/**
 * Upload an audio Blob to `/api/audio/upload` as multipart form-data (`file` field).
 */
export async function uploadAudio(
	baseUrl: string,
	file: Blob,
	filename: string
): Promise<AudioUploadResponse> {
	const safeName = filename.trim() || 'audio.bin';
	const formData = new FormData();
	formData.append('file', file, safeName);

	const url = resolveBackendUrl(baseUrl, '/api/audio/upload');
	const response = await fetch(url, {
		method: 'POST',
		body: formData
	});

	if (!response.ok) {
		await throwForResponse(response, 'Audio upload');
	}

	return (await response.json()) as AudioUploadResponse;
}

/**
 * Start a forced alignment / transcription job via `POST /api/align`.
 */
export async function startAlignJob(
	baseUrl: string,
	req: AlignRequest
): Promise<AlignJobCreateResponse> {
	const url = resolveBackendUrl(baseUrl, '/api/align');
	const response = await fetch(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Accept: 'application/json'
		},
		body: JSON.stringify(req)
	});

	if (!response.ok) {
		await throwForResponse(response, 'Start alignment job');
	}

	return (await response.json()) as AlignJobCreateResponse;
}

/**
 * Request immediate cancellation of a running or queued job via `POST /api/jobs/{jobId}/cancel`.
 */
export async function cancelAlignJob(baseUrl: string, jobId: string): Promise<void> {
	const url = resolveBackendUrl(baseUrl, `/api/jobs/${encodeURIComponent(jobId)}/cancel`);
	const response = await fetch(url, {
		method: 'POST',
		headers: { Accept: 'application/json' }
	});

	if (!response.ok) {
		await throwForResponse(response, 'Cancel alignment job');
	}
}

/**
 * Parse a raw SSE data payload into a `JobEvent`.
 */
function parseJobEventJson(raw: string): JobEvent | null {
	try {
		const parsed = JSON.parse(raw) as Partial<JobEvent>;
		if (parsed && typeof parsed === 'object' && typeof parsed.type === 'string') {
			return parsed as JobEvent;
		}
		return null;
	} catch {
		return null;
	}
}

/**
 * Subscribe to real-time SSE `JobEvent` updates for `GET /api/jobs/{jobId}/events`.
 *
 * Uses native `EventSource` when available and falls back to `fetch` streaming otherwise.
 * Automatically closes the stream upon receiving a terminal event (`completed`, `cancelled`,
 * or `error`). Returns an idempotent unsubscribe function.
 */
export function subscribeJobEvents(
	baseUrl: string,
	jobId: string,
	onEvent: (ev: JobEvent) => void,
	onError?: (err: unknown) => void
): () => void {
	const url = resolveBackendUrl(baseUrl, `/api/jobs/${encodeURIComponent(jobId)}/events`);
	let closed = false;

	if (typeof EventSource !== 'undefined') {
		const source = new EventSource(url);

		const close = () => {
			if (closed) return;
			closed = true;
			source.close();
		};

		const handleData = (rawData: string) => {
			if (closed) return;
			const event = parseJobEventJson(rawData);
			if (!event) return;
			const isTerminal = TERMINAL_EVENT_TYPES.has(event.type);
			if (isTerminal) {
				close();
			}
			onEvent(event);
		};

		source.onmessage = (msg) => {
			if (typeof msg.data === 'string') {
				handleData(msg.data);
			}
		};

		source.onerror = (err) => {
			if (closed) return;
			close();
			onError?.(err);
		};

		return close;
	}

	// Fallback: fetch streaming SSE parser (for environments without EventSource).
	const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;

	const close = () => {
		if (closed) return;
		closed = true;
		controller?.abort();
	};

	void (async () => {
		try {
			const response = await fetch(url, {
				method: 'GET',
				headers: { Accept: 'text/event-stream' },
				signal: controller?.signal
			});
			if (!response.ok || !response.body) {
				if (!closed) {
					close();
					onError?.(
						new BackendClientError(`Job event stream failed (${response.status})`, {
							status: response.status
						})
					);
				}
				return;
			}

			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			let buffer = '';

			while (!closed) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });

				const chunks = buffer.split(/\r?\n\r?\n/);
				buffer = chunks.pop() ?? '';

				for (const chunk of chunks) {
					if (closed) break;
					const dataLines = chunk
						.split(/\r?\n/)
						.filter((line) => line.startsWith('data:'))
						.map((line) => line.slice(5).trimStart());
					if (dataLines.length === 0) continue;

					const ev = parseJobEventJson(dataLines.join('\n'));
					if (!ev) continue;
					const isTerminal = TERMINAL_EVENT_TYPES.has(ev.type);
					if (isTerminal) {
						close();
					}
					onEvent(ev);
				}
			}
		} catch (err) {
			if (!closed) {
				close();
				onError?.(err);
			}
		}
	})();

	return close;
}

/**
 * Download an audio file (e.g. `/api/audio/{id}/vocals` or `/api/audio/{id}/source`) as a `Blob`.
 */
export async function fetchAudioBlob(
	baseUrl: string,
	relativeOrAbsoluteUrl: string
): Promise<Blob> {
	const url = resolveBackendUrl(baseUrl, relativeOrAbsoluteUrl);
	const response = await fetch(url, { method: 'GET' });
	if (!response.ok) {
		await throwForResponse(response, 'Fetch audio');
	}
	return response.blob();
}
