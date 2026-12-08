import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
	AlignJobCreateResponse,
	AudioUploadResponse,
	HealthResponse,
	JobEvent
} from '$lib/types/api';
import {
	BackendClientError,
	cancelAlignJob,
	checkHealth,
	fetchAudioBlob,
	normalizeBaseUrl,
	resolveBackendUrl,
	startAlignJob,
	subscribeJobEvents,
	uploadAudio
} from './backendClient';

const SAMPLE_HEALTH: HealthResponse = {
	status: 'ok',
	version: '0.1.0',
	device: 'cuda',
	gpuName: 'NVIDIA GeForce RTX 3060 Ti',
	ffmpegAvailable: true,
	demucsAvailable: true,
	availableEngines: ['stable-ts']
};

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('normalizeBaseUrl & resolveBackendUrl', () => {
	it('normalizes trailing slashes and joins relative paths cleanly', () => {
		expect(normalizeBaseUrl('http://127.0.0.1:8765///')).toBe('http://127.0.0.1:8765');
		expect(normalizeBaseUrl('   ')).toBe('http://127.0.0.1:8765');
		expect(resolveBackendUrl('http://127.0.0.1:8765/', '/api/health')).toBe(
			'http://127.0.0.1:8765/api/health'
		);
		expect(resolveBackendUrl('http://127.0.0.1:8765', 'api/audio/123/vocals')).toBe(
			'http://127.0.0.1:8765/api/audio/123/vocals'
		);
	});

	it('returns absolute http(s) URLs unchanged', () => {
		expect(
			resolveBackendUrl('http://127.0.0.1:8765', 'https://cdn.example.com/audio/vocals.wav')
		).toBe('https://cdn.example.com/audio/vocals.wav');
		expect(
			resolveBackendUrl('http://127.0.0.1:8765', 'http://localhost:9000/api/audio/1/source')
		).toBe('http://localhost:9000/api/audio/1/source');
	});
});

describe('checkHealth', () => {
	it('returns HealthResponse on 200 OK', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(JSON.stringify(SAMPLE_HEALTH), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			})
		);
		vi.stubGlobal('fetch', fetchMock);

		const res = await checkHealth('http://127.0.0.1:8765/');
		expect(res).toEqual(SAMPLE_HEALTH);
		expect(fetchMock).toHaveBeenCalledWith(
			'http://127.0.0.1:8765/api/health',
			expect.objectContaining({ method: 'GET' })
		);
	});

	it('accepts Apple Silicon mps device in HealthResponse', async () => {
		const mpsHealth: HealthResponse = {
			...SAMPLE_HEALTH,
			device: 'mps',
			gpuName: 'Apple Silicon (MPS)'
		};
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(JSON.stringify(mpsHealth), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			})
		);
		vi.stubGlobal('fetch', fetchMock);

		const res = await checkHealth('http://127.0.0.1:8765');
		expect(res).toEqual(mpsHealth);
	});

	it('returns null gracefully when connection is refused', async () => {
		const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
		vi.stubGlobal('fetch', fetchMock);

		const res = await checkHealth('http://127.0.0.1:8765');
		expect(res).toBeNull();
	});

	it('returns null gracefully on non-OK HTTP status', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response('Service Unavailable', { status: 503 }));
		vi.stubGlobal('fetch', fetchMock);

		const res = await checkHealth('http://127.0.0.1:8765');
		expect(res).toBeNull();
	});

	it('aborts and returns null gracefully on timeout', async () => {
		vi.useFakeTimers();
		const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
			return new Promise((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => {
					reject(new DOMException('The operation was aborted', 'AbortError'));
				});
			});
		});
		vi.stubGlobal('fetch', fetchMock);

		const promise = checkHealth('http://127.0.0.1:8765', 500);
		await vi.advanceTimersByTimeAsync(500);
		await expect(promise).resolves.toBeNull();
	});
});

describe('uploadAudio', () => {
	it('uploads audio blob as multipart FormData to /api/audio/upload', async () => {
		const expected: AudioUploadResponse = {
			audioId: 'abcdef0123456789',
			filename: 'song.mp3',
			durationMs: 185000,
			sampleRate: 44100,
			channels: 2,
			needsTranscode: false,
			sourceUrl: '/api/audio/abcdef0123456789/source'
		};

		const fetchMock = vi.fn().mockResolvedValue(
			new Response(JSON.stringify(expected), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			})
		);
		vi.stubGlobal('fetch', fetchMock);

		const blob = new Blob(['fake-audio-bytes'], { type: 'audio/mpeg' });
		const result = await uploadAudio('http://127.0.0.1:8765/', blob, 'song.mp3');

		expect(result).toEqual(expected);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('http://127.0.0.1:8765/api/audio/upload');
		expect(init.method).toBe('POST');
		expect(init.body).toBeInstanceOf(FormData);
		const uploaded = (init.body as FormData).get('file');
		expect(uploaded).toBeInstanceOf(File);
		expect((uploaded as File).name).toBe('song.mp3');
	});

	it('throws BackendClientError with FastAPI detail on HTTP 400', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ detail: 'Uploaded file is empty.' }), {
				status: 400,
				headers: { 'Content-Type': 'application/json' }
			})
		);
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			uploadAudio('http://127.0.0.1:8765', new Blob([]), 'empty.mp3')
		).rejects.toMatchObject({
			name: 'BackendClientError',
			status: 400,
			detail: 'Uploaded file is empty.'
		});
	});
});

