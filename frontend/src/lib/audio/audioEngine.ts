/**
 * Hybrid Audio Playback Engine for LyricSlide Studio.
 *
 * Combines two playback backends seamlessly:
 * 1. `HTMLAudioElement` with `preservesPitch = true` for normal playback and
 *    pitch-preserved variable speed (`0.5x` - `1.5x`), plus variable-speed loop fallback.
 * 2. Web Audio `AudioBufferSourceNode` (`loop = true`, `loopStart`, `loopEnd`)
 *    for sample-accurate, gapless line looping at `1.0x` when decoded audio is available.
 *
 * Supports dual-source instant switching between original audio and Demucs-separated
 * vocals while preserving playback position and play/pause state.
 */

import { generatePeaksFromAudioBuffer, type WaveformPeaksData } from './waveformPeaks';

export type AudioSourceKind = 'original' | 'vocals';

export interface LoopRange {
	startMs: number;
	endMs: number;
}

export interface AudioLoadResult {
	durationMs: number;
	peaks: WaveformPeaksData | null;
}

export interface AudioEngineSnapshot {
	isPlaying: boolean;
	currentMs: number;
	durationMs: number;
	playbackRate: number;
	volume: number;
	audioSource: AudioSourceKind;
	hasOriginalAudio: boolean;
	hasVocalsAudio: boolean;
	originalPeaks: WaveformPeaksData | null;
	vocalsPeaks: WaveformPeaksData | null;
	loopRange: LoopRange | null;
	activeBackend: 'idle' | 'element' | 'buffer';
}

interface PitchPreservingAudioElement extends HTMLAudioElement {
	preservesPitch: boolean;
	mozPreservesPitch?: boolean;
	webkitPreservesPitch?: boolean;
}

interface AudioSlot {
	blob: Blob | null;
	objectUrl: string | null;
	element: HTMLAudioElement | null;
	endedHandler: (() => void) | null;
	buffer: AudioBuffer | null;
	peaks: WaveformPeaksData | null;
	durationMs: number;
}

const MIN_PLAYBACK_RATE = 0.5;
const MAX_PLAYBACK_RATE = 1.5;
const UNIT_RATE_EPSILON = 1e-4;
const MIN_LOOP_DURATION_MS = 20;

function createEmptySlot(): AudioSlot {
	return {
		blob: null,
		objectUrl: null,
		element: null,
		endedHandler: null,
		buffer: null,
		peaks: null,
		durationMs: 0
	};
}

