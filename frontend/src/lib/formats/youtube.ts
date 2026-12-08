/** YouTube video id extraction, shared by bulk import / project creation flows. */

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const ID_IN_PATH_KINDS = ['shorts', 'embed', 'live', 'v'];

/** Returns the 11-char videoId from a YouTube URL or a bare videoId, or null if it can't be found. */
export function extractVideoId(input: string): string | null {
	const raw = String(input ?? '').trim();
	if (!raw) return null;

	if (VIDEO_ID_RE.test(raw)) return raw;

	let url: URL;
	try {
		url = new URL(raw.includes('://') ? raw : `https://${raw}`);
	} catch {
		return null;
	}

	const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '');

	if (host === 'youtu.be') {
		const id = url.pathname.split('/').filter(Boolean)[0];
		return id && VIDEO_ID_RE.test(id) ? id : null;
	}

	if (
		host === 'youtube.com' ||
		host === 'music.youtube.com' ||
		host === 'youtube-nocookie.com'
	) {
		const v = url.searchParams.get('v');
		if (v && VIDEO_ID_RE.test(v)) return v;

		const segs = url.pathname.split('/').filter(Boolean);
		for (let i = 0; i < segs.length - 1; i++) {
			if (ID_IN_PATH_KINDS.includes(segs[i]) && VIDEO_ID_RE.test(segs[i + 1])) {
				return segs[i + 1];
			}
		}
		return null;
	}

	return null;
}

/** Same as `extractVideoId`, but falls back to the trimmed input when nothing could be extracted. */
export function extractVideoIdOrRaw(input: string): string {
	const id = extractVideoId(input);
	return id ?? String(input ?? '').trim();
}
