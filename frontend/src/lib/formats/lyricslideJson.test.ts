import { describe, expect, it } from 'vitest';
import type { StudioLyricsLine } from '../types/lyrics';
import {
	parseLyricSlideJson,
	parseLyricSlideJsonAll,
	serializeLyricSlideJson,
	toPlainLyricsData
} from './lyricslideJson';

const SINGLE_JSON = JSON.stringify({
	videoId: 'dQw4w9WgXcQ',
	title: 'Never Gonna Give You Up',
	artist: 'Rick Astley',
	lines: [
		{ timestamp: 0, text: 'line one' },
		{ timestamp: 1000, endTimestamp: 1900, text: 'line two' }
	],
	createdAt: 1,
	updatedAt: 2
});

describe('parseLyricSlideJson', () => {
	it('parses a single LyricsData object', () => {
		const parsed = parseLyricSlideJson(SINGLE_JSON);
		expect(parsed.videoId).toBe('dQw4w9WgXcQ');
		expect(parsed.title).toBe('Never Gonna Give You Up');
		expect(parsed.lines).toHaveLength(2);
		expect(parsed.lines[1].endTimestamp).toBe(1900);
		expect(parsed.lines.every((l) => typeof l.id === 'string' && l.id.length > 0)).toBe(true);
	});

	it('parses an array of LyricsData and picks the first by default', () => {
		const arr = JSON.stringify([
			{ videoId: 'aaa', title: 'A', lines: [{ timestamp: 0, text: 'a' }], createdAt: 1, updatedAt: 1 },
			{ videoId: 'bbb', title: 'B', lines: [{ timestamp: 0, text: 'b' }], createdAt: 1, updatedAt: 1 }
		]);
		expect(parseLyricSlideJson(arr).videoId).toBe('aaa');
	});

	it('honors preferVideoId when selecting from an array', () => {
		const arr = JSON.stringify([
			{ videoId: 'aaa', title: 'A', lines: [{ timestamp: 0, text: 'a' }], createdAt: 1, updatedAt: 1 },
			{ videoId: 'bbb', title: 'B', lines: [{ timestamp: 0, text: 'b' }], createdAt: 1, updatedAt: 1 }
		]);
		expect(parseLyricSlideJson(arr, { preferVideoId: 'bbb' }).videoId).toBe('bbb');
	});

	it('throws on invalid JSON', () => {
		expect(() => parseLyricSlideJson('{not json')).toThrow();
	});

	it('throws when no object has a lines array', () => {
		expect(() => parseLyricSlideJson(JSON.stringify({ foo: 'bar' }))).toThrow();
	});

	it('rejects lines whose timestamp is null, empty string, boolean, or non-number instead of coercing to 0', () => {
		const json = JSON.stringify({
			videoId: 'v',
			title: 't',
			lines: [
				{ timestamp: 0, text: 'valid zero' },
				{ timestamp: null, text: 'null ts' },
				{ timestamp: '', text: 'empty str ts' },
				{ timestamp: '   ', text: 'whitespace str ts' },
				{ timestamp: false, text: 'false ts' },
				{ timestamp: true, text: 'true ts' },
				{ timestamp: '1000', text: 'string ts' },
				{ timestamp: 2500, text: 'valid positive' }
			],
			createdAt: 1,
			updatedAt: 1
		});
		const parsed = parseLyricSlideJson(json);
		expect(parsed.lines.map((l) => ({ timestamp: l.timestamp, text: l.text }))).toEqual([
			{ timestamp: 0, text: 'valid zero' },
			{ timestamp: 2500, text: 'valid positive' }
		]);
	});
});

describe('parseLyricSlideJsonAll', () => {
	it('returns every song for a multi-song picker UI', () => {
		const arr = JSON.stringify([
			{ videoId: 'aaa', title: 'A', lines: [{ timestamp: 0, text: 'a' }], createdAt: 1, updatedAt: 1 },
			{ videoId: 'bbb', title: 'B', lines: [{ timestamp: 0, text: 'b' }], createdAt: 1, updatedAt: 1 }
		]);
		const all = parseLyricSlideJsonAll(arr);
		expect(all.map((x) => x.videoId)).toEqual(['aaa', 'bbb']);
	});
});

describe('toPlainLyricsData / serializeLyricSlideJson round-trip', () => {
	it('strips Studio-only fields and re-parses to the same plain data', () => {
		const studioLines: StudioLyricsLine[] = [
			{ id: 'x1', timestamp: 0, text: 'hello', confidence: 0.9, formatProps: { align: 'center' } },
			{ id: 'x2', timestamp: 1000, endTimestamp: 1900, text: 'world' }
		];
		const plain = toPlainLyricsData({
			videoId: 'vid',
			title: 'Title',
			artist: 'Artist',
			lines: studioLines,
			createdAt: 10,
			updatedAt: 20
		});
		expect(plain.lines[0]).toEqual({ timestamp: 0, text: 'hello' });
		expect('confidence' in plain.lines[0]).toBe(false);
		expect('formatProps' in plain.lines[0]).toBe(false);

		const serialized = serializeLyricSlideJson([plain]);
		const reparsed = JSON.parse(serialized);
		expect(reparsed).toEqual(plain);
	});

	it('serializes a single item as a plain object, not an array', () => {
		const data = toPlainLyricsData({
			videoId: 'v',
			title: 't',
			lines: [{ id: '1', timestamp: 0, text: 'x' }],
			createdAt: 1,
			updatedAt: 1
		});
		const serialized = serializeLyricSlideJson([data]);
		expect(JSON.parse(serialized)).not.toBeInstanceOf(Array);
	});

	it('serializes multiple items as an array', () => {
		const a = toPlainLyricsData({ videoId: 'a', title: 'A', lines: [], createdAt: 1, updatedAt: 1 });
		const b = toPlainLyricsData({ videoId: 'b', title: 'B', lines: [], createdAt: 1, updatedAt: 1 });
		const serialized = serializeLyricSlideJson([a, b]);
		const reparsed = JSON.parse(serialized);
		expect(Array.isArray(reparsed)).toBe(true);
		expect(reparsed).toHaveLength(2);
	});
});

