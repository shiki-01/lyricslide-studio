import type { StudioLyricsLine } from '../types/lyrics';
import { generateLineId } from './id';
import { formatMsToTimestamp, parseTimestampToMs } from './timestamp';

/**
 * Parses a simple timeline bulk-import format, compatible with shiki-01/lyricslide's
 * `bulkImport.ts`: `01:23.456 lyric` or `01:23.456 - 01:25.000 lyric` per line.
 * Lines are returned in file order; sorting/overlap repair belongs to the validator.
 */
export function parseTimeline(text: string): StudioLyricsLine[] {
	const rows = String(text ?? '')
		.replace(/\r\n/g, '\n')
		.replace(/\r/g, '\n')
		.split('\n')
		.map((x) => x.trim())
		.filter((x) => x.length > 0);

	const out: StudioLyricsLine[] = [];
	for (const row of rows) {
		const rangeMatch = /^(\S+)\s*(?:-|–|—|~)\s*(\S+)\s+(.*)$/.exec(row);
		if (rangeMatch) {
			const startMs = parseTimestampToMs(rangeMatch[1]);
			const endMs = parseTimestampToMs(rangeMatch[2]);
			const t = rangeMatch[3].trim();
			if (startMs === null || !t) continue;
			out.push({
				id: generateLineId(),
				timestamp: startMs,
				text: t,
				...(endMs !== null ? { endTimestamp: endMs } : {})
			});
			continue;
		}
		const singleMatch = /^(\S+)\s+(.*)$/.exec(row);
		if (!singleMatch) continue;
		const startMs = parseTimestampToMs(singleMatch[1]);
		const t = singleMatch[2].trim();
		if (startMs === null || !t) continue;
		out.push({ id: generateLineId(), timestamp: startMs, text: t });
	}
	return out;
}

/** Serializes to the timeline bulk-import format: `M:SS.mmm[ - M:SS.mmm] text`. */
export function serializeTimeline(lines: StudioLyricsLine[]): string {
	return (
		lines
			.map((l) => {
				const start = formatMsToTimestamp(l.timestamp);
				if (typeof l.endTimestamp === 'number') {
					return `${start} - ${formatMsToTimestamp(l.endTimestamp)} ${l.text}`;
				}
				return `${start} ${l.text}`;
			})
			.join('\n') + '\n'
	);
}

/**
 * Parses timestamp-less plain lyrics: one line per non-empty row, placed at timestamp 0
 * as an unplaced placeholder list (the caller/UI is expected to time them manually).
 */
export function parsePlainLyrics(text: string): StudioLyricsLine[] {
	return String(text ?? '')
		.replace(/\r\n/g, '\n')
		.replace(/\r/g, '\n')
		.split('\n')
		.map((x) => x.trim())
		.filter((x) => x.length > 0)
		.map((t) => ({ id: generateLineId(), timestamp: 0, text: t }));
}

/** Serializes to plain lyrics text: one line of text per row, timing discarded. */
export function serializePlainLyrics(lines: StudioLyricsLine[]): string {
	return lines.map((l) => l.text).join('\n') + '\n';
}
