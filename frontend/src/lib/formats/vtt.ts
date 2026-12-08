import type { HorizontalAlign, LineFormatProps, StudioLyricsLine, WordTiming } from '../types/lyrics';
import { generateLineId } from './id';
import { formatMsToVttTimestamp, parseVttTimestampToMs } from './timestamp';

const INLINE_TAG_RE = /<(\d{1,2}:\d{2}(?::\d{2})?\.\d{1,3})>/g;

/**
 * Parses WebVTT. Cue settings `align:left|center|right|start|end` and `line:NN%` map
 * bidirectionally to `formatProps.align` / `verticalAlign`, and inline word timestamps
 * (`<HH:MM:SS.mmm>word`) map to `formatProps.words`.
 */
export function parseVtt(text: string): StudioLyricsLine[] {
	const s = String(text ?? '')
		.replace(/\r\n/g, '\n')
		.replace(/\r/g, '\n');
	const lines = s.split('\n');
	const out: StudioLyricsLine[] = [];

	let i = 0;
	if (lines[0]?.trim().startsWith('WEBVTT')) i++;

	while (i < lines.length) {
		const line = lines[i] ?? '';
		if (!line.trim()) {
			i++;
			continue;
		}
		const head = line.trim();
		if (head.startsWith('NOTE') || head.startsWith('STYLE') || head.startsWith('REGION')) {
			i++;
			while (i < lines.length && (lines[i]?.trim() ?? '') !== '') i++;
			continue;
		}

		let timingLine = line;
		if (!timingLine.includes('-->') && i + 1 < lines.length && (lines[i + 1] ?? '').includes('-->')) {
			i++;
			timingLine = lines[i] ?? '';
		}

		const m = /^(\S+)\s*-->\s*(\S+)(.*)$/.exec(timingLine.trim());
		if (!m) {
			i++;
			continue;
		}
		const startMs = parseVttTimestampToMs(m[1]);
		const endMs = parseVttTimestampToMs(m[2]);
		if (startMs === null || endMs === null) {
			i++;
			continue;
		}
		const settingsRaw = m[3] ?? '';

		i++;
		const textLines: string[] = [];
		while (i < lines.length) {
			const t = lines[i] ?? '';
			if (!t.trim()) break;
			textLines.push(t);
			i++;
		}
		i++;
		const rawText = textLines.join('\n');

		const formatProps: LineFormatProps = {};
		const alignMatch = /align:(left|center|right|start|end)/.exec(settingsRaw);
		if (alignMatch) {
			const a = alignMatch[1];
			formatProps.align = a === 'start' ? 'left' : a === 'end' ? 'right' : (a as HorizontalAlign);
		}
		const lineMatch = /line:(\d+(?:\.\d+)?)%/.exec(settingsRaw);
		if (lineMatch) {
			const pct = Number(lineMatch[1]);
			formatProps.verticalAlign = pct < 33 ? 'top' : pct > 66 ? 'bottom' : 'middle';
		}

		let words: WordTiming[] | undefined;
		let plainText = rawText;
		INLINE_TAG_RE.lastIndex = 0;
		const positions: { startMs: number; index: number; length: number }[] = [];
		let tm: RegExpExecArray | null;
		while ((tm = INLINE_TAG_RE.exec(rawText))) {
			const ms = parseVttTimestampToMs(tm[1]);
			if (ms === null) continue;
			positions.push({ startMs: ms, index: tm.index, length: tm[0].length });
		}
		if (positions.length > 0) {
			const segs: WordTiming[] = [];
			if (positions[0].index > 0) {
				segs.push({ text: rawText.slice(0, positions[0].index), startMs });
			}
			for (let k = 0; k < positions.length; k++) {
				const cur = positions[k];
				const next = positions[k + 1];
				const segStart = cur.index + cur.length;
				const segEnd = next ? next.index : rawText.length;
				segs.push({
					text: rawText.slice(segStart, segEnd),
					startMs: cur.startMs,
					endMs: next ? next.startMs : endMs
				});
			}
			words = segs;
			plainText = segs.map((w) => w.text).join('');
		}
		if (words) formatProps.words = words;

		out.push({
			id: generateLineId(),
			timestamp: startMs,
			endTimestamp: endMs,
			text: plainText,
			...(Object.keys(formatProps).length ? { formatProps } : {})
		});
	}

	return out;
}

/** Serializes to WebVTT, emitting cue settings and inline word timestamps from `formatProps`. */
export function serializeVtt(lines: StudioLyricsLine[]): string {
	const cues = lines.map((l) => {
		const start = formatMsToVttTimestamp(l.timestamp);
		const end = formatMsToVttTimestamp(typeof l.endTimestamp === 'number' ? l.endTimestamp : l.timestamp + 1000);

		const settings: string[] = [];
		if (l.formatProps?.align) settings.push(`align:${l.formatProps.align}`);
		if (l.formatProps?.verticalAlign) {
			const pct = l.formatProps.verticalAlign === 'top' ? 10 : l.formatProps.verticalAlign === 'bottom' ? 90 : 50;
			settings.push(`line:${pct}%`);
		}
		const settingsStr = settings.length ? ` ${settings.join(' ')}` : '';

		const words = l.formatProps?.words;
		const text =
			words && words.length
				? words.map((w) => `<${formatMsToVttTimestamp(w.startMs)}>${w.text}`).join('')
				: l.text ?? '';

		return `${start} --> ${end}${settingsStr}\n${text}`;
	});

	return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}
