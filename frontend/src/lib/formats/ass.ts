import type { HorizontalAlign, LineFormatProps, StudioLyricsLine, VerticalAlign, WordTiming } from '../types/lyrics';
import { generateLineId } from './id';
import { formatMsToAssTimestamp, parseAssTimestampToMs } from './timestamp';

// Numpad alignment (\anN): 1-3 bottom row, 4-6 middle row, 7-9 top row; left/center/right within each.
const AN_TO_ALIGN: Record<string, { align: HorizontalAlign; verticalAlign: VerticalAlign }> = {
	'1': { align: 'left', verticalAlign: 'bottom' },
	'2': { align: 'center', verticalAlign: 'bottom' },
	'3': { align: 'right', verticalAlign: 'bottom' },
	'4': { align: 'left', verticalAlign: 'middle' },
	'5': { align: 'center', verticalAlign: 'middle' },
	'6': { align: 'right', verticalAlign: 'middle' },
	'7': { align: 'left', verticalAlign: 'top' },
	'8': { align: 'center', verticalAlign: 'top' },
	'9': { align: 'right', verticalAlign: 'top' }
};

function alignToAn(align?: HorizontalAlign, verticalAlign?: VerticalAlign): string | undefined {
	if (!align && !verticalAlign) return undefined;
	const row = verticalAlign === 'top' ? '7' : verticalAlign === 'middle' ? '4' : '1';
	const col = align === 'left' ? 0 : align === 'right' ? 2 : 1;
	return String(Number(row) + col);
}

interface ParsedAssText {
	text: string;
	words?: WordTiming[];
	align?: HorizontalAlign;
	verticalAlign?: VerticalAlign;
}

/** Parses ASS override blocks (`{...}`) and plain-text runs into line text + karaoke word timings. */
function parseAssText(raw: string, startMs: number): ParsedAssText {
	const tokens = raw.split(/(\{[^}]*\})/g);
	let cursor = startMs;
	let pendingDurationMs: number | null = null;
	const words: WordTiming[] = [];
	const textParts: string[] = [];
	let align: HorizontalAlign | undefined;
	let verticalAlign: VerticalAlign | undefined;
	let sawKaraoke = false;

	for (const token of tokens) {
		if (!token) continue;
		if (token.startsWith('{') && token.endsWith('}')) {
			const anMatch = /\\an(\d)/.exec(token);
			if (anMatch) {
				const mapped = AN_TO_ALIGN[anMatch[1]];
				if (mapped) {
					align = mapped.align;
					verticalAlign = mapped.verticalAlign;
				}
			}
			const kMatch = /\\(?:k[fo]?|K)(\d+)/.exec(token);
			if (kMatch) {
				if (pendingDurationMs !== null) {
					cursor += pendingDurationMs;
				}
				sawKaraoke = true;
				pendingDurationMs = Number(kMatch[1]) * 10;
			}
			continue;
		}
		const plain = token.replace(/\\N/g, '\n');
		textParts.push(plain);
		if (pendingDurationMs !== null) {
			words.push({ text: plain, startMs: cursor, endMs: cursor + pendingDurationMs });
			cursor += pendingDurationMs;
			pendingDurationMs = null;
		} else {
			// Text without a karaoke duration tag (either before the first karaoke tag or
			// trailing after karaoke tags): record as a zero-duration word at the current cursor.
			// Discarded unless sawKaraoke is true.
			words.push({ text: plain, startMs: cursor, endMs: cursor });
		}
	}

	return {
		text: textParts.join(''),
		words: sawKaraoke ? words : undefined,
		align,
		verticalAlign
	};
}

export interface ParsedAss {
	title?: string;
	lines: StudioLyricsLine[];
}