describe('startAlignJob & cancelAlignJob', () => {
	it('posts AlignRequest JSON to /api/align', async () => {
		const expected: AlignJobCreateResponse = { jobId: 'job-42', status: 'queued' };
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(JSON.stringify(expected), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			})
		);
		vi.stubGlobal('fetch', fetchMock);

		const req = {
			audioId: 'abcdef0123456789',
			lines: [{ id: 'l1', text: 'テスト歌詞' }],
			language: 'ja',
			model: 'large-v3-turbo',
			engine: 'stable-ts' as const,
			useDemucs: true,
			useVad: true,
			endTimestampMode: 'gap' as const,
			gapThresholdMs: 1500
		};

		const created = await startAlignJob('http://127.0.0.1:8765', req);
		expect(created).toEqual(expected);

		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('http://127.0.0.1:8765/api/align');
		expect(init.method).toBe('POST');
		expect(JSON.parse(String(init.body))).toEqual(req);
	});

	it('posts cancellation to /api/jobs/{jobId}/cancel', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ jobId: 'job/42', status: 'cancelled' }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			})
		);
		vi.stubGlobal('fetch', fetchMock);

		await cancelAlignJob('http://127.0.0.1:8765/', 'job/42');
		expect(fetchMock).toHaveBeenCalledWith(
			'http://127.0.0.1:8765/api/jobs/job%2F42/cancel',
			expect.objectContaining({ method: 'POST' })
		);
	});

	it('throws BackendClientError when cancel returns 404', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ detail: 'Job not found' }), {
				status: 404,
				headers: { 'Content-Type': 'application/json' }
			})
		);
		vi.stubGlobal('fetch', fetchMock);

		await expect(cancelAlignJob('http://127.0.0.1:8765', 'missing')).rejects.toBeInstanceOf(
			BackendClientError
		);
	});
});

describe('subscribeJobEvents', () => {
	class MockEventSource {
		static instances: MockEventSource[] = [];
		url: string;
		closed = false;
		onmessage: ((ev: MessageEvent) => void) | null = null;
		onerror: ((ev: Event) => void) | null = null;

		constructor(url: string) {
			this.url = url;
			MockEventSource.instances.push(this);
		}

		emit(payload: JobEvent) {
			this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }));
		}

		close() {
			this.closed = true;
		}
	}

	it('receives progress events and auto-closes stream on completed / cancelled / error', () => {
		MockEventSource.instances = [];
		vi.stubGlobal('EventSource', MockEventSource);

		const received: JobEvent[] = [];
		const onError = vi.fn();
		const unsubscribe = subscribeJobEvents(
			'http://127.0.0.1:8765/',
			'job-99',
			(ev) => received.push(ev),
			onError
		);

		expect(MockEventSource.instances).toHaveLength(1);
		const es = MockEventSource.instances[0];
		expect(es.url).toBe('http://127.0.0.1:8765/api/jobs/job-99/events');

		es.emit({
			jobId: 'job-99',
			type: 'progress',
			stage: 'demucs_running',
			progress: 0.4,
			message: 'Separating vocals...',
			result: null,
			error: null
		});
		expect(es.closed).toBe(false);
		expect(received).toHaveLength(1);

		es.emit({
			jobId: 'job-99',
			type: 'completed',
			stage: 'done',
			progress: 1,
			message: 'Done',
			result: {
				lines: [],
				vadSegments: [],
				hasVocals: true,
				vocalsUrl: '/api/audio/abc/vocals',
				engine: 'stable-ts',
				model: 'large-v3-turbo',
				durationMs: 12000
			},
			error: null
		});
		expect(es.closed).toBe(true);
		expect(received).toHaveLength(2);
		expect(onError).not.toHaveBeenCalled();

		// Idempotent unsubscribe
		unsubscribe();
		expect(es.closed).toBe(true);
	});

	it('closes immediately when unsubscribe is called manually', () => {
		MockEventSource.instances = [];
		vi.stubGlobal('EventSource', MockEventSource);

		const received: JobEvent[] = [];
		const unsubscribe = subscribeJobEvents('http://127.0.0.1:8765', 'job-100', (ev) =>
			received.push(ev)
		);
		const es = MockEventSource.instances[0];
		unsubscribe();
		expect(es.closed).toBe(true);

		es.emit({
			jobId: 'job-100',
			type: 'progress',
			stage: 'align_running',
			progress: 0.5,
			message: 'Late event',
			result: null,
			error: null
		});
		expect(received).toHaveLength(0);
	});

	it('auto-closes stream on cancelled and error terminal events', () => {
		MockEventSource.instances = [];
		vi.stubGlobal('EventSource', MockEventSource);

		const events1: JobEvent[] = [];
		subscribeJobEvents('http://127.0.0.1:8765', 'job-cancel', (ev) => events1.push(ev));
		MockEventSource.instances[0].emit({
			jobId: 'job-cancel',
			type: 'cancelled',
			stage: 'cancelled',
			progress: 0.3,
			message: 'Cancelled',
			result: null,
			error: null
		});
		expect(MockEventSource.instances[0].closed).toBe(true);
		expect(events1).toHaveLength(1);

		const events2: JobEvent[] = [];
		subscribeJobEvents('http://127.0.0.1:8765', 'job-err', (ev) => events2.push(ev));
		MockEventSource.instances[1].emit({
			jobId: 'job-err',
			type: 'error',
			stage: 'error',
			progress: 0.5,
			message: 'Failed',
			result: null,
			error: 'CUDA OOM'
		});
		expect(MockEventSource.instances[1].closed).toBe(true);
		expect(events2).toHaveLength(1);
	});
});

describe('fetchAudioBlob', () => {
	it('resolves relative vocals URL against baseUrl and returns a Blob', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);

		const blob = await fetchAudioBlob('http://127.0.0.1:8765/', '/api/audio/abc/vocals');
		expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:8765/api/audio/abc/vocals', {
			method: 'GET'
		});
		expect(blob.size).toBe(4);
	});
});
