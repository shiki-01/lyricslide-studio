import { describe, expect, it } from 'vitest';
import { parseLrc, serializeLrc } from './lrc';

describe('parseLrc', () => {
	it('parses meta tags', () => {
		const parsed = parseLrc('[ti:My Song]\n[ar:My Artist]\n[al:My Album]\n[00:10.00]hello\n');
		expect(parsed.meta).toEqual({ title: 'My Song', artist: 'My Artist', album: 'My Album' });
	});

	it('parses multiple leading timestamps per line into separate lines', () => {
		const parsed = parseLrc('[00:10.00][00:30.00]repeated chorus\n');
		expect(parsed.lines).toHaveLength(2);
		expect(parsed.lines.map((l) => l.timestamp)).toEqual([10_000, 30_000]);
		expect(parsed.lines.every((l) => l.text === 'repeated chorus')).toBe(true);
	});

	it('applies a positive [offset:] in ms', () => {
		const parsed = parseLrc('[offset:500]\n[00:10.00]hello\n');
		expect(parsed.lines[0].timestamp).toBe(10_500);
	});

	it('clamps a negative [offset:] to 0ms instead of going negative', () => {
		const parsed = parseLrc('[offset:-50000]\n[00:10.00]hello\n');
		expect(parsed.lines[0].timestamp).toBe(0);
	});

	it('parses Enhanced LRC inline word tags into formatProps.words', () => {
		const parsed = parseLrc('[00:12.00]<00:12.00>遠い <00:12.80>未来の\n');
		expect(parsed.enhanced).toBe(true);
		expect(parsed.lines).toHaveLength(1);
		const line = parsed.lines[0];
		expect(line.timestamp).toBe(12_000);
		expect(line.text).toBe('遠い 未来の');
		expect(line.formatProps?.words).toEqual([
			{ text: '遠い ', startMs: 12_000, endMs: 12_800 },
			{ text: '未来の', startMs: 12_800, endMs: undefined }
		]);
	});

	it('does not mark plain LRC lines as enhanced', () => {
		const parsed = parseLrc('[00:10.00]plain line\n');
		expect(parsed.enhanced).toBe(false);
		expect(parsed.lines[0].formatProps).toBeUndefined();
	});

	it('ignores malformed / unknown tags gracefully', () => {
		const parsed = parseLrc('[not a tag]\n[00:10.00]ok\n');
		expect(parsed.lines).toHaveLength(1);
	});

	it('applies [offset:] to ELRC word startMs/endMs and clamps negative values to 0', () => {
		const pos = parseLrc('[offset:500]\n[00:12.00]<00:12.00>遠い <00:12.80>未来の\n');
		expect(pos.lines[0].timestamp).toBe(12_500);
		expect(pos.lines[0].formatProps?.words).toEqual([
			{ text: '遠い ', startMs: 12_500, endMs: 13_300 },
			{ text: '未来の', startMs: 13_300, endMs: undefined }
		]);

		const neg = parseLrc('[offset:-12500]\n[00:12.00]<00:12.00>遠い <00:12.80>未来の\n');
		expect(neg.lines[0].timestamp).toBe(0);
		expect(neg.lines[0].formatProps?.words).toEqual([
			{ text: '遠い ', startMs: 0, endMs: 300 },
			{ text: '未来の', startMs: 300, endMs: undefined }
		]);
	});

	it('shifts ELRC word timings by line delta for repeated leading timestamps (with optional offset)', () => {
		const parsed = parseLrc('[offset:500]\n[00:10.00][00:30.00]<00:10.00>A <00:11.00>B\n');
		expect(parsed.lines).toHaveLength(2);
		expect(parsed.lines[0].timestamp).toBe(10_500);
		expect(parsed.lines[0].formatProps?.words).toEqual([
			{ text: 'A ', startMs: 10_500, endMs: 11_500 },
			{ text: 'B', startMs: 11_500, endMs: undefined }
		]);
		expect(parsed.lines[1].timestamp).toBe(30_500);
		expect(parsed.lines[1].formatProps?.words).toEqual([
			{ text: 'A ', startMs: 30_500, endMs: 31_500 },
			{ text: 'B', startMs: 31_500, endMs: undefined }
		]);
	});
});

describe('serializeLrc', () => {
	it('writes standard LRC with 3-digit ms by default', () => {
		const out = serializeLrc({
			title: 'T',
			artist: 'A',
			lines: [{ id: '1', timestamp: 10_500, text: 'hello' }]
		});
		expect(out).toBe('[ti:T]\n[ar:A]\n[0:10.500]hello\n');
	});

	it('supports 2-digit (centisecond) output', () => {
		const out = serializeLrc(
			{ lines: [{ id: '1', timestamp: 10_500, text: 'hello' }] },
			{ digits: 2 }
		);
		expect(out).toBe('[0:10.50]hello\n');
	});

	it('does not roll minutes over into an hours field past 60 minutes', () => {
		const ms = 75 * 60_000 + 23_000 + 456;
		const out = serializeLrc({ lines: [{ id: '1', timestamp: ms, text: 'late' }] });
		expect(out).toBe('[75:23.456]late\n');
	});

	it('sorts lines ascending by timestamp before writing', () => {
		const out = serializeLrc({
			lines: [
				{ id: '1', timestamp: 2000, text: 'second' },
				{ id: '2', timestamp: 1000, text: 'first' }
			]
		});
		expect(out).toBe('[0:01.000]first\n[0:02.000]second\n');
	});

	it('emits Enhanced LRC inline word tags when opts.enhanced is true', () => {
		const out = serializeLrc(
			{
				lines: [
					{
						id: '1',
						timestamp: 12_000,
						text: '遠い 未来の',
						formatProps: { words: [{ text: '遠い ', startMs: 12_000 }, { text: '未来の', startMs: 12_800 }] }
					}
				]
			},
			{ enhanced: true, digits: 2 }
		);
		expect(out).toBe('[0:12.00]<0:12.00>遠い <0:12.80>未来の\n');
	});

	it('falls back to plain text when enhanced is requested but a line has no words', () => {
		const out = serializeLrc({ lines: [{ id: '1', timestamp: 0, text: 'no words here' }] }, { enhanced: true });
		expect(out).toBe('[0:00.000]no words here\n');
	});
});

describe('LRC round-trip', () => {
	it('parse -> serialize(enhanced) -> parse reproduces the ELRC word timings', () => {
		const original = '[00:12.00]<00:12.00>遠い <00:12.80>未来の\n[00:15.00]<00:15.00>second line\n';
		const parsed = parseLrc(original);
		const serialized = serializeLrc({ lines: parsed.lines }, { enhanced: true, digits: 2 });
		const reparsed = parseLrc(serialized);
		expect(reparsed.lines.map((l) => l.text)).toEqual(parsed.lines.map((l) => l.text));
		expect(reparsed.lines.map((l) => l.formatProps?.words)).toEqual(parsed.lines.map((l) => l.formatProps?.words));
	});
});
