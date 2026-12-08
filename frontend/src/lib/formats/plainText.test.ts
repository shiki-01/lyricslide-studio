import { describe, expect, it } from 'vitest';
import { parsePlainLyrics, parseTimeline, serializePlainLyrics, serializeTimeline } from './plainText';

describe('parseTimeline', () => {
	it('parses "timestamp text" rows', () => {
		const lines = parseTimeline('01:23.456 hello world\n');
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({ timestamp: 83_456, text: 'hello world' });
		expect(lines[0].endTimestamp).toBeUndefined();
	});

	it('parses "start - end text" rows', () => {
		const lines = parseTimeline('01:23.456 - 01:25.000 hello world\n');
		expect(lines[0]).toMatchObject({ timestamp: 83_456, endTimestamp: 85_000, text: 'hello world' });
	});

	it('parses H:MM:SS.mmm rows', () => {
		const lines = parseTimeline('1:02:03.456 hello\n');
		expect(lines[0].timestamp).toBe(3_723_456);
	});

	it('skips rows with no parseable timestamp', () => {
		expect(parseTimeline('not a timed row\n')).toHaveLength(0);
	});

	it('skips blank rows', () => {
		expect(parseTimeline('\n\n01:00.000 ok\n\n')).toHaveLength(1);
	});
});

describe('serializeTimeline', () => {
	it('writes "start text" when there is no endTimestamp', () => {
		expect(serializeTimeline([{ id: '1', timestamp: 83_456, text: 'hello' }])).toBe('1:23.456 hello\n');
	});

	it('writes "start - end text" when endTimestamp is present', () => {
		expect(serializeTimeline([{ id: '1', timestamp: 83_456, endTimestamp: 85_000, text: 'hello' }])).toBe(
			'1:23.456 - 1:25.000 hello\n'
		);
	});
});

describe('timeline round-trip', () => {
	it('parse -> serialize -> parse reproduces timing and text', () => {
		const original = '1:23.456 - 1:25.000 hello world\n2:00.000 next line\n';
		const parsed = parseTimeline(original);
		const reparsed = parseTimeline(serializeTimeline(parsed));
		expect(reparsed.map((l) => ({ timestamp: l.timestamp, endTimestamp: l.endTimestamp, text: l.text }))).toEqual(
			parsed.map((l) => ({ timestamp: l.timestamp, endTimestamp: l.endTimestamp, text: l.text }))
		);
	});
});

describe('parsePlainLyrics', () => {
	it('places every non-empty row at timestamp 0 as an unplaced placeholder', () => {
		const lines = parsePlainLyrics('first line\nsecond line\n');
		expect(lines).toHaveLength(2);
		expect(lines.every((l) => l.timestamp === 0)).toBe(true);
		expect(lines.map((l) => l.text)).toEqual(['first line', 'second line']);
	});

	it('skips blank rows', () => {
		expect(parsePlainLyrics('a\n\n\nb\n')).toHaveLength(2);
	});
});

describe('serializePlainLyrics', () => {
	it('writes one line of text per row', () => {
		expect(
			serializePlainLyrics([
				{ id: '1', timestamp: 0, text: 'a' },
				{ id: '2', timestamp: 1000, text: 'b' }
			])
		).toBe('a\nb\n');
	});
});
