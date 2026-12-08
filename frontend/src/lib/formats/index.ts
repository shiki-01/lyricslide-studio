import type { StudioLyricsLine } from '../types/lyrics';
import { parseLrc, serializeLrc } from './lrc';
import { parseLyricSlideJson, serializeLyricSlideJson, toPlainLyricsData } from './lyricslideJson';
import { parsePlainLyrics, parseTimeline, serializePlainLyrics, serializeTimeline } from './plainText';
import { parseSrt, serializeSrt } from './srt';
import { parseAss, serializeAss } from './ass';
import { parseTtml, serializeTtml } from './ttml';
import { parseVtt, serializeVtt } from './vtt';

export type FormatKind = 'lyricslide-json' | 'lrc' | 'elrc' | 'srt' | 'vtt' | 'ass' | 'ttml' | 'timeline' | 'plain';

export interface ImportMeta {
	title?: string;
	artist?: string;
	album?: string;
	videoId?: string;
}

export interface ImportResult {
	format: FormatKind;
	lines: StudioLyricsLine[];
	meta?: ImportMeta;
}

export interface ImportOptions {
	format?: FormatKind | 'auto';
	filename?: string;
	preferVideoId?: string;
}

function looksEnhanced(text: string): boolean {
	return /<\d+:\d{2}(?:\.\d{1,3})?>/.test(text);
}

function looksLikeTimeline(text: string): boolean {
	return /^\s*\d{1,2}:\d{2}(?:\.\d{1,3})?\s/m.test(text);
}

