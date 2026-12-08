/**
 * Lyrics data types.
 *
 * `LyricsLine` and `LyricsData` are kept field-for-field compatible with
 * shiki-01/lyricslide (src/lib/types/lyrics.ts), so a file exported here
 * loads there unchanged. Studio extensions (`WordTiming`, `LineFormatProps`,
 * `StudioLyricsLine`) preserve rich format properties (LRC/ELRC, VTT, ASS,
 * TTML, AI word timings) internally and are stripped when exporting plain
 * LyricSlide JSON.
 */

/** Word-level timing within a plain `LyricsLine`, compatible with shiki-01/lyricslide. */
export interface LyricsWord {
	text: string;
	startMs: number;
	endMs?: number;
	bg?: boolean;
}

/** A single lyrics line, compatible with shiki-01/lyricslide. */
export interface LyricsLine {
	timestamp: number; // ms
	text: string;
	endTimestamp?: number;
	words?: LyricsWord[];
}

/** A full lyrics file, compatible with shiki-01/lyricslide. */
export interface LyricsData {
	videoId: string;
	title: string;
	artist?: string;
	lines: LyricsLine[];
	createdAt: number;
	updatedAt: number;
}

/** Word/syllable-level timing within a line (ELRC, ASS \k, VTT, TTML, AI align). */
export interface WordTiming {
	text: string;
	startMs: number;
	endMs?: number;
	confidence?: number; // 0 - 1
}

export type HorizontalAlign = 'left' | 'center' | 'right';
export type VerticalAlign = 'top' | 'middle' | 'bottom';

export interface LineStyleOverride {
	color?: string;
	secondaryColor?: string;
	fontSize?: number;
}

/** Format-specific per-line properties preserved across Studio and rich formats. */
export interface LineFormatProps {
	align?: HorizontalAlign;
	verticalAlign?: VerticalAlign;
	speaker?: string;
	isBackground?: boolean;
	words?: WordTiming[];
	style?: LineStyleOverride;
}

/** A lyrics line enriched with Studio-only editing metadata. */
export interface StudioLyricsLine extends LyricsLine {
	id: string;
	confidence?: number; // 0 - 1 (AI alignment line average)
	formatProps?: LineFormatProps;
}

/** BPM grid settings (optional visual guide / weak snap, off by default). */
export interface BpmGridSettings {
	enabled: boolean;
	snapEnabled: boolean;
	bpm: number;
	offsetMs: number;
	beatsPerBar: number;
	subdivision: 1 | 2 | 4; // 1=1/4 note, 2=1/8 note, 4=1/16 note
}

/** Studio project stored in IndexedDB. */
export interface StudioProject {
	id: string;
	videoId: string;
	title: string;
	artist?: string;
	album?: string;
	lines: StudioLyricsLine[];
	audioFileName?: string;
	audioMimeType?: string;
	audioSizeBytes?: number;
	durationMs?: number;
	bpmGrid?: BpmGridSettings;
	createdAt: number;
	updatedAt: number;
}
