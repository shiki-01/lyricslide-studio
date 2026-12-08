import { describe, expect, it } from 'vitest';
import {
	DEFAULT_SAMPLES_PER_PEAK,
	generatePeaksFromChannels,
	generatePeaksFromMono,
	getPeakSlice,
	mixChannelsToMono,
	selectPeakLevel
} from './waveformPeaks';

describe('mixChannelsToMono', () => {
	it('returns empty Float32Array for no channels', () => {
		expect(mixChannelsToMono([]).length).toBe(0);
	});

	it('returns the original buffer without copying for mono input', () => {
		const mono = new Float32Array([0.1, -0.2, 0.5]);
		expect(mixChannelsToMono([mono])).toBe(mono);
	});

	it('averages multi-channel samples into mono', () => {
		const left = new Float32Array([1.0, 0.8, -0.4]);
		const right = new Float32Array([-1.0, 0.4, -0.6]);
		const mixed = mixChannelsToMono([left, right]);

		expect(mixed.length).toBe(3);
		expect(mixed[0]).toBeCloseTo(0.0, 5);
		expect(mixed[1]).toBeCloseTo(0.6, 5);
		expect(mixed[2]).toBeCloseTo(-0.5, 5);
	});
});

describe('generatePeaksFromChannels', () => {
	it('throws on invalid sampleRate', () => {
		expect(() => generatePeaksFromChannels([], 0)).toThrow(RangeError);
		expect(() => generatePeaksFromChannels([], -44100)).toThrow(RangeError);
		expect(() => generatePeaksFromChannels([], Number.NaN)).toThrow(RangeError);
	});

	it('handles empty audio gracefully', () => {
		const data = generatePeaksFromMono(new Float32Array(0), 44100);
		expect(data.sampleCount).toBe(0);
		expect(data.durationMs).toBe(0);
		expect(data.levels.map((l) => l.samplesPerPeak)).toEqual([...DEFAULT_SAMPLES_PER_PEAK]);
		for (const level of data.levels) {
			expect(level.peakCount).toBe(0);
			expect(level.peaks.length).toBe(0);
		}
	});

	it('generates accurate interleaved min/max peaks across all multi-resolution levels', () => {
		const sampleRate = 1000; // 1 sample = 1 ms for simple verification
		const samples = new Float32Array(4096);
		// Place distinct extrema in known buckets.
		samples[10] = 0.75; // bucket 0 of 64, 256, 1024, 4096
		samples[20] = -0.5;
		samples[100] = 0.9; // bucket 1 of 64, bucket 0 of 256
		samples[120] = -0.8;
		samples[3000] = 0.95; // bucket 2 of 1024, bucket 0 of 4096
		samples[3500] = -0.92;

		const data = generatePeaksFromMono(samples, sampleRate);
		expect(data.durationMs).toBe(4096);
		expect(data.levels.length).toBe(4);

		const [l64, l256, l1024, l4096] = data.levels;
		expect(l64.peakCount).toBe(64);
		expect(l64.peaks[0]).toBeCloseTo(-0.5, 5);
		expect(l64.peaks[1]).toBeCloseTo(0.75, 5);
		expect(l64.peaks[2]).toBeCloseTo(-0.8, 5);
		expect(l64.peaks[3]).toBeCloseTo(0.9, 5);

		// Downsampled 256 bucket 0 spans samples [0, 256)
		expect(l256.peakCount).toBe(16);
		expect(l256.peaks[0]).toBeCloseTo(-0.8, 5);
		expect(l256.peaks[1]).toBeCloseTo(0.9, 5);

		// Downsampled 1024 bucket 2 spans samples [2048, 3072) -> contains sample[3000] = 0.95
		expect(l1024.peakCount).toBe(4);
		expect(l1024.peaks[4]).toBeCloseTo(0, 5);
		expect(l1024.peaks[5]).toBeCloseTo(0.95, 5);

		// Coarsest 4096 bucket 0 covers entire signal
		expect(l4096.peakCount).toBe(1);
		expect(l4096.peaks[0]).toBeCloseTo(-0.92, 5);
		expect(l4096.peaks[1]).toBeCloseTo(0.95, 5);
	});

	it('supports custom non-multiple resolution levels', () => {
		const samples = new Float32Array([0.1, -0.5, 0.4, 0.8, -0.2, 0.3, -0.9, 0.2, 0.1, 0.0]);
		const data = generatePeaksFromMono(samples, 1000, [5, 3]);
		expect(data.levels.map((l) => l.samplesPerPeak)).toEqual([3, 5]);
		expect(data.levels[0].peakCount).toBe(4);
		expect(data.levels[1].peakCount).toBe(2);
		// Second bucket of 5: samples [5..9] = [0.3, -0.9, 0.2, 0.1, 0.0]
		expect(data.levels[1].peaks[2]).toBeCloseTo(-0.9, 5);
		expect(data.levels[1].peaks[3]).toBeCloseTo(0.3, 5);
	});
});

describe('selectPeakLevel & getPeakSlice', () => {
	const sampleRate = 1000; // msPerPeak == samplesPerPeak
	const samples = new Float32Array(10000);
	for (let i = 0; i < samples.length; i++) {
		samples[i] = Math.sin(i * 0.05);
	}
	const peaks = generatePeaksFromMono(samples, sampleRate, [64, 256, 1024, 4096]);

	it('selects the coarsest level whose msPerPeak <= msPerPx', () => {
		expect(selectPeakLevel(peaks, 10).samplesPerPeak).toBe(64); // zoomed far in -> finest
		expect(selectPeakLevel(peaks, 64).samplesPerPeak).toBe(64);
		expect(selectPeakLevel(peaks, 300).samplesPerPeak).toBe(256);
		expect(selectPeakLevel(peaks, 1500).samplesPerPeak).toBe(1024);
		expect(selectPeakLevel(peaks, 5000).samplesPerPeak).toBe(4096);
	});

	it('returns a zero-copy subarray slice covering [startMs, endMs]', () => {
		const slice = selectPeakLevel(peaks, 300, 1000, 2000);
		expect(slice.level.samplesPerPeak).toBe(256);
		expect(slice.startIndex).toBe(Math.floor(1000 / 256));
		expect(slice.endIndex).toBe(Math.ceil(2000 / 256));
		expect(slice.peaks.length).toBe((slice.endIndex - slice.startIndex) * 2);
		// Subarray shares the same backing ArrayBuffer.
		expect(slice.peaks.buffer).toBe(slice.level.peaks.buffer);
		expect(slice.startMs).toBe(slice.startIndex * 256);
		expect(slice.endMs).toBe(slice.endIndex * 256);
	});

	it('clamps out-of-range viewport bounds safely', () => {
		const slice = getPeakSlice(peaks, 100, -500, 999999);
		expect(slice.startIndex).toBe(0);
		expect(slice.endIndex).toBe(slice.level.peakCount);

		const empty = getPeakSlice(peaks, 100, 500, 500);
		expect(empty.peaks.length).toBe(0);
	});
});
