import { describe, expect, it } from 'vitest';
import { parseVtt, serializeVtt } from './vtt';

describe('parseVtt', () => {
	it('parses basic cues after the WEBVTT header', () => {
		const text = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nHello\n';
		const lines = parseVtt(text);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({ timestamp: 1000, endTimestamp: 2500, text: 'Hello' });
	});

	it('maps align: cue settings to formatProps.align', () => {
		const text = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000 align:right\nHi\n';
		expect(parseVtt(text)[0].formatProps?.align).toBe('right');
	});

	it('maps line: percentage cue settings to formatProps.verticalAlign', () => {
		const top = parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000 line:10%\nHi\n')[0];
		const bottom = parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000 line:90%\nHi\n')[0];
		const middle = parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000 line:50%\nHi\n')[0];
		expect(top.formatProps?.verticalAlign).toBe('top');
		expect(bottom.formatProps?.verticalAlign).toBe('bottom');
		expect(middle.formatProps?.verticalAlign).toBe('middle');
	});

	it('maps inline word timestamps to formatProps.words', () => {
		const text = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<00:00:01.000>Hello <00:00:02.000>world\n';
		const line = parseVtt(text)[0];
		expect(line.text).toBe('Hello world');
		expect(line.formatProps?.words).toEqual([
			{ text: 'Hello ', startMs: 1000, endMs: 2000 },
			{ text: 'world', startMs: 2000, endMs: 3000 }
		]);
	});

	it('skips NOTE/STYLE/REGION blocks', () => {
		const text = 'WEBVTT\n\nNOTE this is a comment\nstill part of it\n\n00:00:01.000 --> 00:00:02.000\nReal cue\n';
		const lines = parseVtt(text);
		expect(lines).toHaveLength(1);
		expect(lines[0].text).toBe('Real cue');
	});
});

describe('serializeVtt', () => {
	it('writes the WEBVTT header and cue timing', () => {
		const out = serializeVtt([{ id: '1', timestamp: 1000, endTimestamp: 2500, text: 'Hello' }]);
		expect(out).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nHello\n');
	});

	it('writes align and line cue settings from formatProps', () => {
		const out = serializeVtt([
			{
				id: '1',
				timestamp: 0,
				endTimestamp: 1000,
				text: 'Hi',
				formatProps: { align: 'right', verticalAlign: 'top' }
			}
		]);
		expect(out).toContain('align:right line:10%');
	});

	it('writes inline word timestamps from formatProps.words', () => {
		const out = serializeVtt([
			{
				id: '1',
				timestamp: 1000,
				endTimestamp: 3000,
				text: 'Hello world',
				formatProps: {
					words: [
						{ text: 'Hello ', startMs: 1000, endMs: 2000 },
						{ text: 'world', startMs: 2000, endMs: 3000 }
					]
				}
			}
		]);
		expect(out).toContain('<00:00:01.000>Hello <00:00:02.000>world');
	});
});

describe('VTT round-trip', () => {
	it('round-trips align, verticalAlign, and inline word timestamps', () => {
		const original = [
			{
				id: '1',
				timestamp: 1000,
				endTimestamp: 3000,
				text: 'Hello world',
				formatProps: {
					align: 'center' as const,
					verticalAlign: 'bottom' as const,
					words: [
						{ text: 'Hello ', startMs: 1000, endMs: 2000 },
						{ text: 'world', startMs: 2000, endMs: 3000 }
					]
				}
			}
		];
		const serialized = serializeVtt(original);
		const reparsed = parseVtt(serialized);
		expect(reparsed[0].text).toBe('Hello world');
		expect(reparsed[0].formatProps?.align).toBe('center');
		expect(reparsed[0].formatProps?.verticalAlign).toBe('bottom');
		expect(reparsed[0].formatProps?.words).toEqual(original[0].formatProps.words);
	});
});
