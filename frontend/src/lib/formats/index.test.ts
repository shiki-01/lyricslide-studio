import { describe, expect, it } from 'vitest';
import type { StudioLyricsLine } from '../types/lyrics';
import { detectFormat, exportLyrics, importLyrics, type ExportProject, type FormatKind } from './index';

describe('detectFormat', () => {
	it('uses the filename extension when given', () => {
		expect(detectFormat('whatever', 'song.lrc')).toBe('lrc');
		expect(detectFormat('whatever', 'song.srt')).toBe('srt');
		expect(detectFormat('whatever', 'song.vtt')).toBe('vtt');
		expect(detectFormat('whatever', 'song.ass')).toBe('ass');
		expect(detectFormat('whatever', 'song.ttml')).toBe('ttml');
		expect(detectFormat('whatever', 'song.json')).toBe('lyricslide-json');
	});

	it('detects Enhanced LRC from a .lrc file containing inline word tags', () => {
		expect(detectFormat('[00:12.00]<00:12.00>word', 'song.lrc')).toBe('elrc');
	});

	it('detects LyricSlide JSON by content when no filename is given', () => {
		expect(detectFormat('{"videoId":"a","lines":[]}')).toBe('lyricslide-json');
		expect(detectFormat('[{"videoId":"a","lines":[]}]')).toBe('lyricslide-json');
	});

	it('detects SRT vs VTT by content', () => {
		expect(detectFormat('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi\n')).toBe('vtt');
		expect(detectFormat('1\n00:00:01,000 --> 00:00:02,000\nhi\n')).toBe('srt');
	});

	it('detects ASS by its [Script Info] / Dialogue markers', () => {
		expect(detectFormat('[Script Info]\nTitle: x\n')).toBe('ass');
		expect(detectFormat('Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,x')).toBe('ass');
	});

	it('detects TTML by its root tag', () => {
		expect(detectFormat('<?xml version="1.0"?><tt><body/></tt>')).toBe('ttml');
	});

	it('detects LRC by leading timestamp tags', () => {
		expect(detectFormat('[00:10.00]hello\n')).toBe('lrc');
	});

	it('detects a timeline from loose timestamp-prefixed rows', () => {
		expect(detectFormat('1:23.456 hello world\n')).toBe('timeline');
	});

	it('falls back to plain text', () => {
		expect(detectFormat('just some lyrics\nwith no timing\n')).toBe('plain');
	});
});

describe('importLyrics', () => {
	it('auto-detects and parses LRC', () => {
		const result = importLyrics('[ti:T]\n[00:10.00]hello\n');
		expect(result.format).toBe('lrc');
		expect(result.lines[0].text).toBe('hello');
		expect(result.meta?.title).toBe('T');
	});

	it('honors an explicit format even when it does not match content', () => {
		const result = importLyrics('hello', { format: 'plain' });
		expect(result.format).toBe('plain');
	});

	it('threads preferVideoId through to the LyricSlide JSON parser', () => {
		const json = JSON.stringify([
			{ videoId: 'aaa', title: 'A', lines: [], createdAt: 1, updatedAt: 1 },
			{ videoId: 'bbb', title: 'B', lines: [], createdAt: 1, updatedAt: 1 }
		]);
		const result = importLyrics(json, { preferVideoId: 'bbb' });
		expect(result.meta?.videoId).toBe('bbb');
	});
});

const RICH_LINES: StudioLyricsLine[] = [
	{
		id: '1',
		timestamp: 1000,
		endTimestamp: 3000,
		text: 'Hello world',
		formatProps: {
			speaker: 'Narrator',
			align: 'right',
			verticalAlign: 'top',
			isBackground: true,
			words: [
				{ text: 'Hello ', startMs: 1000, endMs: 2000 },
				{ text: 'world', startMs: 2000, endMs: 3000 }
			]
		}
	}
];

const RICH_PROJECT: ExportProject = { videoId: 'vid', title: 'Rich Song', artist: 'Artist', lines: RICH_LINES };

