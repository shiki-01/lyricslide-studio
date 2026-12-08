import type { StudioLyricsLine, WordTiming } from '../types/lyrics';
import { generateLineId } from './id';

export interface ParsedLrcMeta {
	title?: string;
	artist?: string;
	album?: string;
	offsetMs?: number;
}

export interface ParsedLrc {
	meta: ParsedLrcMeta;
	lines: StudioLyricsLine[];
	/** True if any Enhanced LRC (`<mm:ss.xx>`) inline word tag was found. */
	enhanced: boolean;
}

const META_RE = /^\[([a-zA-Z]+)\s*:\s*(.*?)\s*\]$/;
const LEADING_TAG_RE = /^\[(\d+):(\d{2})(?:\.(\d{1,3}))?\]/;
const WORD_TAG_RE = /<(\d+):(\d{2})(?:\.(\d{1,3}))?>/g;

function tagToMs(mm: string, ss: string, frac?: string): number {
	const minutes = Number(mm);
	const seconds = Number(ss);
	const fracDigits = (frac ?? '0').padEnd(3, '0').slice(0, 3);
	const millis = Number(fracDigits);
	return minutes * 60_000 + seconds * 1_000 + millis;
}

/**
 * Parses standard LRC plus common extensions: `[ti:]`, `[ar:]`, `[al:]`, `[offset:]`,
 * multiple leading timestamps per line (`[00:10.00][00:30.00]text`), and Enhanced LRC
 * (ELRC) inline word tags (`<00:12.00>word`), which become `formatProps.words`.
 */
export function parseLrc(text: string): ParsedLrc {
	const meta: ParsedLrcMeta = {};
	const lines: StudioLyricsLine[] = [];
	let enhanced = false;

	const rawLines = String(text ?? '')
		.replace(/\r\n/g, '\n')
		.replace(/\r/g, '\n')
		.split('\n');

	// Metadata tags (`[offset:]` in particular) can appear anywhere in the file but
	// must be known before timestamps are shifted, so collect them in a first pass.
	for (const rawLine of rawLines) {
		const line = rawLine.trim();
		if (!line) continue;
		const metaMatch = META_RE.exec(line);
		if (!metaMatch || /^\d/.test(metaMatch[1])) continue;
		const key = metaMatch[1].toLowerCase();
		const value = metaMatch[2];
		if (key === 'ti') meta.title = value;
		else if (key === 'ar') meta.artist = value;
		else if (key === 'al') meta.album = value;
		else if (key === 'offset') {
			const n = Number(value.trim());
			if (Number.isFinite(n)) meta.offsetMs = Math.round(n);
		}
	}

	const offset = meta.offsetMs ?? 0;

	for (const rawLine of rawLines) {
		const line = rawLine.trimEnd();
		if (!line.trim()) continue;
		if (META_RE.test(line.trim()) && !/^\[\d/.test(line.trim())) continue;

		let rest = line;
		const timestamps: number[] = [];
		let m: RegExpExecArray | null;
		while ((m = LEADING_TAG_RE.exec(rest))) {
			timestamps.push(tagToMs(m[1], m[2], m[3]));
			rest = rest.slice(m[0].length);
		}
		if (timestamps.length === 0) continue;

		let words: WordTiming[] | undefined;
		let plainText = rest;

		WORD_TAG_RE.lastIndex = 0;
		const tagPositions: { startMs: number; index: number; length: number }[] = [];
		let wm: RegExpExecArray | null;
		while ((wm = WORD_TAG_RE.exec(rest))) {
			tagPositions.push({ startMs: tagToMs(wm[1], wm[2], wm[3]), index: wm.index, length: wm[0].length });
		}

		if (tagPositions.length > 0) {
			enhanced = true;
			words = [];
			if (tagPositions[0].index > 0) {
				words.push({ text: rest.slice(0, tagPositions[0].index), startMs: timestamps[0] });
			}
			for (let i = 0; i < tagPositions.length; i++) {
				const cur = tagPositions[i];
				const next = tagPositions[i + 1];
				const segStart = cur.index + cur.length;
				const segEnd = next ? next.index : rest.length;
				words.push({
					text: rest.slice(segStart, segEnd),
					startMs: cur.startMs,
					endMs: next ? next.startMs : undefined
				});
			}
			plainText = words.map((w) => w.text).join('');
		}

		const firstTimestamp = timestamps[0];
		for (const ts of timestamps) {
			const timestamp = Math.max(0, ts + offset);
			const shift = ts - firstTimestamp + offset;
			const shiftedWords =
				words && words.length
					? words.map((w) => ({
							...w,
							startMs: Math.max(0, w.startMs + shift),
							...(typeof w.endMs === 'number' ? { endMs: Math.max(0, w.endMs + shift) } : {})
						}))
					: undefined;
			lines.push({
				id: generateLineId(),
				timestamp,
				text: plainText,
				...(shiftedWords ? { formatProps: { words: shiftedWords } } : {})
			});
		}
	}

	return { meta, lines, enhanced };
}

export interface SerializeLrcArgs {
	title?: string;
	artist?: string;
	album?: string;
	lines: StudioLyricsLine[];
}

export interface SerializeLrcOptions {
	/** Emit Enhanced LRC inline word tags from `formatProps.words`. Default false. */
	enhanced?: boolean;
	/** Fractional digits for timestamps: 2 (centiseconds, LRC convention) or 3 (ms, round-trip friendly). Default 3. */
	digits?: 2 | 3;
}

function formatLrcTimestamp(ms: number, digits: 2 | 3): string {
	const safe = Math.max(0, Math.floor(ms));
	const minutes = Math.floor(safe / 60_000);
	const seconds = Math.floor((safe % 60_000) / 1_000);
	const millis = safe % 1_000;
	const frac = digits === 2 ? String(Math.floor(millis / 10)).padStart(2, '0') : String(millis).padStart(3, '0');
	return `${minutes}:${String(seconds).padStart(2, '0')}.${frac}`;
}

/** Serializes standard LRC (default) or Enhanced LRC (`opts.enhanced`). Minutes never roll over into hours. */
export function serializeLrc(args: SerializeLrcArgs, opts?: SerializeLrcOptions): string {
	const digits = opts?.digits ?? 3;
	const enhanced = opts?.enhanced ?? false;
	const out: string[] = [];

	if (args.title && args.title.trim()) out.push(`[ti:${args.title.trim()}]`);
	if (args.artist && args.artist.trim()) out.push(`[ar:${args.artist.trim()}]`);
	if (args.album && args.album.trim()) out.push(`[al:${args.album.trim()}]`);

	const lines = (args.lines ?? [])
		.filter((l) => l && Number.isFinite(Number(l.timestamp)))
		.map((l, index) => ({ l, index }))
		.sort((a, b) => a.l.timestamp - b.l.timestamp || a.index - b.index)
		.map((x) => x.l);

	for (const l of lines) {
		const tag = `[${formatLrcTimestamp(l.timestamp, digits)}]`;
		const words = enhanced ? l.formatProps?.words : undefined;
		if (words && words.length) {
			const body = words.map((w) => `<${formatLrcTimestamp(w.startMs, digits)}>${w.text}`).join('');
			out.push(`${tag}${body}`);
		} else {
			out.push(`${tag}${l.text ?? ''}`);
		}
	}

	return out.join('\n') + '\n';
}