describe('word-level `words` support', () => {
	it('parses and round-trips word timing through import -> toPlainLyricsData', () => {
		const json = JSON.stringify({
			videoId: 'v',
			title: 't',
			lines: [
				{
					timestamp: 1000,
					endTimestamp: 3000,
					text: 'Hello world',
					words: [
						{ text: 'Hello ', startMs: 1000, endMs: 2000 },
						{ text: 'world', startMs: 2000, endMs: 3000 }
					]
				}
			],
			createdAt: 1,
			updatedAt: 1
		});
		const parsed = parseLyricSlideJson(json);
		expect(parsed.lines[0].formatProps?.words).toEqual([
			{ text: 'Hello ', startMs: 1000, endMs: 2000 },
			{ text: 'world', startMs: 2000, endMs: 3000 }
		]);

		const plain = toPlainLyricsData({
			videoId: parsed.videoId,
			title: parsed.title,
			lines: parsed.lines,
			createdAt: 1,
			updatedAt: 1
		});
		expect(plain.lines[0].words).toEqual([
			{ text: 'Hello ', startMs: 1000, endMs: 2000 },
			{ text: 'world', startMs: 2000, endMs: 3000 }
		]);
	});

	it('sanitizes invalid words (non-finite startMs, endMs <= startMs, empty text, non-array)', () => {
		const json = JSON.stringify({
			videoId: 'v',
			title: 't',
			lines: [
				{
					timestamp: 0,
					text: 'line',
					words: [
						{ text: 'ok', startMs: 0, endMs: 500 },
						{ text: '', startMs: 100 },
						{ text: 'bad-start', startMs: 'x' },
						{ text: 'bad-end', startMs: 100, endMs: 50 },
						{ startMs: 100 }
					]
				},
				{ timestamp: 1000, text: 'no words field' },
				{ timestamp: 2000, text: 'not an array', words: 'nope' }
			],
			createdAt: 1,
			updatedAt: 1
		});
		const parsed = parseLyricSlideJson(json);
		expect(parsed.lines[0].formatProps?.words).toEqual([
			{ text: 'ok', startMs: 0, endMs: 500 },
			{ text: 'bad-end', startMs: 100 }
		]);
		expect(parsed.lines[1].formatProps).toBeUndefined();
		expect(parsed.lines[2].formatProps).toBeUndefined();
	});

	it('restores formatProps.isBackground when every word is marked bg', () => {
		const json = JSON.stringify({
			videoId: 'v',
			title: 't',
			lines: [
				{
					timestamp: 0,
					text: 'ooh',
					words: [
						{ text: 'ooh', startMs: 0, bg: true },
						{ text: 'ahh', startMs: 500, bg: true }
					]
				},
				{
					timestamp: 1000,
					text: 'mixed',
					words: [
						{ text: 'lead', startMs: 1000, bg: true },
						{ text: 'word', startMs: 1500 }
					]
				}
			],
			createdAt: 1,
			updatedAt: 1
		});
		const parsed = parseLyricSlideJson(json);
		expect(parsed.lines[0].formatProps?.isBackground).toBe(true);
		expect(parsed.lines[1].formatProps?.isBackground).toBeUndefined();
	});

	it('toPlainLyricsData strips Studio-only `confidence` from words and adds bg:true for background lines', () => {
		const studioLines: StudioLyricsLine[] = [
			{
				id: 'x1',
				timestamp: 0,
				text: 'ooh ahh',
				formatProps: {
					isBackground: true,
					words: [
						{ text: 'ooh ', startMs: 0, endMs: 500, confidence: 0.8 },
						{ text: 'ahh', startMs: 500, endMs: 1000, confidence: 0.9 }
					]
				}
			}
		];
		const plain = toPlainLyricsData({
			videoId: 'v',
			title: 't',
			lines: studioLines,
			createdAt: 1,
			updatedAt: 1
		});
		expect(plain.lines[0].words).toEqual([
			{ text: 'ooh ', startMs: 0, endMs: 500, bg: true },
			{ text: 'ahh', startMs: 500, endMs: 1000, bg: true }
		]);
	});

	it('omits `words` when includeWords is false, even if the line has word timing', () => {
		const studioLines: StudioLyricsLine[] = [
			{
				id: 'x1',
				timestamp: 0,
				text: 'hello',
				formatProps: { words: [{ text: 'hello', startMs: 0 }] }
			}
		];
		const plain = toPlainLyricsData(
			{ videoId: 'v', title: 't', lines: studioLines, createdAt: 1, updatedAt: 1 },
			{ includeWords: false }
		);
		expect('words' in plain.lines[0]).toBe(false);
	});
});
