/**
 * Multi-resolution waveform peak generator and viewport slicer.
 *
 * Produces interleaved `[min0, max0, min1, max1, ...]` Float32Arrays across
 * progressively coarser sample buckets so timeline rendering stays O(viewport px)
 * at any zoom level.
 */

export const DEFAULT_SAMPLES_PER_PEAK = [64, 256, 1024, 4096] as const;

export interface WaveformPeakLevel {
	samplesPerPeak: number;
	/** Duration covered by a single min/max peak bucket in milliseconds. */
	msPerPeak: number;
	/** Number of peak buckets (`peaks.length / 2`). */
	peakCount: number;
	/** Interleaved `[min0, max0, min1, max1, ...]`. */
	peaks: Float32Array;
}

export interface WaveformPeaksData {
	sampleRate: number;
	sampleCount: number;
	durationMs: number;
	/** Levels sorted ascending by `samplesPerPeak` (finest first). */
	levels: WaveformPeakLevel[];
}

export interface WaveformPeakSlice {
	level: WaveformPeakLevel;
	/** First bucket index included in the slice (in peak units). */
	startIndex: number;
	/** Exclusive ending bucket index (in peak units). */
	endIndex: number;
	/** Start time of `startIndex` in milliseconds. */
	startMs: number;
	/** End time of `endIndex` in milliseconds. */
	endMs: number;
	/** Interleaved subarray view `[min, max, ...]` with length `(endIndex - startIndex) * 2`. */
	peaks: Float32Array;
}

/**
 * Downmix one or more PCM channel buffers into a single mono Float32Array.
 * When a single channel is passed, it is returned directly without copying.
 */
export function mixChannelsToMono(channels: readonly Float32Array[]): Float32Array {
	if (channels.length === 0) {
		return new Float32Array(0);
	}
	if (channels.length === 1) {
		return channels[0];
	}

	let maxLength = 0;
	for (let c = 0; c < channels.length; c++) {
		if (channels[c].length > maxLength) {
			maxLength = channels[c].length;
		}
	}

	const mono = new Float32Array(maxLength);
	const invCount = 1 / channels.length;
	for (let c = 0; c < channels.length; c++) {
		const ch = channels[c];
		const len = ch.length;
		for (let i = 0; i < len; i++) {
			mono[i] += ch[i] * invCount;
		}
	}
	return mono;
}

function buildLevelFromSamples(
	mono: Float32Array,
	sampleRate: number,
	samplesPerPeak: number
): WaveformPeakLevel {
	const sampleCount = mono.length;
	const peakCount = sampleCount === 0 ? 0 : Math.ceil(sampleCount / samplesPerPeak);
	const peaks = new Float32Array(peakCount * 2);

	for (let p = 0; p < peakCount; p++) {
		const start = p * samplesPerPeak;
		const end = Math.min(start + samplesPerPeak, sampleCount);
		let min = Infinity;
		let max = -Infinity;
		for (let i = start; i < end; i++) {
			const v = mono[i];
			if (v < min) min = v;
			if (v > max) max = v;
		}
		peaks[p * 2] = min === Infinity ? 0 : min;
		peaks[p * 2 + 1] = max === -Infinity ? 0 : max;
	}

	return {
		samplesPerPeak,
		msPerPeak: (samplesPerPeak / sampleRate) * 1000,
		peakCount,
		peaks
	};
}

function downsampleLevel(
	prev: WaveformPeakLevel,
	sampleRate: number,
	samplesPerPeak: number
): WaveformPeakLevel {
	const ratio = samplesPerPeak / prev.samplesPerPeak;
	const peakCount = prev.peakCount === 0 ? 0 : Math.ceil(prev.peakCount / ratio);
	const peaks = new Float32Array(peakCount * 2);
	const src = prev.peaks;

	for (let p = 0; p < peakCount; p++) {
		const start = p * ratio;
		const end = Math.min(start + ratio, prev.peakCount);
		let min = Infinity;
		let max = -Infinity;
		for (let i = start; i < end; i++) {
			const lo = src[i * 2];
			const hi = src[i * 2 + 1];
			if (lo < min) min = lo;
			if (hi > max) max = hi;
		}
		peaks[p * 2] = min === Infinity ? 0 : min;
		peaks[p * 2 + 1] = max === -Infinity ? 0 : max;
	}

	return {
		samplesPerPeak,
		msPerPeak: (samplesPerPeak / sampleRate) * 1000,
		peakCount,
		peaks
	};
}

function normalizeResolutionLevels(levels: readonly number[]): number[] {
	const cleaned = Array.from(
		new Set(levels.map((n) => Math.floor(n)).filter((n) => Number.isFinite(n) && n >= 1))
	).sort((a, b) => a - b);

	return cleaned.length > 0 ? cleaned : [...DEFAULT_SAMPLES_PER_PEAK];
}

/**
 * Pure peak generator decoupled from browser `AudioBuffer` for easy testing and Worker use.
 */