function applyPreservesPitch(el: HTMLAudioElement): void {
	const audio = el as PitchPreservingAudioElement;
	audio.preservesPitch = true;
	audio.mozPreservesPitch = true;
	audio.webkitPreservesPitch = true;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function isUnitRate(rate: number): boolean {
	return Math.abs(rate - 1.0) < UNIT_RATE_EPSILON;
}

function createAudioContext(): AudioContext | null {
	if (typeof window === 'undefined') return null;
	const Ctor =
		window.AudioContext ??
		(window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
	if (!Ctor) return null;
	return new Ctor();
}

function waitForAudioMetadata(el: HTMLAudioElement, timeoutMs = 4000): Promise<number> {
	if (Number.isFinite(el.duration) && el.duration > 0) {
		return Promise.resolve(el.duration * 1000);
	}

	return new Promise((resolve) => {
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			el.removeEventListener('loadedmetadata', onReady);
			el.removeEventListener('durationchange', onReady);
			el.removeEventListener('error', onError);
			const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration * 1000 : 0;
			resolve(dur);
		};
		const onReady = () => {
			if (Number.isFinite(el.duration) && el.duration > 0) {
				finish();
			}
		};
		const onError = () => finish();
		const timer = setTimeout(finish, timeoutMs);

		el.addEventListener('loadedmetadata', onReady);
		el.addEventListener('durationchange', onReady);
		el.addEventListener('error', onError);
		el.load();
	});
}

export class AudioEngine {
	private slots: Record<AudioSourceKind, AudioSlot> = {
		original: createEmptySlot(),
		vocals: createEmptySlot()
	};

	private audioContext: AudioContext | null = null;
	private gainNode: GainNode | null = null;
	private bufferSourceNode: AudioBufferSourceNode | null = null;

	private activeSource: AudioSourceKind = 'original';
	private activeBackend: 'idle' | 'element' | 'buffer' = 'idle';
	private isPlaying = false;
	private currentMs = 0;
	private playbackRate = 1.0;
	private volume = 1.0;
	private loopRange: LoopRange | null = null;

	// Timing anchors for Web Audio AudioBufferSourceNode gapless loop playback.
	private bufferStartContextTime = 0;
	private bufferStartOffsetSec = 0;
	private bufferLoopStartSec = 0;
	private bufferLoopEndSec = 0;

	private rafId: number | null = null;
	private disposed = false;

	private timeListeners = new Set<(currentMs: number) => void>();
	private stateListeners = new Set<(snapshot: AudioEngineSnapshot) => void>();

	async loadOriginalAudio(blob: Blob): Promise<AudioLoadResult> {
		return this.loadSlot('original', blob);
	}

	async loadVocalsAudio(blob: Blob): Promise<AudioLoadResult> {
		return this.loadSlot('vocals', blob);
	}

	clearAudio(kind?: AudioSourceKind): void {
		const targets: AudioSourceKind[] = kind ? [kind] : ['original', 'vocals'];
		for (const target of targets) {
			if (this.activeSource === target) {
				this.stopPlaybackInternal(false);
			}
			this.releaseSlot(target);
		}

		if (!this.hasSlot(this.activeSource)) {
			if (this.hasSlot('original')) {
				this.activeSource = 'original';
			} else if (this.hasSlot('vocals')) {
				this.activeSource = 'vocals';
			} else {
				this.currentMs = 0;
			}
		}

		this.emitState();
	}

	setAudioSource(source: AudioSourceKind): boolean {
		if (source === this.activeSource) return true;
		if (!this.hasSlot(source)) return false;

		const wasPlaying = this.isPlaying;
		const posMs = this.sampleCurrentTimeMs();

		this.stopPlaybackInternal(false);
		this.activeSource = source;
		this.currentMs = this.clampTimeMs(posMs);

		const nextEl = this.getActiveSlot().element;
		if (nextEl) {
			nextEl.currentTime = this.currentMs / 1000;
			nextEl.playbackRate = this.playbackRate;
			nextEl.volume = this.volume;
			applyPreservesPitch(nextEl);
		}

		this.emitTime(this.currentMs);
		if (wasPlaying) {
			void this.startPlaybackInternal();
		} else {
			this.emitState();
		}
		return true;
	}

	getAudioSource(): AudioSourceKind {
		return this.activeSource;
	}

	async play(): Promise<void> {
		if (this.disposed) return;
		if (!this.hasSlot(this.activeSource)) return;
		if (this.isPlaying) return;

		await this.startPlaybackInternal();
	}

	pause(): void {
		if (!this.isPlaying) return;
		this.currentMs = this.sampleCurrentTimeMs();
		this.stopPlaybackInternal(true);
		this.emitTime(this.currentMs);
		this.emitState();
	}

	async togglePlay(): Promise<void> {
		if (this.isPlaying) {
			this.pause();
		} else {
			await this.play();
		}
	}

	seek(ms: number): void {
		const targetMs = this.clampTimeMs(Number.isFinite(ms) ? ms : 0);
		this.currentMs = targetMs;

		const slot = this.getActiveSlot();
		if (slot.element) {
			try {
				slot.element.currentTime = targetMs / 1000;
			} catch {
				// Ignore seek errors before media is ready.
			}
		}

		if (this.isPlaying && this.activeBackend === 'buffer') {
			// AudioBufferSourceNode is single-use: restart from the new offset.
			this.stopBufferSourceNode();
			void this.startBufferLoop(targetMs);
		}

		this.emitTime(this.currentMs);
		this.emitState();
	}

	setPlaybackRate(rate: number): void {
		const nextRate = clamp(
			Number.isFinite(rate) ? rate : 1.0,
			MIN_PLAYBACK_RATE,
			MAX_PLAYBACK_RATE
		);
		if (Math.abs(nextRate - this.playbackRate) < 1e-6) return;

		const wasPlaying = this.isPlaying;
		const posMs = this.sampleCurrentTimeMs();
		this.playbackRate = nextRate;

		for (const slot of [this.slots.original, this.slots.vocals]) {
			if (slot.element) {
				slot.element.playbackRate = nextRate;
				applyPreservesPitch(slot.element);
			}
		}

		if (wasPlaying) {
			const shouldUseBuffer = this.shouldUseBufferLoop();
			const isUsingBuffer = this.activeBackend === 'buffer';
			if (shouldUseBuffer !== isUsingBuffer) {
				this.currentMs = posMs;
				this.stopPlaybackInternal(false);
				void this.startPlaybackInternal();
				return;
			}
		}

		this.emitState();
	}

	setVolume(volume: number): void {
		const nextVolume = clamp(Number.isFinite(volume) ? volume : 1.0, 0, 1);
		this.volume = nextVolume;

		for (const slot of [this.slots.original, this.slots.vocals]) {
			if (slot.element) {
				slot.element.volume = nextVolume;
			}
		}
		if (this.gainNode) {
			this.gainNode.gain.value = nextVolume;
		}
		this.emitState();
	}

	setLoopRange(range: LoopRange | null): void {
		const normalized = this.normalizeLoopRange(range);
		const prev = this.loopRange;
		const unchanged =
			prev === normalized ||
			(prev !== null &&
				normalized !== null &&
				Math.abs(prev.startMs - normalized.startMs) < 0.5 &&
				Math.abs(prev.endMs - normalized.endMs) < 0.5);
		if (unchanged) return;

		const wasPlaying = this.isPlaying;
		const posMs = this.sampleCurrentTimeMs();
		this.loopRange = normalized;

		if (wasPlaying) {
			this.currentMs = posMs;
			const shouldUseBuffer = this.shouldUseBufferLoop();
			const isUsingBuffer = this.activeBackend === 'buffer';
			if (shouldUseBuffer || isUsingBuffer) {
				// Restart playback so either the AudioBufferSourceNode picks up new loop bounds
				// or we transition cleanly between buffer and element backends.
				this.stopPlaybackInternal(false);
				void this.startPlaybackInternal();
				return;
			}
		}

		this.emitState();
	}

	getState(): AudioEngineSnapshot {
		return {
			isPlaying: this.isPlaying,
			currentMs: this.currentMs,
			durationMs: this.getActiveDurationMs(),
			playbackRate: this.playbackRate,
			volume: this.volume,
			audioSource: this.activeSource,
			hasOriginalAudio: this.hasSlot('original'),
			hasVocalsAudio: this.hasSlot('vocals'),
			originalPeaks: this.slots.original.peaks,
			vocalsPeaks: this.slots.vocals.peaks,
			loopRange: this.loopRange ? { ...this.loopRange } : null,
			activeBackend: this.activeBackend
		};
	}

	onTimeUpdate(listener: (currentMs: number) => void): () => void {
		this.timeListeners.add(listener);
		return () => {
			this.timeListeners.delete(listener);
		};
	}

	onStateChange(listener: (snapshot: AudioEngineSnapshot) => void): () => void {
		this.stateListeners.add(listener);
		return () => {
			this.stateListeners.delete(listener);
		};
	}

	dispose(): void {
		this.disposed = true;
		this.stopPlaybackInternal(false);
		this.releaseSlot('original');
		this.releaseSlot('vocals');

		if (this.gainNode) {
			try {
				this.gainNode.disconnect();
			} catch {
				// Ignore disconnect errors during teardown.
			}
			this.gainNode = null;
		}
		if (this.audioContext) {
			void this.audioContext.close().catch(() => {
				// Ignore close errors.
			});
			this.audioContext = null;
		}

		this.timeListeners.clear();
		this.stateListeners.clear();
	}

	private async loadSlot(kind: AudioSourceKind, blob: Blob): Promise<AudioLoadResult> {
		if (this.disposed) {
			return { durationMs: 0, peaks: null };
		}

		const wasActiveAndPlaying = this.activeSource === kind && this.isPlaying;
		if (wasActiveAndPlaying) {
			this.stopPlaybackInternal(false);
		}
		this.releaseSlot(kind);

		const slot = this.slots[kind];
		slot.blob = blob;

		let objectUrl: string | null = null;
		let element: HTMLAudioElement | null = null;

		if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
			objectUrl = URL.createObjectURL(blob);
			slot.objectUrl = objectUrl;
		}

		let metadataPromise: Promise<number> = Promise.resolve(0);
		if (typeof Audio !== 'undefined' && objectUrl) {
			element = new Audio();
			element.preload = 'auto';
			element.src = objectUrl;
			element.volume = this.volume;
			element.playbackRate = this.playbackRate;
			applyPreservesPitch(element);

			const endedHandler = () => this.handleElementEnded(kind);
			element.addEventListener('ended', endedHandler);
			slot.element = element;
			slot.endedHandler = endedHandler;

			metadataPromise = waitForAudioMetadata(element);
		}

		// Decode AudioBuffer concurrently for waveform peaks & gapless buffer-loop playback.
		const ctx = this.ensureAudioContext();
		const decodePromise: Promise<{ buffer: AudioBuffer | null; peaks: WaveformPeaksData | null }> =
			ctx
				? blob
						.arrayBuffer()
						.then((raw) => ctx.decodeAudioData(raw.slice(0)))
						.then((decoded) => ({
							buffer: decoded,
							peaks: generatePeaksFromAudioBuffer(decoded)
						}))
						.catch(() => ({ buffer: null, peaks: null }))
				: Promise.resolve({ buffer: null, peaks: null });

		const [elementDurationMs, { buffer, peaks }] = await Promise.all([
			metadataPromise,
			decodePromise
		]);

		// Guard against dispose or concurrent reload while decoding.
		if (this.disposed || this.slots[kind].blob !== blob) {
			return { durationMs: 0, peaks: null };
		}

		slot.buffer = buffer;
		slot.peaks = peaks;
		slot.durationMs = buffer ? buffer.duration * 1000 : elementDurationMs;

		// If original is loaded and no source was active yet, select original and reset time.
		if (kind === 'original') {
			this.activeSource = 'original';
			this.currentMs = 0;
			if (slot.element) {
				slot.element.currentTime = 0;
			}
		} else if (!this.hasSlot('original')) {
			this.activeSource = 'vocals';
			this.currentMs = 0;
		} else if (slot.element) {
			slot.element.currentTime = this.clampTimeMs(this.currentMs) / 1000;
		}

		this.emitTime(this.currentMs);
		this.emitState();

		return {
			durationMs: slot.durationMs,
			peaks: slot.peaks
		};
	}

	private releaseSlot(kind: AudioSourceKind): void {
		const slot = this.slots[kind];
		if (slot.element) {
			slot.element.pause();
			if (slot.endedHandler) {
				slot.element.removeEventListener('ended', slot.endedHandler);
			}
			slot.element.removeAttribute('src');
			slot.element.load();
		}
		if (slot.objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
			URL.revokeObjectURL(slot.objectUrl);
		}
		this.slots[kind] = createEmptySlot();
	}

	private ensureAudioContext(): AudioContext | null {
		if (!this.audioContext) {
			this.audioContext = createAudioContext();
			if (this.audioContext) {
				this.gainNode = this.audioContext.createGain();
				this.gainNode.gain.value = this.volume;
				this.gainNode.connect(this.audioContext.destination);
			}
		}
		return this.audioContext;
	}

	private hasSlot(kind: AudioSourceKind): boolean {
		const slot = this.slots[kind];
		return slot.element !== null || slot.buffer !== null;
	}

	private getActiveSlot(): AudioSlot {
		return this.slots[this.activeSource];
	}

	private getActiveDurationMs(): number {
		const active = this.getActiveSlot().durationMs;
		if (active > 0) return active;
		return Math.max(this.slots.original.durationMs, this.slots.vocals.durationMs, 0);
	}

	private clampTimeMs(ms: number): number {
		const dur = this.getActiveDurationMs();
		if (dur > 0) {
			return clamp(ms, 0, dur);
		}
		return Math.max(0, ms);
	}

	private normalizeLoopRange(range: LoopRange | null): LoopRange | null {
		if (!range) return null;
		const startMs = Math.max(0, Number.isFinite(range.startMs) ? range.startMs : 0);
		const rawEndMs = Number.isFinite(range.endMs) ? range.endMs : startMs;
		const dur = this.getActiveDurationMs();
		const endMs = dur > 0 ? Math.min(rawEndMs, dur) : rawEndMs;
		if (endMs - startMs < MIN_LOOP_DURATION_MS) {
			return null;
		}
		return { startMs, endMs };
	}

	private shouldUseBufferLoop(): boolean {
		const slot = this.getActiveSlot();
		return (
			this.loopRange !== null &&
			isUnitRate(this.playbackRate) &&
			slot.buffer !== null &&
			this.ensureAudioContext() !== null
		);
	}

	private async startPlaybackInternal(): Promise<void> {
		if (this.disposed) return;

		if (this.shouldUseBufferLoop()) {
			const started = await this.startBufferLoop(this.currentMs);
			if (started) {
				this.isPlaying = true;
				this.activeBackend = 'buffer';
				this.startRafLoop();
				this.emitState();
				return;
			}
		}

		await this.startElementPlayback();
	}

	private async startBufferLoop(startPositionMs: number): Promise<boolean> {
		const slot = this.getActiveSlot();
		const ctx = this.ensureAudioContext();
		const range = this.normalizeLoopRange(this.loopRange);
		if (!slot.buffer || !ctx || !this.gainNode || !range) {
			return false;
		}

		if (ctx.state === 'suspended') {
			await ctx.resume();
		}

		this.stopBufferSourceNode();

		const bufferDurationSec = slot.buffer.duration;
		const loopStartSec = clamp(range.startMs / 1000, 0, Math.max(0, bufferDurationSec - 0.01));
		const loopEndSec = clamp(range.endMs / 1000, loopStartSec + 0.01, bufferDurationSec);

		let offsetSec = startPositionMs / 1000;
		if (offsetSec < loopStartSec || offsetSec >= loopEndSec) {
			offsetSec = loopStartSec;
		}

		const node = ctx.createBufferSource();
		node.buffer = slot.buffer;
		node.loop = true;
		node.loopStart = loopStartSec;
		node.loopEnd = loopEndSec;
		node.connect(this.gainNode);

		this.bufferStartContextTime = ctx.currentTime;
		this.bufferStartOffsetSec = offsetSec;
		this.bufferLoopStartSec = loopStartSec;
		this.bufferLoopEndSec = loopEndSec;
		this.bufferSourceNode = node;

		node.start(0, offsetSec);
		this.currentMs = offsetSec * 1000;
		return true;
	}

	private async startElementPlayback(): Promise<void> {
		const slot = this.getActiveSlot();
		const el = slot.element;
		if (!el) return;

		const range = this.normalizeLoopRange(this.loopRange);
		if (range && (this.currentMs < range.startMs || this.currentMs >= range.endMs)) {
			this.currentMs = range.startMs;
		} else {
			const dur = this.getActiveDurationMs();
			if (dur > 0 && this.currentMs >= dur - 10) {
				this.currentMs = 0;
			}
		}

		el.currentTime = this.currentMs / 1000;
		el.playbackRate = this.playbackRate;
		el.volume = this.volume;
		applyPreservesPitch(el);

		try {
			await el.play();
			this.isPlaying = true;
			this.activeBackend = 'element';
			this.startRafLoop();
			this.emitState();
		} catch {
			this.isPlaying = false;
			this.activeBackend = 'idle';
			this.emitState();
		}
	}

	private stopPlaybackInternal(syncElementTime: boolean): void {
		this.stopRafLoop();
		this.stopBufferSourceNode();

		for (const slot of [this.slots.original, this.slots.vocals]) {
			if (slot.element) {
				slot.element.pause();
			}
		}

		if (syncElementTime) {
			const activeEl = this.getActiveSlot().element;
			if (activeEl) {
				try {
					activeEl.currentTime = this.currentMs / 1000;
				} catch {
					// Ignore if media not ready.
				}
			}
		}

		this.isPlaying = false;
		this.activeBackend = 'idle';
	}

	private stopBufferSourceNode(): void {
		if (this.bufferSourceNode) {
			try {
				this.bufferSourceNode.stop();
			} catch {
				// Already stopped.
			}
			try {
				this.bufferSourceNode.disconnect();
			} catch {
				// Ignore.
			}
			this.bufferSourceNode = null;
		}
	}

	private handleElementEnded(kind: AudioSourceKind): void {
		if (kind !== this.activeSource || this.activeBackend !== 'element') return;

		const range = this.normalizeLoopRange(this.loopRange);
		const el = this.getActiveSlot().element;
		if (range && el && this.isPlaying) {
			el.currentTime = range.startMs / 1000;
			void el.play().catch(() => {
				this.stopPlaybackInternal(false);
				this.emitState();
			});
			return;
		}

		this.stopRafLoop();
		this.isPlaying = false;
		this.activeBackend = 'idle';
		this.currentMs = this.getActiveDurationMs();
		this.emitTime(this.currentMs);
		this.emitState();
	}

	private sampleCurrentTimeMs(): number {
		if (!this.isPlaying) return this.currentMs;

		if (this.activeBackend === 'buffer' && this.audioContext) {
			const elapsed = Math.max(0, this.audioContext.currentTime - this.bufferStartContextTime);
			const loopLen = this.bufferLoopEndSec - this.bufferLoopStartSec;
			if (loopLen <= 0) return this.bufferLoopStartSec * 1000;

			let posSec: number;
			if (this.bufferStartOffsetSec < this.bufferLoopStartSec) {
				const raw = this.bufferStartOffsetSec + elapsed;
				posSec =
					raw < this.bufferLoopEndSec
						? raw
						: this.bufferLoopStartSec + ((raw - this.bufferLoopStartSec) % loopLen);
			} else {
				const offsetInLoop = this.bufferStartOffsetSec - this.bufferLoopStartSec;
				posSec = this.bufferLoopStartSec + ((offsetInLoop + elapsed) % loopLen);
			}
			return posSec * 1000;
		}

		if (this.activeBackend === 'element') {
			const el = this.getActiveSlot().element;
			if (el) {
				return el.currentTime * 1000;
			}
		}

		return this.currentMs;
	}

	private startRafLoop(): void {
		this.stopRafLoop();
		if (typeof requestAnimationFrame === 'undefined') return;

		const tick = () => {
			if (!this.isPlaying || this.disposed) {
				this.rafId = null;
				return;
			}

			let nowMs = this.sampleCurrentTimeMs();

			// Variable-speed (or non-decoded) loop fallback using HTMLAudioElement.
			if (this.activeBackend === 'element' && this.loopRange) {
				const el = this.getActiveSlot().element;
				if (el && nowMs >= this.loopRange.endMs) {
					nowMs = this.loopRange.startMs;
					el.currentTime = nowMs / 1000;
				}
			}

			this.currentMs = nowMs;
			this.emitTime(nowMs);
			this.rafId = requestAnimationFrame(tick);
		};

		this.rafId = requestAnimationFrame(tick);
	}

	private stopRafLoop(): void {
		if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
			cancelAnimationFrame(this.rafId);
		}
		this.rafId = null;
	}

	private emitTime(ms: number): void {
		for (const listener of this.timeListeners) {
			listener(ms);
		}
	}

	private emitState(): void {
		const snapshot = this.getState();
		for (const listener of this.stateListeners) {
			listener(snapshot);
		}
	}
}
