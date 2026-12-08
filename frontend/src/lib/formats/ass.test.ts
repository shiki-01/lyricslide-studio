import { describe, expect, it } from 'vitest';
import { parseAss, serializeAss } from './ass';

describe('parseAss', () => {
	it('parses Start/End/Style/Text from a Dialogue line using the Format header', () => {
		const text = [
			'[Script Info]',
			'Title: My Song',
			'ScriptType: v4.00+',
			'',
			'[V4+ Styles]',
			'Format: Name, Fontname, Fontsize',
			'Style: Default,Arial,48',
			'',
			'[Events]',
			'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
			'Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,Hello there'
		].join('\n');
		const parsed = parseAss(text);
		expect(parsed.title).toBe('My Song');
		expect(parsed.lines).toHaveLength(1);
		expect(parsed.lines[0]).toMatchObject({ timestamp: 1000, endTimestamp: 2500, text: 'Hello there' });
	});

	it('maps a non-Default Style to formatProps.speaker', () => {
		const text = [
			'[Events]',
			'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
			'Dialogue: 0,0:00:01.00,0:00:02.00,Narrator,,0,0,0,,Line'
		].join('\n');
		expect(parseAss(text).lines[0].formatProps?.speaker).toBe('Narrator');
	});

	it('converts \\N to \\n and keeps commas inside the Text field', () => {
		const text = [
			'[Events]',
			'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
			'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Line one\\NLine, two'
		].join('\n');
		expect(parseAss(text).lines[0].text).toBe('Line one\nLine, two');
	});

	it('maps \\anN alignment override tags to align + verticalAlign', () => {
		const text = [
			'[Events]',
			'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
			'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an7}Top left text'
		].join('\n');
		const line = parseAss(text).lines[0];
		expect(line.formatProps?.align).toBe('left');
		expect(line.formatProps?.verticalAlign).toBe('top');
		expect(line.text).toBe('Top left text');
	});

	it('parses \\k karaoke tags into formatProps.words with 10ms-unit durations', () => {
		const text = [
			'[Events]',
			'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
			'Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\k50}Hel{\\k50}lo'
		].join('\n');
		const line = parseAss(text).lines[0];
		expect(line.text).toBe('Hello');
		expect(line.formatProps?.words).toEqual([
			{ text: 'Hel', startMs: 1000, endMs: 1500 },
			{ text: 'lo', startMs: 1500, endMs: 2000 }
		]);
	});

	it('also recognizes \\kf, \\ko, and uppercase \\K karaoke variants', () => {
		const text = [
			'[Events]',
			'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
			'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\kf100}word',
			'Dialogue: 0,0:00:02.00,0:00:03.50,Default,,0,0,0,,{\\K50}Hel{\\K100}lo'
		].join('\n');
		const parsed = parseAss(text);
		expect(parsed.lines[0].formatProps?.words).toEqual([{ text: 'word', startMs: 1000, endMs: 2000 }]);
		expect(parsed.lines[1].formatProps?.words).toEqual([
			{ text: 'Hel', startMs: 2000, endMs: 2500 },
			{ text: 'lo', startMs: 2500, endMs: 3500 }
		]);
	});

	it('preserves leading plain text before the first \\k tag as a leading word', () => {
		const text = [
			'[Events]',
			'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
			'Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Intro {\\k50}Hel{\\k50}lo'
		].join('\n');
		const line = parseAss(text).lines[0];
		expect(line.text).toBe('Intro Hello');
		expect(line.formatProps?.words).toEqual([
			{ text: 'Intro ', startMs: 1000, endMs: 1000 },
			{ text: 'Hel', startMs: 1000, endMs: 1500 },
			{ text: 'lo', startMs: 1500, endMs: 2000 }
		]);
	});
});

