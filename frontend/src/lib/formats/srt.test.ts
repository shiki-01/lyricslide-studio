import { describe, expect, it } from 'vitest';
import { parseSrt, serializeSrt } from './srt';

const SAMPLE = [
	'1',
	'00:00:01,000 --> 00:00:02,500',
	'Hello there',
	'',
	'2',
	'00:00:02,500 --> 00:00:04,000',
	'Line one',
	'Line two',
	''
].join('\n');

describe('parseSrt', () => {
	it('parses cues with their index stripped', () => {
		const lines = parseSrt(SAMPLE);
		expect(lines).toHaveLength(2);
		expect(lines[0]).toMatchObject({ timestamp: 1000, endTimestamp: 2500, text: 'Hello there' });
	});

	it('preserves multi-line cue text with \\n', () => {
		const lines = parseSrt(SAMPLE);
		expect(lines[1].text).toBe('Line one\nLine two');
	});

	it('skips blocks with no parseable timing', () => {
		const lines = parseSrt('1\nnot a timing line\ntext\n');
		expect(lines).toHaveLength(0);
	});
});

describe('serializeSrt', () => {
	it('writes sequential numeric indices and the SRT timecode format', () => {
		const out = serializeSrt([
			{ id: '1', timestamp: 1000, endTimestamp: 2500, text: 'Hello there' },
			{ id: '2', timestamp: 2500, endTimestamp: 4000, text: 'Line one\nLine two' }
		]);
		expect(out).toBe(SAMPLE.trimEnd() + '\n');
	});

	it('defaults a 1000ms duration when endTimestamp is missing', () => {
		const out = serializeSrt([{ id: '1', timestamp: 1000, text: 'no end' }]);
		expect(out).toContain('00:00:01,000 --> 00:00:02,000');
	});
});

describe('SRT round-trip', () => {
	it('parse -> serialize -> parse reproduces timing and text', () => {
		const parsed = parseSrt(SAMPLE);
		const serialized = serializeSrt(parsed);
		const reparsed = parseSrt(serialized);
		expect(reparsed.map((l) => ({ timestamp: l.timestamp, endTimestamp: l.endTimestamp, text: l.text }))).toEqual(
			parsed.map((l) => ({ timestamp: l.timestamp, endTimestamp: l.endTimestamp, text: l.text }))
		);
	});
});