/** Parses the `[Events]` `Dialogue:` lines of an ASS/SSA file. Non-Events sections are read for metadata only. */
export function parseAss(text: string): ParsedAss {
	const s = String(text ?? '')
		.replace(/\r\n/g, '\n')
		.replace(/\r/g, '\n');
	const rawLines = s.split('\n');

	let title: string | undefined;
	let section = '';
	let eventsFormat: string[] = [];
	const lines: StudioLyricsLine[] = [];

	for (const rawLine of rawLines) {
		const line = rawLine.trim();
		if (!line) continue;

		const sectionMatch = /^\[(.+)\]$/.exec(line);
		if (sectionMatch) {
			section = sectionMatch[1].toLowerCase();
			continue;
		}

		if (section === 'script info') {
			const m = /^Title\s*:\s*(.*)$/i.exec(line);
			if (m && m[1].trim()) title = m[1].trim();
			continue;
		}

		if (section !== 'events') continue;

		if (/^Format\s*:/i.test(line)) {
			eventsFormat = line
				.slice(line.indexOf(':') + 1)
				.split(',')
				.map((x) => x.trim().toLowerCase());
			continue;
		}

		if (!/^Dialogue\s*:/i.test(line)) continue;
		if (!eventsFormat.length) continue;

		const rest = line.slice(line.indexOf(':') + 1);
		const fields = rest.split(',');
		const textFieldIndex = eventsFormat.length - 1;
		if (fields.length < eventsFormat.length) continue;
		// The Text field is the last one and may itself contain commas: everything from
		// the (N-1)th comma onward belongs to it.
		const head = fields.slice(0, textFieldIndex);
		const textRaw = fields.slice(textFieldIndex).join(',');

		const startIdx = eventsFormat.indexOf('start');
		const endIdx = eventsFormat.indexOf('end');
		const styleIdx = eventsFormat.indexOf('style');
		if (startIdx === -1 || startIdx >= head.length) continue;

		const startMs = parseAssTimestampToMs(head[startIdx].trim());
		if (startMs === null) continue;
		const endMs = endIdx !== -1 && endIdx < head.length ? parseAssTimestampToMs(head[endIdx].trim()) : null;
		const style = styleIdx !== -1 && styleIdx < head.length ? head[styleIdx].trim() : undefined;

		const parsed = parseAssText(textRaw, startMs);
		const formatProps: LineFormatProps = {};
		if (style && style !== 'Default') formatProps.speaker = style;
		if (parsed.align) formatProps.align = parsed.align;
		if (parsed.verticalAlign) formatProps.verticalAlign = parsed.verticalAlign;
		if (parsed.words) formatProps.words = parsed.words;

		lines.push({
			id: generateLineId(),
			timestamp: startMs,
			text: parsed.text,
			...(typeof endMs === 'number' ? { endTimestamp: endMs } : {}),
			...(Object.keys(formatProps).length ? { formatProps } : {})
		});
	}

	return { title, lines };
}

export interface SerializeAssOptions {
	title?: string;
}

function assEscapeText(text: string): string {
	return text.replace(/\n/g, '\\N');
}

function sanitizeAssStyleName(raw?: string): string {
	if (!raw) return 'Default';
	const cleaned = raw.replace(/[,\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
	return cleaned || 'Default';
}

const DEFAULT_LAST_WORD_DURATION_MS = 300;

/** Serializes to ASS/SSA, generating a minimal `[Script Info]`/`[V4+ Styles]` header and one Style per speaker used. */
export function serializeAss(lines: StudioLyricsLine[], opts?: SerializeAssOptions): string {
	const speakers = Array.from(
		new Set(
			lines
				.map((l) => sanitizeAssStyleName(l.formatProps?.speaker))
				.filter((name) => name !== 'Default')
		)
	);
	const styleLines = [
		'Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,10,10,10,1',
		...speakers.map(
			(name) =>
				`Style: ${name},Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,10,10,10,1`
		)
	].join('\n');

	const dialogueLines = lines.map((l) => {
		const start = formatMsToAssTimestamp(l.timestamp);
		const end = formatMsToAssTimestamp(typeof l.endTimestamp === 'number' ? l.endTimestamp : l.timestamp + 1000);
		const style = sanitizeAssStyleName(l.formatProps?.speaker);

		const anTag = alignToAn(l.formatProps?.align, l.formatProps?.verticalAlign);
		const anPrefix = anTag ? `{\\an${anTag}}` : '';

		const words = l.formatProps?.words;
		let text: string;
		if (words && words.length) {
			text =
				anPrefix +
				words
					.map((w, idx) => {
						const nextWord = words[idx + 1];
						const fallbackEnd = nextWord
							? nextWord.startMs
							: typeof l.endTimestamp === 'number' && Number.isFinite(l.endTimestamp)
								? l.endTimestamp
								: w.startMs + DEFAULT_LAST_WORD_DURATION_MS;
						const wordEnd = typeof w.endMs === 'number' && Number.isFinite(w.endMs) ? w.endMs : fallbackEnd;
						const durationCs = Math.max(0, Math.round((wordEnd - w.startMs) / 10));
						return `{\\k${durationCs}}${assEscapeText(w.text)}`;
					})
					.join('');
		} else {
			text = anPrefix + assEscapeText(l.text ?? '');
		}

		return `Dialogue: 0,${start},${end},${style},,0,0,0,,${text}`;
	});

	return (
		`[Script Info]\n` +
		`Title: ${opts?.title ?? ''}\n` +
		`ScriptType: v4.00+\n\n` +
		`[V4+ Styles]\n` +
		`Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n` +
		`${styleLines}\n\n` +
		`[Events]\n` +
		`Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n` +
		`${dialogueLines.join('\n')}\n`
	);
}
