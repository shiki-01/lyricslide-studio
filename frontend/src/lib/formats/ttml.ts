import type { HorizontalAlign, LineFormatProps, StudioLyricsLine, WordTiming } from '../types/lyrics';
import { generateLineId } from './id';
import { formatMsToTtmlTimestamp, parseTtmlTimestampToMs } from './timestamp';
import { directChildren, escapeXml, findAll, getAttr, localName, parseXml, textContent } from './xml';

export interface ParsedTtml {
	title?: string;
	lines: StudioLyricsLine[];
}

/**
 * Parses TTML / Apple Music-compatible TTML. `<p begin= end= ttm:agent= tts:textAlign=>`
 * maps to timing/speaker/align, child `<span begin= end=>` maps to `formatProps.words`,
 * and `ttm:role="x-bg"` maps to `formatProps.isBackground`.
 */
export function parseTtml(text: string): ParsedTtml {
	const root = parseXml(text);
	const titleEl = findAll(root, 'title')[0];
	const title = titleEl ? textContent(titleEl).trim() || undefined : undefined;

	const paragraphs = findAll(root, 'p');
	const lines: StudioLyricsLine[] = [];

	for (const p of paragraphs) {
		const beginRaw = getAttr(p, 'begin');
		if (!beginRaw) continue;
		const timestamp = parseTtmlTimestampToMs(beginRaw);
		if (timestamp === null) continue;

		const endRaw = getAttr(p, 'end');
		const endTimestamp = endRaw ? (parseTtmlTimestampToMs(endRaw) ?? undefined) : undefined;

		const agent = getAttr(p, 'agent');
		const textAlign = getAttr(p, 'textAlign');
		const role = getAttr(p, 'role');

		const spanChildren = directChildren(p, 'span');
		let words: WordTiming[] | undefined;
		let plainText: string;

		if (spanChildren.length) {
			const builtWords: WordTiming[] = [];
			let pendingSpace = false;

			for (const child of p.children) {
				if ('tag' in child) {
					const tag = localName(child.tag);
					if (tag === 'span') {
						const wBeginRaw = getAttr(child, 'begin');
						const wEndRaw = getAttr(child, 'end');
						const wStart = wBeginRaw ? parseTtmlTimestampToMs(wBeginRaw) : null;
						const spanText = textContent(child);
						if (
							pendingSpace &&
							spanText.length > 0 &&
							builtWords.length > 0 &&
							!/\s$/.test(builtWords[builtWords.length - 1].text) &&
							!/^\s/.test(spanText)
						) {
							builtWords[builtWords.length - 1].text += ' ';
						}
						if (spanText.length > 0) pendingSpace = false;
						builtWords.push({
							text: spanText,
							startMs: wStart ?? timestamp,
							endMs: wEndRaw ? (parseTtmlTimestampToMs(wEndRaw) ?? undefined) : undefined
						});
					} else if (tag === 'br') {
						if (builtWords.length > 0) {
							builtWords[builtWords.length - 1].text += '\n';
						}
						pendingSpace = false;
					}
					continue;
				}

				const normalized = child.text.replace(/\s+/g, ' ');
				const hasLeadingSpace = normalized.startsWith(' ');
				const hasTrailingSpace = normalized.endsWith(' ');
				const trimmed = normalized.trim();
				if (!trimmed) {
					if (builtWords.length > 0) pendingSpace = true;
					continue;
				}
				if (builtWords.length === 0) {
					builtWords.push({ text: trimmed, startMs: timestamp });
				} else {
					const prev = builtWords[builtWords.length - 1];
					if ((pendingSpace || hasLeadingSpace) && !/\s$/.test(prev.text)) {
						prev.text += ' ';
					}
					prev.text += trimmed;
				}
				pendingSpace = hasTrailingSpace;
			}

			words = builtWords;
			plainText = words.map((w) => w.text).join('');
		} else {
			plainText = textContent(p);
		}

		const formatProps: LineFormatProps = {};
		if (agent) formatProps.speaker = agent;
		if (textAlign === 'left' || textAlign === 'center' || textAlign === 'right') {
			formatProps.align = textAlign as HorizontalAlign;
		} else if (textAlign === 'start') {
			formatProps.align = 'left';
		} else if (textAlign === 'end') {
			formatProps.align = 'right';
		}
		if (role === 'x-bg') formatProps.isBackground = true;
		if (words) formatProps.words = words;

		lines.push({
			id: generateLineId(),
			timestamp,
			text: plainText,
			...(typeof endTimestamp === 'number' ? { endTimestamp } : {}),
			...(Object.keys(formatProps).length ? { formatProps } : {})
		});
	}

	return { title, lines };
}

export interface SerializeTtmlOptions {
	title?: string;
}

/** Serializes to TTML with `tts`/`ttm` namespaces declared on the root `<tt>` element. */
export function serializeTtml(lines: StudioLyricsLine[], opts?: SerializeTtmlOptions): string {
	const body = lines
		.map((l) => {
			const attrs: string[] = [`begin="${formatMsToTtmlTimestamp(l.timestamp)}"`];
			attrs.push(
				`end="${formatMsToTtmlTimestamp(typeof l.endTimestamp === 'number' ? l.endTimestamp : l.timestamp + 1000)}"`
			);
			if (l.formatProps?.speaker) attrs.push(`ttm:agent="${escapeXml(l.formatProps.speaker)}"`);
			if (l.formatProps?.align) attrs.push(`tts:textAlign="${l.formatProps.align}"`);
			if (l.formatProps?.isBackground) attrs.push(`ttm:role="x-bg"`);

			const words = l.formatProps?.words;
			const inner =
				words && words.length
					? words
							.map((w) => {
								const wAttrs = [`begin="${formatMsToTtmlTimestamp(w.startMs)}"`];
								if (typeof w.endMs === 'number') wAttrs.push(`end="${formatMsToTtmlTimestamp(w.endMs)}"`);
								return `<span ${wAttrs.join(' ')}>${escapeXml(w.text)}</span>`;
							})
							.join('')
					: escapeXml(l.text ?? '');

			return `      <p ${attrs.join(' ')}>${inner}</p>`;
		})
		.join('\n');

	const metadata = opts?.title ? `\n    <metadata><ttm:title>${escapeXml(opts.title)}</ttm:title></metadata>` : '';

	return (
		`<?xml version="1.0" encoding="UTF-8"?>\n` +
		`<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">\n` +
		`  <head>${metadata}\n  </head>\n` +
		`  <body>\n    <div>\n${body}\n    </div>\n  </body>\n` +
		`</tt>\n`
	);
}
