import type { LyricsData, LyricsLine, LyricsWord, StudioLyricsLine } from '../types/lyrics';
import { generateLineId } from './id';

export interface ParsedLyricSlideJson {
	videoId: string;
	title: string;
	artist?: string;
	lines: StudioLyricsLine[];
	createdAt: number;
	updatedAt: number;
}

function toLyricsWords(raw: unknown): LyricsWord[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const words: LyricsWord[] = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object') continue;
		const w = item as { text?: unknown; startMs?: unknown; endMs?: unknown; bg?: unknown };
		if (typeof w.text !== 'string' || w.text.length === 0) continue;
		if (typeof w.startMs !== 'number' || !Number.isFinite(w.startMs)) continue;
		const word: LyricsWord = { text: w.text, startMs: w.startMs };
		if (typeof w.endMs === 'number' && Number.isFinite(w.endMs) && w.endMs > w.startMs) {
			word.endMs = w.endMs;
		}
		if (w.bg === true) word.bg = true;
		words.push(word);
	}
	return words.length > 0 ? words : undefined;
}

function toLyricsLine(raw: unknown): LyricsLine | null {
	if (!raw || typeof raw !== 'object') return null;
	const obj = raw as { timestamp?: unknown; endTimestamp?: unknown; text?: unknown; words?: unknown };
	if (typeof obj.timestamp !== 'number' || !Number.isFinite(obj.timestamp)) return null;
	const text = typeof obj.text === 'string' ? obj.text : String(obj.text ?? '');
	const line: LyricsLine = { timestamp: obj.timestamp, text };
	if (typeof obj.endTimestamp === 'number' && Number.isFinite(obj.endTimestamp)) {
		line.endTimestamp = obj.endTimestamp;
	}
	const words = toLyricsWords(obj.words);
	if (words) line.words = words;
	return line;
}

function toStudioLine(line: LyricsLine): StudioLyricsLine {
	const words = line.words?.length
		? line.words.map((w) => ({
				text: w.text,
				startMs: w.startMs,
				...(typeof w.endMs === 'number' ? { endMs: w.endMs } : {})
			}))
		: undefined;
	const isBackground = words && words.length > 0 && line.words!.every((w) => w.bg === true) ? true : undefined;

	return {
		id: generateLineId(),
		timestamp: line.timestamp,
		text: line.text,
		...(typeof line.endTimestamp === 'number' ? { endTimestamp: line.endTimestamp } : {}),
		...(words ? { formatProps: { words, ...(isBackground ? { isBackground: true } : {}) } } : {})
	};
}

/** Parses every `LyricsData` entry found in `text` (single object or array). Does not pick a "main" one. */
export function parseLyricSlideJsonAll(text: string): LyricsData[] {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (err) {
		throw new Error(`Invalid LyricSlide JSON: ${err instanceof Error ? err.message : String(err)}`);
	}

	const candidates = Array.isArray(raw) ? raw : [raw];
	const items: LyricsData[] = [];
	for (const candidate of candidates) {
		if (!candidate || typeof candidate !== 'object') continue;
		const obj = candidate as Partial<LyricsData>;
		if (!Array.isArray(obj.lines)) continue;
		const lines = obj.lines.map(toLyricsLine).filter((l): l is LyricsLine => l !== null);
		items.push({
			videoId: typeof obj.videoId === 'string' ? obj.videoId : '',
			title: typeof obj.title === 'string' ? obj.title : '',
			artist: typeof obj.artist === 'string' && obj.artist.trim() ? obj.artist : undefined,
			lines,
			createdAt: typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? obj.createdAt : Date.now(),
			updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now()
		});
	}
	return items;
}

/**
 * Parses LyricSlide JSON (single `LyricsData` or an array of them, as produced by a
 * multi-song export) and returns one song: the one matching `opts.preferVideoId`
 * when given, otherwise the first.
 */
export function parseLyricSlideJson(text: string, opts?: { preferVideoId?: string }): ParsedLyricSlideJson {
	const items = parseLyricSlideJsonAll(text);
	if (!items.length) {
		throw new Error('Invalid LyricSlide JSON: no object with a `lines` array was found.');
	}
	const picked = (opts?.preferVideoId ? items.find((x) => x.videoId === opts.preferVideoId) : undefined) ?? items[0];
	return {
		videoId: picked.videoId,
		title: picked.title,
		artist: picked.artist,
		lines: picked.lines.map(toStudioLine),
		createdAt: picked.createdAt,
		updatedAt: picked.updatedAt
	};
}

export interface PlainLyricsProject {
	videoId: string;
	title: string;
	artist?: string;
	lines: StudioLyricsLine[];
	createdAt: number;
	updatedAt: number;
}

/**
 * Strips Studio-only fields (`id`, `confidence`, `formatProps`) so the result loads unchanged in
 * shiki-01/lyricslide. By default (`includeWords: true`), `formatProps.words` is restored as plain
 * `words` (with Studio-only fields like `confidence` stripped, and `bg: true` added to every word
 * when the line's `formatProps.isBackground` is true) so word-level timing survives for LyricSlide /
 * ytm-rs. Pass `includeWords: false` for the legacy line-only shape.
 */
export function toPlainLyricsData(project: PlainLyricsProject, opts?: { includeWords?: boolean }): LyricsData {
	const includeWords = opts?.includeWords !== false;
	return {
		videoId: project.videoId,
		title: project.title,
		artist: project.artist,
		lines: project.lines.map((line) => {
			const out: LyricsLine = { timestamp: line.timestamp, text: line.text };
			if (typeof line.endTimestamp === 'number') out.endTimestamp = line.endTimestamp;
			const words = line.formatProps?.words;
			if (includeWords && words && words.length > 0) {
				const isBackground = line.formatProps?.isBackground === true;
				out.words = words.map((w) => ({
					text: w.text,
					startMs: w.startMs,
					...(typeof w.endMs === 'number' ? { endMs: w.endMs } : {}),
					...(isBackground ? { bg: true } : {})
				}));
			}
			return out;
		}),
		createdAt: project.createdAt,
		updatedAt: project.updatedAt
	};
}

/** Serializes one or more `LyricsData` entries. A single entry is written as a plain object (not wrapped in an array). */
export function serializeLyricSlideJson(items: LyricsData[]): string {
	const payload = items.length === 1 ? items[0] : items;
	return JSON.stringify(payload, null, 2) + '\n';
}