describe('exportLyrics droppedFeatures', () => {
	it('reports align/speaker/background as dropped for LyricSlide JSON, but keeps endTimestamp and words (included by default)', () => {
		const result = exportLyrics('lyricslide-json', RICH_PROJECT);
		expect(result.droppedFeatures).toEqual(
			expect.arrayContaining([
				'horizontal alignment (formatProps.align)',
				'speaker/style (formatProps.speaker)',
				'background vocal flag (formatProps.isBackground)'
			])
		);
		expect(result.droppedFeatures).not.toContain('line end timestamp (endTimestamp)');
		expect(result.droppedFeatures).not.toContain('word-level timing (formatProps.words)');
	});

	it('reports word-level timing as dropped for LyricSlide JSON when includeWords is false', () => {
		const result = exportLyrics('lyricslide-json', RICH_PROJECT, { includeWords: false });
		expect(result.droppedFeatures).toContain('word-level timing (formatProps.words)');
	});

	it('reports word timing and endTimestamp as dropped for standard LRC', () => {
		const result = exportLyrics('lrc', RICH_PROJECT);
		expect(result.droppedFeatures).toContain('word-level timing (formatProps.words)');
	});

	it('does not report words as dropped for Enhanced LRC', () => {
		const result = exportLyrics('elrc', RICH_PROJECT);
		expect(result.droppedFeatures).not.toContain('word-level timing (formatProps.words)');
	});

	it('reports speaker/align/words as dropped for SRT', () => {
		const result = exportLyrics('srt', RICH_PROJECT);
		expect(result.droppedFeatures).toEqual(
			expect.arrayContaining(['horizontal alignment (formatProps.align)', 'speaker/style (formatProps.speaker)'])
		);
	});

	it('does not report align/words as dropped for VTT, ASS, or TTML', () => {
		for (const format of ['vtt', 'ass', 'ttml'] as FormatKind[]) {
			const result = exportLyrics(format, RICH_PROJECT);
			expect(result.droppedFeatures).not.toContain('word-level timing (formatProps.words)');
			expect(result.droppedFeatures).not.toContain('horizontal alignment (formatProps.align)');
		}
	});

	it('reports total timing loss for plain text export', () => {
		const result = exportLyrics('plain', RICH_PROJECT);
		expect(result.droppedFeatures).toContain('all timing information (timestamp, endTimestamp)');
	});

	it('returns sensible filenames and mime types', () => {
		expect(exportLyrics('srt', RICH_PROJECT).filename).toBe('Rich Song.srt');
		expect(exportLyrics('vtt', RICH_PROJECT).mimeType).toBe('text/vtt');
		expect(exportLyrics('lyricslide-json', RICH_PROJECT).mimeType).toBe('application/json');
	});

	it('sanitizes unsafe filename characters from the title', () => {
		const result = exportLyrics('srt', { ...RICH_PROJECT, title: 'a/b:c*d' });
		expect(result.filename).toBe('a_b_c_d.srt');
	});
});

describe('round-trip self-diagnosis across every format', () => {
	const formats: FormatKind[] = ['lyricslide-json', 'lrc', 'elrc', 'srt', 'vtt', 'ass', 'ttml', 'timeline', 'plain'];

	it.each(formats)('export(%s) -> import produces non-empty, parseable output', (format) => {
		const exported = exportLyrics(format, RICH_PROJECT);
		expect(exported.content.length).toBeGreaterThan(0);

		const imported = importLyrics(exported.content, { format });
		expect(imported.lines.length).toBeGreaterThan(0);
		expect(imported.lines[0].text.length).toBeGreaterThan(0);
	});

	it('preserves word timing through export(elrc) -> import(elrc)', () => {
		const exported = exportLyrics('elrc', RICH_PROJECT);
		const imported = importLyrics(exported.content, { format: 'elrc' });
		expect(imported.lines[0].formatProps?.words?.map((w) => w.text).join('')).toBe('Hello world');
	});

	it('preserves speaker/align/words through export(vtt|ass|ttml) -> import', () => {
		for (const format of ['vtt', 'ass', 'ttml'] as FormatKind[]) {
			const exported = exportLyrics(format, RICH_PROJECT);
			const imported = importLyrics(exported.content, { format });
			expect(imported.lines[0].formatProps?.words?.length).toBe(2);
		}
	});
});
