/**
 * Minimal, dependency-free XML parser used by `ttml.ts`.
 *
 * Written in pure TypeScript (no DOMParser) so TTML import/export works
 * identically in Node/Vitest and in the browser. It covers what TTML needs:
 * namespaced tags/attributes (matched by local name), self-closing tags,
 * text content, and entity decoding. It is not a conformant XML parser
 * (no DTD/external-entity support), which is intentional for this use case.
 */

export interface XmlElement {
	tag: string;
	attrs: Record<string, string>;
	children: XmlNode[];
}

export type XmlNode = XmlElement | { text: string };

function isElement(node: XmlNode): node is XmlElement {
	return 'tag' in node;
}

function decodeXmlEntities(value: string): string {
	return value
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
		.replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
		.replace(/&amp;/g, '&');
}

export function escapeXml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

export function localName(qualifiedName: string): string {
	return qualifiedName.includes(':') ? (qualifiedName.split(':').pop() as string) : qualifiedName;
}

export function parseXml(source: string): XmlElement {
	const cleaned = String(source ?? '')
		.replace(/<\?xml[\s\S]*?\?>/g, '')
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<!DOCTYPE[\s\S]*?>/g, '');

	let i = 0;
	const len = cleaned.length;

	function skipWhitespace() {
		while (i < len && /\s/.test(cleaned[i])) i++;
	}

	function parseAttrs(): Record<string, string> {
		const attrs: Record<string, string> = {};
		while (true) {
			skipWhitespace();
			const m = /^[a-zA-Z_:][-a-zA-Z0-9_:.]*/.exec(cleaned.slice(i));
			if (!m) break;
			const name = m[0];
			i += name.length;
			skipWhitespace();
			if (cleaned[i] !== '=') {
				attrs[name] = '';
				continue;
			}
			i++;
			skipWhitespace();
			const quote = cleaned[i];
			if (quote !== '"' && quote !== "'") break;
			i++;
			const end = cleaned.indexOf(quote, i);
			const raw = end === -1 ? cleaned.slice(i) : cleaned.slice(i, end);
			attrs[name] = decodeXmlEntities(raw);
			i = end === -1 ? len : end + 1;
		}
		return attrs;
	}

	function parseElement(): XmlElement | null {
		if (cleaned[i] !== '<') return null;
		i++;
		const nameMatch = /^[a-zA-Z_:][-a-zA-Z0-9_:.]*/.exec(cleaned.slice(i));
		if (!nameMatch) return null;
		const tag = nameMatch[0];
		i += tag.length;
		const attrs = parseAttrs();
		skipWhitespace();

		if (cleaned[i] === '/' && cleaned[i + 1] === '>') {
			i += 2;
			return { tag, attrs, children: [] };
		}
		if (cleaned[i] !== '>') {
			const next = cleaned.indexOf('>', i);
			i = next === -1 ? len : next + 1;
			return { tag, attrs, children: [] };
		}
		i++;

		const children: XmlNode[] = [];
		while (i < len) {
			if (cleaned[i] === '<') {
				if (cleaned[i + 1] === '/') {
					const closeMatch = /^<\/[a-zA-Z_:][-a-zA-Z0-9_:.]*\s*>/.exec(cleaned.slice(i));
					i += closeMatch ? closeMatch[0].length : 1;
					break;
				}
				const child = parseElement();
				if (child) children.push(child);
				continue;
			}
			const nextTag = cleaned.indexOf('<', i);
			const end = nextTag === -1 ? len : nextTag;
			const text = decodeXmlEntities(cleaned.slice(i, end));
			if (text.length) children.push({ text });
			i = end;
		}
		return { tag, attrs, children };
	}

	skipWhitespace();
	const root = parseElement();
	if (!root) throw new Error('Invalid XML: no root element found.');
	return root;
}

/** Finds every descendant element (including the node itself) whose local name matches. */
export function findAll(node: XmlElement, localTag: string): XmlElement[] {
	const out: XmlElement[] = [];
	function walk(n: XmlElement) {
		if (localName(n.tag) === localTag) out.push(n);
		for (const child of n.children) {
			if (isElement(child)) walk(child);
		}
	}
	walk(node);
	return out;
}

/** Direct element children only (not descendants), matched by local name. */
export function directChildren(node: XmlElement, localTag: string): XmlElement[] {
	return node.children.filter((c): c is XmlElement => isElement(c) && localName(c.tag) === localTag);
}

export function textContent(node: XmlElement): string {
	return node.children.map((c) => (isElement(c) ? textContent(c) : c.text)).join('');
}

/** Looks up an attribute by local name (ignoring any namespace prefix such as `ttm:` or `tts:`). */
export function getAttr(node: XmlElement, localAttrName: string): string | undefined {
	for (const [k, v] of Object.entries(node.attrs)) {
		if (localName(k) === localAttrName) return v;
	}
	return undefined;
}
