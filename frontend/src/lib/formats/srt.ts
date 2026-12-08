import type { StudioLyricsLine } from '../types/lyrics';
import { generateLineId } from './id';
import { formatMsToSrtTimestamp, parseSrtTimestampToMs } from './timestamp';

/** Parses SRT. Multi-line cue text is preserved with `\n`. Overlap/ordering issues are left for the validator. */
export function parseSrt(text: string): StudioLyricsLine[] {
	const s = String(text ?? '')
		.replace(/\r\n/g, '\n')
		.replace(/\r/g, '\n');
	const blocks = s.split(/\n\s*\n/);
	const out: StudioLyricsLine[] = [];

	for (const block of blocks) {
		const lines = block.split('\n').map((x) => x.trimEnd());
		const nonEmpty = lines.filter((x) => x.trim().length > 0);
		if (nonEmpty.length < 2) continue;

		let timingLineIndex = 0;
		if (/^\d+$/.test(nonEmpty[0].trim())) timingLineIndex = 1;
		if (timingLineIndex >= nonEmpty.length) continue;

		const timing = nonEmpty[timingLineIndex];
		const m = /^(.+?)\s*-->\s*(.+?)\s*$/.exec(timing);
		if (!m) continue;

		const startMs = parseSrtTimestampToMs(m[1]);
		const endMs = parseSrtTimestampToMs(m[2]);
		if (startMs === null || endMs === null) continue;

		const textLines = nonEmpty.slice(timingLineIndex + 1);
		const cueText = textLines.join('\n');
		if (!cueText.trim()) continue;

		out.push({ id: generateLineId(), timestamp: startMs, endTimestamp: endMs, text: cueText });
	}

	return out;
}

/** Serializes to SRT. Lines without `endTimestamp` default to a 1000ms duration (SRT requires an end time). */
export function serializeSrt(lines: StudioLyricsLine[]): string {
	const blocks = lines.map((l, i) => {
		const start = formatMsToSrtTimestamp(l.timestamp);
		const end = formatMsToSrtTimestamp(typeof l.endTimestamp === 'number' ? l.endTimestamp : l.timestamp + 1000);
		return `${i + 1}\n${start} --> ${end}\n${l.text}\n`;
	});
	return blocks.join('\n');
}
