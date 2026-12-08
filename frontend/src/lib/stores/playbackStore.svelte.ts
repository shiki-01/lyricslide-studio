/**
 * Svelte 5 runes wrapper around `AudioEngine`.
 *
 * Exposes reactive playback state, waveform peaks for both original and separated
 * vocals tracks, and gapless/variable-speed loop controls.
 */

import {
	AudioEngine,
	type AudioEngineSnapshot,
	type AudioLoadResult,
	type AudioSourceKind,
	type LoopRange
} from '$lib/audio/audioEngine';
import type { WaveformPeaksData } from '$lib/audio/waveformPeaks';

export class PlaybackStore {
	isPlaying = $state(false);
	currentMs = $state(0);
	durationMs = $state(0);
	playbackRate = $state(1.0);
	volume = $state(1.0);
	audioSource = $state<AudioSourceKind>('original');
	hasOriginalAudio = $state(false);
	hasVocalsAudio = $state(false);
	originalPeaks = $state<WaveformPeaksData | null>(null);
	vocalsPeaks = $state<WaveformPeaksData | null>(null);
	loopEnabled = $state(false);
	loopRange = $state<LoopRange | null>(null);
	isLoadingOriginal = $state(false);
	isLoadingVocals = $state(false);
	error = $state<string | null>(null);

	hasAudio = $derived(this.hasOriginalAudio || this.hasVocalsAudio);
	activePeaks = $derived<WaveformPeaksData | null>(
		this.audioSource === 'vocals' && this.vocalsPeaks ? this.vocalsPeaks : this.originalPeaks
	);

	private readonly engine: AudioEngine;
	private unsubTime: () => void;
	private unsubState: () => void;

	constructor(engine?: AudioEngine) {
		this.engine = engine ?? new AudioEngine();
		this.unsubTime = this.engine.onTimeUpdate((ms) => {
			this.currentMs = ms;
		});
		this.unsubState = this.engine.onStateChange((snapshot) => {
			this.applySnapshot(snapshot);
		});
		this.applySnapshot(this.engine.getState());
	}

	async loadOriginalAudio(blob: Blob): Promise<AudioLoadResult> {
		this.isLoadingOriginal = true;
		this.error = null;
		try {
			return await this.engine.loadOriginalAudio(blob);
		} catch (err) {
			this.error = err instanceof Error ? err.message : String(err);
			throw err;
		} finally {
			this.isLoadingOriginal = false;
		}
	}

	async loadVocalsAudio(blob: Blob): Promise<AudioLoadResult> {
		this.isLoadingVocals = true;
		this.error = null;
		try {
			return await this.engine.loadVocalsAudio(blob);
		} catch (err) {
			this.error = err instanceof Error ? err.message : String(err);
			throw err;
		} finally {
			this.isLoadingVocals = false;
		}
	}

	clearAudio(kind?: AudioSourceKind): void {
		this.engine.clearAudio(kind);
	}

	setAudioSource(source: AudioSourceKind): boolean {
		return this.engine.setAudioSource(source);
	}

	play(): Promise<void> {
		return this.engine.play();
	}

	pause(): void {
		this.engine.pause();
	}

	togglePlay(): Promise<void> {
		return this.engine.togglePlay();
	}

	seek(ms: number): void {
		this.engine.seek(ms);
	}

	seekRelative(deltaMs: number): void {
		this.engine.seek(this.currentMs + deltaMs);
	}

	setPlaybackRate(rate: number): void {
		this.engine.setPlaybackRate(rate);
	}

	setVolume(volume: number): void {
		this.engine.setVolume(volume);
	}

	setLoopRange(range: LoopRange | null, enable = range !== null): void {
		this.loopRange = range ? { startMs: range.startMs, endMs: range.endMs } : null;
		this.loopEnabled = enable && this.loopRange !== null;
		this.syncEngineLoop();
	}

	setLoopEnabled(enabled: boolean): void {
		this.loopEnabled = enabled && this.loopRange !== null;
		this.syncEngineLoop();
	}

	toggleLoop(): void {
		if (!this.loopRange) {
			this.loopEnabled = false;
			this.syncEngineLoop();
			return;
		}
		this.loopEnabled = !this.loopEnabled;
		this.syncEngineLoop();
	}

	/**
	 * Convenience helper to loop a lyrics line with pre/post context padding
	 * (e.g., `start - 300ms` to `end + 300ms`).
	 */
	setLineLoop(startMs: number, endMs: number, paddingMs = 300, enable = true): void {
		const paddedStart = Math.max(0, startMs - paddingMs);
		const paddedEnd =
			this.durationMs > 0 ? Math.min(this.durationMs, endMs + paddingMs) : endMs + paddingMs;
		this.setLoopRange({ startMs: paddedStart, endMs: paddedEnd }, enable);
	}

	dispose(): void {
		this.unsubTime();
		this.unsubState();
		this.engine.dispose();
	}

	private syncEngineLoop(): void {
		this.engine.setLoopRange(this.loopEnabled ? this.loopRange : null);
	}

	private applySnapshot(snapshot: AudioEngineSnapshot): void {
		this.isPlaying = snapshot.isPlaying;
		this.currentMs = snapshot.currentMs;
		this.durationMs = snapshot.durationMs;
		this.playbackRate = snapshot.playbackRate;
		this.volume = snapshot.volume;
		this.audioSource = snapshot.audioSource;
		this.hasOriginalAudio = snapshot.hasOriginalAudio;
		this.hasVocalsAudio = snapshot.hasVocalsAudio;
		this.originalPeaks = snapshot.originalPeaks;
		this.vocalsPeaks = snapshot.vocalsPeaks;
	}
}

export const playbackStore = new PlaybackStore();