export function generatePeaksFromChannels(
	channels: readonly Float32Array[],
	sampleRate: number,
	samplesPerPeakLevels: readonly number[] = DEFAULT_SAMPLES_PER_PEAK
): WaveformPeaksData {
	if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
		throw new RangeError(`sampleRate must be a positive finite number, got ${sampleRate}`);
	}

	const mono = mixChannelsToMono(channels);
	const sampleCount = mono.length;
	const durationMs = (sampleCount / sampleRate) * 1000;
	const resolutions = normalizeResolutionLevels(samplesPerPeakLevels);

	const levels: WaveformPeakLevel[] = [];
	for (const spp of resolutions) {
		const prev = levels[levels.length - 1];
		if (prev && spp % prev.samplesPerPeak === 0) {
			levels.push(downsampleLevel(prev, sampleRate, spp));
		} else {
			levels.push(buildLevelFromSamples(mono, sampleRate, spp));
		}
	}

	return {
		sampleRate,
		sampleCount,
		durationMs,
		levels
	};
}

/**
 * Convenience wrapper for mono PCM buffers.
 */
export function generatePeaksFromMono(
	samples: Float32Array,
	sampleRate: number,
	samplesPerPeakLevels: readonly number[] = DEFAULT_SAMPLES_PER_PEAK
): WaveformPeaksData {
	return generatePeaksFromChannels([samples], sampleRate, samplesPerPeakLevels);
}

/**
 * Generate multi-resolution peaks from a Web Audio `AudioBuffer`.
 */
export function generatePeaksFromAudioBuffer(
	buffer: AudioBuffer,
	samplesPerPeakLevels: readonly number[] = DEFAULT_SAMPLES_PER_PEAK
): WaveformPeaksData {
	const channels: Float32Array[] = [];
	for (let c = 0; c < buffer.numberOfChannels; c++) {
		channels.push(buffer.getChannelData(c));
	}
	return generatePeaksFromChannels(channels, buffer.sampleRate, samplesPerPeakLevels);
}

/**
 * Slice a specific peak level for `[startMs, endMs]` without copying underlying float data.
 */
export function sliceLevelForRange(
	level: WaveformPeakLevel,
	startMs: number,
	endMs: number
): WaveformPeakSlice {
	if (level.peakCount === 0 || level.msPerPeak <= 0 || endMs <= startMs) {
		return {
			level,
			startIndex: 0,
			endIndex: 0,
			startMs: 0,
			endMs: 0,
			peaks: level.peaks.subarray(0, 0)
		};
	}

	const clampedStartMs = Math.max(0, startMs);
	const clampedEndMs = Math.max(clampedStartMs, endMs);

	const startIndex = Math.max(
		0,
		Math.min(level.peakCount, Math.floor(clampedStartMs / level.msPerPeak))
	);
	const endIndex = Math.max(
		startIndex,
		Math.min(level.peakCount, Math.ceil(clampedEndMs / level.msPerPeak))
	);

	return {
		level,
		startIndex,
		endIndex,
		startMs: startIndex * level.msPerPeak,
		endMs: endIndex * level.msPerPeak,
		peaks: level.peaks.subarray(startIndex * 2, endIndex * 2)
	};
}

/**
 * Select the optimal peak resolution level for the given zoom (`msPerPx`), and
 * optionally slice it to `[startMs, endMs]`.
 *
 * Chooses the coarsest level whose `msPerPeak <= msPerPx` so every pixel still
 * has at least one peak bucket while minimizing iteration work. When zoomed in
 * beyond the finest level, returns the finest level.
 */
export function selectPeakLevel(peaks: WaveformPeaksData, msPerPx: number): WaveformPeakLevel;
export function selectPeakLevel(
	peaks: WaveformPeaksData,
	msPerPx: number,
	startMs: number,
	endMs: number
): WaveformPeakSlice;
export function selectPeakLevel(
	peaks: WaveformPeaksData,
	msPerPx: number,
	startMs?: number,
	endMs?: number
): WaveformPeakLevel | WaveformPeakSlice {
	if (peaks.levels.length === 0) {
		throw new Error('WaveformPeaksData contains no peak levels');
	}

	const safeMsPerPx = Number.isFinite(msPerPx) && msPerPx > 0 ? msPerPx : 0;
	let chosen = peaks.levels[0];
	for (let i = 1; i < peaks.levels.length; i++) {
		const candidate = peaks.levels[i];
		if (candidate.msPerPeak <= safeMsPerPx) {
			chosen = candidate;
		} else {
			break;
		}
	}

	if (startMs !== undefined && endMs !== undefined) {
		return sliceLevelForRange(chosen, startMs, endMs);
	}
	return chosen;
}

/**
 * Explicit helper that selects the best level for `msPerPx` and returns the
 * sliced peak subarray for `[startMs, endMs]`.
 */
export function getPeakSlice(
	peaks: WaveformPeaksData,
	msPerPx: number,
	startMs: number,
	endMs: number
): WaveformPeakSlice {
	const level = selectPeakLevel(peaks, msPerPx);
	return sliceLevelForRange(level, startMs, endMs);
}
