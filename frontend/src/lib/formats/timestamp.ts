/**
 * Timestamp parsing/formatting shared by every format module.
 *
 * `formatMsToTimestamp` / `parseTimestampToMs` are kept byte-for-byte
 * compatible with shiki-01/lyricslide's `src/lib/utils/timestamp.ts`:
 * minutes never roll over into an hours field, even past 60 minutes
 * (e.g. 75:23.456), and seconds overflow (e.g. "0:70") is accepted.
 */

/** Compatible with shiki-01/lyricslide: `M:SS.mmm`, minutes uncapped. */
export function formatMsToTimestamp(ms: number): string {
	const safe = Math.max(0, Math.floor(ms));
	const minutes = Math.floor(safe / 60_000);
	const seconds = Math.floor((safe % 60_000) / 1_000);
	const millis = safe % 1_000;
	return `${minutes}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

/** Compatible with shiki-01/lyricslide: accepts MM:SS, MM:SS.mmm, H:MM:SS(.mmm), comma decimals, seconds overflow. */
export function parseTimestampToMs(input: string): number | null {
	const raw = String(input ?? '').trim();
	if (!raw) return null;

	const value = raw.replace(',', '.');

	function parseSecPart(seg: string): { sec: number; ms: number } | null {
		const m = /^(\d+)(?:\.(\d*))?$/.exec(seg);
		if (!m) return null;
		const sec = Number(m[1]);
		if (!Number.isFinite(sec) || sec < 0) return null;
		const fracRaw = m[2];
		if (typeof fracRaw === 'undefined') return { sec, ms: 0 };
		const frac = String(fracRaw).slice(0, 3);
		const ms = Number((frac.length ? frac : '0').padEnd(3, '0'));
		if (!Number.isFinite(ms) || ms < 0 || ms >= 1000) return null;
		return { sec, ms };
	}

	if (!value.includes(':')) {
		const parsed = parseSecPart(value);
		if (!parsed) return null;
		const total = parsed.sec * 1000 + parsed.ms;
		return Number.isFinite(total) && total >= 0 ? total : null;
	}

	const parts = value.split(':');
	if (parts.length !== 2 && parts.length !== 3) return null;

	const last = parts[parts.length - 1];
	const secPart = parseSecPart(last);
	if (!secPart) return null;

	const minsRaw = parts[parts.length - 2];
	if (!/^\d+$/.test(minsRaw)) return null;
	const minutes = Number(minsRaw);
	if (!Number.isFinite(minutes) || minutes < 0) return null;

	let hours = 0;
	if (parts.length === 3) {
		const hoursRaw = parts[0];
		if (!/^\d+$/.test(hoursRaw)) return null;
		hours = Number(hoursRaw);
		if (!Number.isFinite(hours) || hours < 0) return null;
	}

	const totalSec = hours * 3600 + minutes * 60 + secPart.sec;
	const totalMs = totalSec * 1000 + secPart.ms;
	return Number.isFinite(totalMs) && totalMs >= 0 ? totalMs : null;
}

function splitHms(ms: number): { hours: number; minutes: number; seconds: number; millis: number } {
	const safe = Math.max(0, Math.floor(ms));
	const hours = Math.floor(safe / 3_600_000);
	const minutes = Math.floor((safe % 3_600_000) / 60_000);
	const seconds = Math.floor((safe % 60_000) / 1_000);
	const millis = safe % 1_000;
	return { hours, minutes, seconds, millis };
}

function hmsToMs(hh: string, mm: string, ss: string, fracRaw: string): number | null {
	const hours = Number(hh);
	const minutes = Number(mm);
	const seconds = Number(ss);
	const frac = fracRaw.padEnd(3, '0').slice(0, 3);
	const millis = Number(frac);
	if (![hours, minutes, seconds, millis].every((n) => Number.isFinite(n))) return null;
	if (hours < 0 || minutes < 0 || minutes >= 60 || seconds < 0 || seconds >= 60 || millis < 0 || millis >= 1000) {
		return null;
	}
	return hours * 3_600_000 + minutes * 60_000 + seconds * 1_000 + millis;
}

/** SRT: `HH:MM:SS,mmm`. */
export function formatMsToSrtTimestamp(ms: number): string {
	const { hours, minutes, seconds, millis } = splitHms(ms);
	return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export function parseSrtTimestampToMs(input: string): number | null {
	const m = /^(\d+):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(String(input ?? '').trim());
	if (!m) return null;
	return hmsToMs(m[1], m[2], m[3], m[4]);
}

/** WebVTT: `HH:MM:SS.mmm` (hours required by spec, but MM:SS.mmm is accepted on parse). */
export function formatMsToVttTimestamp(ms: number): string {
	const { hours, minutes, seconds, millis } = splitHms(ms);
	return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export function parseVttTimestampToMs(input: string): number | null {
	const v = String(input ?? '').trim();
	let m = /^(\d+):(\d{2}):(\d{2})\.(\d{1,3})$/.exec(v);
	if (m) return hmsToMs(m[1], m[2], m[3], m[4]);
	m = /^(\d+):(\d{2})\.(\d{1,3})$/.exec(v);
	if (m) return hmsToMs('0', m[1], m[2], m[3]);
	return null;
}

/** ASS/SSA: `H:MM:SS.cc` where `cc` is centiseconds (10ms units), hours unpadded. */
export function formatMsToAssTimestamp(ms: number): string {
	const { hours, minutes, seconds, millis } = splitHms(ms);
	const centis = Math.floor(millis / 10);
	return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

export function parseAssTimestampToMs(input: string): number | null {
	const m = /^(\d+):(\d{2}):(\d{2})\.(\d{2})$/.exec(String(input ?? '').trim());
	if (!m) return null;
	const hours = Number(m[1]);
	const minutes = Number(m[2]);
	const seconds = Number(m[3]);
	const centis = Number(m[4]);
	if (![hours, minutes, seconds, centis].every((n) => Number.isFinite(n))) return null;
	if (minutes >= 60 || seconds >= 60) return null;
	return hours * 3_600_000 + minutes * 60_000 + seconds * 1_000 + centis * 10;
}

/** TTML clock-time form: `HH:MM:SS.mmm` (also accepts `12.345s` / `12345ms` on parse). */
export function formatMsToTtmlTimestamp(ms: number): string {
	return formatMsToVttTimestamp(ms);
}

export function parseTtmlTimestampToMs(input: string): number | null {
	const v = String(input ?? '').trim();
	let m = /^(\d+)ms$/.exec(v);
	if (m) return Number(m[1]);
	m = /^(\d*\.?\d+)s$/.exec(v);
	if (m) return Math.round(Number(m[1]) * 1000);
	m = /^(\d+):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(v);
	if (m) return hmsToMs(m[1], m[2], m[3], m[4] ?? '0');
	return null;
}