describe('serializeAss', () => {
	it('emits a valid header and Dialogue lines', () => {
		const out = serializeAss([{ id: '1', timestamp: 1000, endTimestamp: 2500, text: 'Hello there' }]);
		expect(out).toContain('[Script Info]');
		expect(out).toContain('[V4+ Styles]');
		expect(out).toContain('[Events]');
		expect(out).toContain('Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,Hello there');
	});

	it('emits a Style line for each speaker used', () => {
		const out = serializeAss([{ id: '1', timestamp: 0, endTimestamp: 1000, text: 'x', formatProps: { speaker: 'Narrator' } }]);
		expect(out).toContain('Style: Narrator,');
		expect(out).toContain('Dialogue: 0,0:00:00.00,0:00:01.00,Narrator,,0,0,0,,x');
	});

	it('emits \\anN tags from align + verticalAlign', () => {
		const out = serializeAss([
			{ id: '1', timestamp: 0, endTimestamp: 1000, text: 'x', formatProps: { align: 'left', verticalAlign: 'top' } }
		]);
		expect(out).toContain('{\\an7}x');
	});

	it('emits \\k karaoke tags from formatProps.words', () => {
		const out = serializeAss([
			{
				id: '1',
				timestamp: 1000,
				endTimestamp: 2000,
				text: 'Hello',
				formatProps: { words: [{ text: 'Hel', startMs: 1000, endMs: 1500 }, { text: 'lo', startMs: 1500, endMs: 2000 }] }
			}
		]);
		expect(out).toContain('{\\k50}Hel{\\k50}lo');
	});

	it('falls back to next word startMs or line endTimestamp/+300ms when word endMs is undefined', () => {
		const withEnd = serializeAss([
			{
				id: '1',
				timestamp: 1000,
				endTimestamp: 2500,
				text: 'Hello world',
				formatProps: {
					words: [
						{ text: 'Hello ', startMs: 1000 },
						{ text: 'world', startMs: 1800 }
					]
				}
			}
		]);
		expect(withEnd).toContain('{\\k80}Hello {\\k70}world');

		const withoutEnd = serializeAss([
			{
				id: '2',
				timestamp: 1000,
				text: 'Hello world',
				formatProps: {
					words: [
						{ text: 'Hello ', startMs: 1000 },
						{ text: 'world', startMs: 1800 }
					]
				}
			}
		]);
		expect(withoutEnd).toContain('{\\k80}Hello {\\k30}world');
	});

	it('sanitizes commas and newlines in speaker names for Style and Dialogue lines', () => {
		const out = serializeAss([
			{
				id: '1',
				timestamp: 1000,
				endTimestamp: 2000,
				text: 'Hello',
				formatProps: { speaker: 'Alice, Bob\nLead' }
			}
		]);
		expect(out).toContain('Style: Alice Bob Lead,Arial,');
		expect(out).toContain('Dialogue: 0,0:00:01.00,0:00:02.00,Alice Bob Lead,,0,0,0,,Hello');
		const reparsed = parseAss(out);
		expect(reparsed.lines).toHaveLength(1);
		expect(reparsed.lines[0].text).toBe('Hello');
		expect(reparsed.lines[0].formatProps?.speaker).toBe('Alice Bob Lead');
	});
});

describe('ASS round-trip', () => {
	it('round-trips alignment + karaoke word timings', () => {
		const original = [
			{
				id: '1',
				timestamp: 1000,
				endTimestamp: 3000,
				text: 'Hello',
				formatProps: {
					speaker: 'Narrator',
					align: 'right' as const,
					verticalAlign: 'top' as const,
					words: [
						{ text: 'Hel', startMs: 1000, endMs: 2000 },
						{ text: 'lo', startMs: 2000, endMs: 3000 }
					]
				}
			}
		];
		const serialized = serializeAss(original);
		const reparsed = parseAss(serialized);
		expect(reparsed.lines[0].text).toBe('Hello');
		expect(reparsed.lines[0].formatProps?.speaker).toBe('Narrator');
		expect(reparsed.lines[0].formatProps?.align).toBe('right');
		expect(reparsed.lines[0].formatProps?.verticalAlign).toBe('top');
		expect(reparsed.lines[0].formatProps?.words).toEqual(original[0].formatProps.words);
	});
});
