import { describe, expect, it } from 'vitest';
import { parseTtml, serializeTtml } from './ttml';

describe('parseTtml', () => {
	it('parses begin/end and text content from <p> elements', () => {
		const xml =
			'<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div>' +
			'<p begin="00:00:01.000" end="00:00:02.500">Hello there</p>' +
			'</div></body></tt>';
		const lines = parseTtml(xml).lines;
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({ timestamp: 1000, endTimestamp: 2500, text: 'Hello there' });
	});

	it('accepts seconds and millisecond timestamp forms', () => {
		const xml = '<tt><body><div><p begin="1.5s" end="2500ms">Hi</p></div></body></tt>';
		const lines = parseTtml(xml).lines;
		expect(lines[0]).toMatchObject({ timestamp: 1500, endTimestamp: 2500 });
	});

	it('maps ttm:agent to formatProps.speaker and tts:textAlign to formatProps.align', () => {
		const xml =
			'<tt xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:tts="http://www.w3.org/ns/ttml#styling">' +
			'<body><div><p begin="0s" end="1s" ttm:agent="v1" tts:textAlign="right">Hi</p></div></body></tt>';
		const line = parseTtml(xml).lines[0];
		expect(line.formatProps?.speaker).toBe('v1');
		expect(line.formatProps?.align).toBe('right');
	});

	it('maps ttm:role="x-bg" to formatProps.isBackground', () => {
		const xml =
			'<tt xmlns:ttm="http://www.w3.org/ns/ttml#metadata">' +
			'<body><div><p begin="0s" end="1s" ttm:role="x-bg">Ooh</p></div></body></tt>';
		expect(parseTtml(xml).lines[0].formatProps?.isBackground).toBe(true);
	});

	it('maps child <span begin= end=> elements to formatProps.words', () => {
		const xml =
			'<tt><body><div><p begin="1s" end="3s">' +
			'<span begin="1s" end="2s">Hello </span><span begin="2s" end="3s">world</span>' +
			'</p></div></body></tt>';
		const line = parseTtml(xml).lines[0];
		expect(line.text).toBe('Hello world');
		expect(line.formatProps?.words).toEqual([
			{ text: 'Hello ', startMs: 1000, endMs: 2000 },
			{ text: 'world', startMs: 2000, endMs: 3000 }
		]);
	});

	it('reads the document title from <title>', () => {
		const xml =
			'<tt><head><metadata><title>My Song</title></metadata></head><body><div>' +
			'<p begin="0s" end="1s">x</p></div></body></tt>';
		expect(parseTtml(xml).title).toBe('My Song');
	});

	it('decodes XML entities in text content', () => {
		const xml = '<tt><body><div><p begin="0s" end="1s">a &amp; b &lt;3&gt;</p></div></body></tt>';
		expect(parseTtml(xml).lines[0].text).toBe('a & b <3>');
	});

	it('preserves spaces between direct <span> children (Apple Music TTML style)', () => {
		const xml =
			'<tt><body><div><p begin="00:00:01.000" end="00:00:02.000">' +
			'<span begin="00:00:01.000" end="00:00:01.500">Hello</span> ' +
			'<span begin="00:00:01.500" end="00:00:02.000">world</span>' +
			'</p></div></body></tt>';
		const line = parseTtml(xml).lines[0];
		expect(line.text).toBe('Hello world');
		expect(line.formatProps?.words).toEqual([
			{ text: 'Hello ', startMs: 1000, endMs: 1500 },
			{ text: 'world', startMs: 1500, endMs: 2000 }
		]);
	});

	it('normalizes contiguous whitespace between spans and ignores tag-boundary indent newlines', () => {
		const xml =
			'<tt><body><div>\n' +
			'  <p begin="00:00:01.000" end="00:00:03.000">\n' +
			'    <span begin="00:00:01.000" end="00:00:01.500">Hel</span>' +
			'<span begin="00:00:01.500" end="00:00:02.000">lo</span>   \t  ' +
			'<span begin="00:00:02.000" end="00:00:03.000">world</span>\n' +
			'  </p>\n' +
			'</div></body></tt>';
		const line = parseTtml(xml).lines[0];
		expect(line.text).toBe('Hello world');
		expect(line.formatProps?.words).toEqual([
			{ text: 'Hel', startMs: 1000, endMs: 1500 },
			{ text: 'lo ', startMs: 1500, endMs: 2000 },
			{ text: 'world', startMs: 2000, endMs: 3000 }
		]);
	});

	it('does not duplicate spaces when a span already ends with whitespace before pretty-print newlines', () => {
		const xml =
			'<tt><body><div>\n' +
			'  <p begin="1s" end="3s">\n' +
			'    <span begin="1s" end="2s">Hello </span>\n' +
			'    <span begin="2s" end="3s">world</span>\n' +
			'  </p>\n' +
			'</div></body></tt>';
		const line = parseTtml(xml).lines[0];
		expect(line.text).toBe('Hello world');
		expect(line.formatProps?.words).toEqual([
			{ text: 'Hello ', startMs: 1000, endMs: 2000 },
			{ text: 'world', startMs: 2000, endMs: 3000 }
		]);
	});
});

describe('serializeTtml', () => {
	it('escapes entities and writes valid attribute syntax', () => {
		const out = serializeTtml([{ id: '1', timestamp: 0, endTimestamp: 1000, text: 'a & b <3>' }]);
		expect(out).toContain('a &amp; b &lt;3&gt;');
		expect(out).toContain('begin="00:00:00.000"');
		expect(out).toContain('end="00:00:01.000"');
	});

	it('writes ttm:agent, tts:textAlign, and ttm:role from formatProps', () => {
		const out = serializeTtml([
			{
				id: '1',
				timestamp: 0,
				endTimestamp: 1000,
				text: 'x',
				formatProps: { speaker: 'v1', align: 'right', isBackground: true }
			}
		]);
		expect(out).toContain('ttm:agent="v1"');
		expect(out).toContain('tts:textAlign="right"');
		expect(out).toContain('ttm:role="x-bg"');
	});

	it('writes <span> elements from formatProps.words', () => {
		const out = serializeTtml([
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
		expect(out).toContain('<span begin="00:00:01.000" end="00:00:02.000">Hello </span>');
		expect(out).toContain('<span begin="00:00:02.000" end="00:00:03.000">world</span>');
	});
});

describe('TTML round-trip', () => {
	it('round-trips speaker, align, background flag, and word spans', () => {
		const original = [
			{
				id: '1',
				timestamp: 1000,
				endTimestamp: 3000,
				text: 'Hello world',
				formatProps: {
					speaker: 'v2',
					align: 'left' as const,
					isBackground: true,
					words: [
						{ text: 'Hello ', startMs: 1000, endMs: 2000 },
						{ text: 'world', startMs: 2000, endMs: 3000 }
					]
				}
			}
		];
		const serialized = serializeTtml(original, { title: 'Song Title' });
		const reparsed = parseTtml(serialized);
		expect(reparsed.title).toBe('Song Title');
		expect(reparsed.lines[0].text).toBe('Hello world');
		expect(reparsed.lines[0].formatProps).toEqual(original[0].formatProps);
	});
});