/** Sniffs a lyrics/subtitle format from its extension (when given) and content. */
export function detectFormat(text: string, filename?: string): FormatKind {
	const ext = filename?.split('.').pop()?.toLowerCase();
	const s = String(text ?? '').trim();

	if (ext === 'json') return 'lyricslide-json';
	if (ext === 'lrc') return looksEnhanced(s) ? 'elrc' : 'lrc';
	if (ext === 'srt') return 'srt';
	if (ext === 'vtt' || ext === 'webvtt') return 'vtt';
	if (ext === 'ass' || ext === 'ssa') return 'ass';
	if (ext === 'ttml' || ext === 'dfxp') return 'ttml';
	if (ext === 'txt') return looksLikeTimeline(s) ? 'timeline' : 'plain';

	if (s.startsWith('{') || s.startsWith('[')) {
		// LRC lines also start with "[", so only commit to JSON if it actually parses as one.
		try {
			const parsed: unknown = JSON.parse(s);
			if (parsed && typeof parsed === 'object') return 'lyricslide-json';
		} catch {
			// Not JSON; fall through to the other content heuristics below.
		}
	}
	if (/^<\?xml/.test(s) || /<tt[\s>]/.test(s)) return 'ttml';
	if (/^\[Script Info\]/im.test(s) || /^Dialogue\s*:/m.test(s)) return 'ass';
	if (s.startsWith('WEBVTT')) return 'vtt';
	if (/-->/.test(s)) return /^\d+\s*\n/m.test(s) ? 'srt' : 'vtt';
	if (/^\[\d+:\d{2}/m.test(s)) return looksEnhanced(s) ? 'elrc' : 'lrc';
	if (looksLikeTimeline(s)) return 'timeline';
	return 'plain';
}

/** Parses `text` using an explicit format, or auto-detects one via `detectFormat`. */
export function importLyrics(text: string, opts?: ImportOptions): ImportResult {
	const format = !opts?.format || opts.format === 'auto' ? detectFormat(text, opts?.filename) : opts.format;

	switch (format) {
		case 'lyricslide-json': {
			const parsed = parseLyricSlideJson(text, { preferVideoId: opts?.preferVideoId });
			return {
				format,
				lines: parsed.lines,
				meta: { title: parsed.title || undefined, artist: parsed.artist, videoId: parsed.videoId || undefined }
			};
		}
		case 'lrc':
		case 'elrc': {
			const parsed = parseLrc(text);
			return {
				format: parsed.enhanced ? 'elrc' : 'lrc',
				lines: parsed.lines,
				meta: { title: parsed.meta.title, artist: parsed.meta.artist, album: parsed.meta.album }
			};
		}
		case 'srt':
			return { format, lines: parseSrt(text) };
		case 'vtt':
			return { format, lines: parseVtt(text) };
		case 'ass': {
			const parsed = parseAss(text);
			return { format, lines: parsed.lines, meta: { title: parsed.title } };
		}
		case 'ttml': {
			const parsed = parseTtml(text);
			return { format, lines: parsed.lines, meta: { title: parsed.title } };
		}
		case 'timeline':
			return { format, lines: parseTimeline(text) };
		case 'plain':
			return { format, lines: parsePlainLyrics(text) };
	}
}

export interface ExportProject {
	videoId?: string;
	title?: string;
	artist?: string;
	album?: string;
	lines: StudioLyricsLine[];
}

export interface ExportOptions {
	/** LRC/ELRC only: fractional digits for timestamps. Default 3. */
	digits?: 2 | 3;
	/** LyricSlide JSON only: include word-level timing as `words`. Default true. */
	includeWords?: boolean;
}

export interface ExportResult {
	content: string;
	filename: string;
	mimeType: string;
	droppedFeatures: string[];
}

interface FormatSupport {
	words?: boolean;
	align?: boolean;
	speaker?: boolean;
	background?: boolean;
	endTimestamp?: boolean;
}

function detectDroppedFeatures(lines: StudioLyricsLine[], supports: FormatSupport): string[] {
	const dropped = new Set<string>();
	for (const l of lines) {
		const fp = l.formatProps;
		if (fp?.words?.length && !supports.words) dropped.add('word-level timing (formatProps.words)');
		if (fp?.align && !supports.align) dropped.add('horizontal alignment (formatProps.align)');
		if (fp?.verticalAlign && !supports.align) dropped.add('vertical alignment (formatProps.verticalAlign)');
		if (fp?.speaker && !supports.speaker) dropped.add('speaker/style (formatProps.speaker)');
		if (fp?.isBackground && !supports.background) dropped.add('background vocal flag (formatProps.isBackground)');
		if (typeof l.endTimestamp === 'number' && !supports.endTimestamp) dropped.add('line end timestamp (endTimestamp)');
	}
	return Array.from(dropped);
}

function safeFilenameBase(title: string | undefined): string {
	const base = title?.trim() || 'lyrics';
	return base.replace(/[\\/:*?"<>|]+/g, '_');
}

/** Serializes a project to the given format, reporting which Studio-only features were dropped. */
export function exportLyrics(format: FormatKind, project: ExportProject, opts?: ExportOptions): ExportResult {
	const baseName = safeFilenameBase(project.title);

	switch (format) {
		case 'lyricslide-json': {
			const includeWords = opts?.includeWords !== false;
			const data = toPlainLyricsData(
				{
					videoId: project.videoId ?? '',
					title: project.title ?? '',
					artist: project.artist,
					lines: project.lines,
					createdAt: Date.now(),
					updatedAt: Date.now()
				},
				{ includeWords }
			);
			return {
				content: serializeLyricSlideJson([data]),
				filename: `${baseName}.json`,
				mimeType: 'application/json',
				droppedFeatures: detectDroppedFeatures(project.lines, { endTimestamp: true, words: includeWords })
			};
		}
		case 'lrc':
			return {
				content: serializeLrc(
					{ title: project.title, artist: project.artist, album: project.album, lines: project.lines },
					{ enhanced: false, digits: opts?.digits }
				),
				filename: `${baseName}.lrc`,
				mimeType: 'text/plain',
				droppedFeatures: detectDroppedFeatures(project.lines, { endTimestamp: false })
			};
		case 'elrc':
			return {
				content: serializeLrc(
					{ title: project.title, artist: project.artist, album: project.album, lines: project.lines },
					{ enhanced: true, digits: opts?.digits }
				),
				filename: `${baseName}.lrc`,
				mimeType: 'text/plain',
				droppedFeatures: detectDroppedFeatures(project.lines, { words: true })
			};
		case 'srt':
			return {
				content: serializeSrt(project.lines),
				filename: `${baseName}.srt`,
				mimeType: 'application/x-subrip',
				droppedFeatures: detectDroppedFeatures(project.lines, { endTimestamp: true })
			};
		case 'vtt':
			return {
				content: serializeVtt(project.lines),
				filename: `${baseName}.vtt`,
				mimeType: 'text/vtt',
				droppedFeatures: detectDroppedFeatures(project.lines, { endTimestamp: true, align: true, words: true })
			};
		case 'ass':
			return {
				content: serializeAss(project.lines, { title: project.title }),
				filename: `${baseName}.ass`,
				mimeType: 'text/plain',
				droppedFeatures: detectDroppedFeatures(project.lines, {
					endTimestamp: true,
					words: true,
					speaker: true,
					align: true
				})
			};
		case 'ttml':
			return {
				content: serializeTtml(project.lines, { title: project.title }),
				filename: `${baseName}.ttml`,
				mimeType: 'application/ttml+xml',
				droppedFeatures: detectDroppedFeatures(project.lines, {
					endTimestamp: true,
					words: true,
					speaker: true,
					align: true,
					background: true
				})
			};
		case 'timeline':
			return {
				content: serializeTimeline(project.lines),
				filename: `${baseName}.txt`,
				mimeType: 'text/plain',
				droppedFeatures: detectDroppedFeatures(project.lines, { endTimestamp: true })
			};
		case 'plain': {
			const dropped = detectDroppedFeatures(project.lines, {});
			dropped.push('all timing information (timestamp, endTimestamp)');
			return {
				content: serializePlainLyrics(project.lines),
				filename: `${baseName}.txt`,
				mimeType: 'text/plain',
				droppedFeatures: dropped
			};
		}
	}
}

export * from './timestamp';
export * from './youtube';
export * from './validator';
export * from './lyricslideJson';
export * from './lrc';
export * from './srt';
export * from './vtt';
export * from './ass';
export * from './ttml';
export * from './plainText';
