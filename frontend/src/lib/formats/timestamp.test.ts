import { describe, expect, it } from 'vitest';
import {
	formatMsToAssTimestamp,
	formatMsToSrtTimestamp,
	formatMsToTimestamp,
	formatMsToTtmlTimestamp,
	formatMsToVttTimestamp,
	parseAssTimestampToMs,
	parseSrtTimestampToMs,
	parseTimestampToMs,
	parseTtmlTimestampToMs,
	parseVttTimestampToMs
} from './timestamp';

describe('formatMsToTimestamp', () => {
	it('matches shiki-01/lyricslide: M:SS.mmm with uncapped minutes', () => {
		expect(formatMsToTimestamp(12_000)).toBe('0:12.000');
		expect(formatMsToTimestamp(70_500)).toBe('1:10.500');
	});

	it('never rolls over into an hours field past 60 minutes', () => {
		// 75 min 23.456s
		const ms = 75 * 60_000 + 23_000 + 456;
		expect(formatMsToTimestamp(ms)).toBe('75:23.456');
	});

	it('clamps negative input to 0', () => {
		expect(formatMsToTimestamp(-500)).toBe('0:00.000');
	});
});

describe('parseTimestampToMs', () => {
	it('parses MM:SS and MM:SS.mmm', () => {
		expect(parseTimestampToMs('1:10')).toBe(70_000);
		expect(parseTimestampToMs('1:10.500')).toBe(70_500);
	});

	it('parses H:MM:SS.mmm', () => {
		expect(parseTimestampToMs('1:01:10.500')).toBe(3_600_000 + 70_500);
	});

	it('accepts comma decimals', () => {
		expect(parseTimestampToMs('1:10,500')).toBe(70_500);
	});

	it('accepts seconds overflow', () => {
		expect(parseTimestampToMs('0:70')).toBe(70_000);
	});

	it('returns null for garbage input', () => {
		expect(parseTimestampToMs('not-a-timestamp')).toBeNull();
		expect(parseTimestampToMs('')).toBeNull();
	});
});

describe('SRT timestamp', () => {
	it('round-trips HH:MM:SS,mmm', () => {
		const ms = 3_723_456;
		const formatted = formatMsToSrtTimestamp(ms);
		expect(formatted).toBe('01:02:03,456');
		expect(parseSrtTimestampToMs(formatted)).toBe(ms);
	});

	it('also accepts a dot decimal separator on parse', () => {
		expect(parseSrtTimestampToMs('01:02:03.456')).toBe(3_723_456);
	});
});

describe('VTT timestamp', () => {
	it('round-trips HH:MM:SS.mmm', () => {
		const ms = 3_723_456;
		const formatted = formatMsToVttTimestamp(ms);
		expect(formatted).toBe('01:02:03.456');
		expect(parseVttTimestampToMs(formatted)).toBe(ms);
	});

	it('accepts MM:SS.mmm with no hours on parse', () => {
		expect(parseVttTimestampToMs('02:03.456')).toBe(123_456);
	});
});

describe('ASS timestamp', () => {
	it('round-trips H:MM:SS.cc (centiseconds)', () => {
		const ms = 3_723_450;
		const formatted = formatMsToAssTimestamp(ms);
		expect(formatted).toBe('1:02:03.45');
		expect(parseAssTimestampToMs(formatted)).toBe(ms);
	});

	it('truncates to the nearest 10ms', () => {
		expect(formatMsToAssTimestamp(1_234)).toBe('0:00:01.23');
	});
});

describe('TTML timestamp', () => {
	it('parses clock-time, seconds, and millisecond forms', () => {
		expect(parseTtmlTimestampToMs('00:01:02.345')).toBe(62_345);
		expect(parseTtmlTimestampToMs('12.345s')).toBe(12_345);
		expect(parseTtmlTimestampToMs('12345ms')).toBe(12_345);
	});

	it('formats using the clock-time form', () => {
		expect(formatMsToTtmlTimestamp(62_345)).toBe('00:01:02.345');
	});
});
