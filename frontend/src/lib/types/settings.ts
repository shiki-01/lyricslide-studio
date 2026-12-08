/**
 * Settings data types.
 *
 * `DisplayMode`, `HighlightStyle`, `OverlayPosition`, `SettingsData` and
 * `DEFAULT_SETTINGS` are kept compatible with shiki-01/lyricslide
 * (src/lib/storage/settings.ts), so a settings object produced here loads
 * there unchanged. The clamp helpers mirror that module's normalization
 * rules so Studio enforces the same valid ranges.
 */

export type DisplayMode = 'plain' | 'karaoke' | 'all' | 'follow';

export type HighlightStyle = 'bg' | 'bold';

export interface OverlayPosition {
	right: number; // px
	bottom: number; // px
}

export interface SettingsData {
	enabled: boolean;
	// Deprecated (kept for backward compatibility). Previously used to hide the in-YouTube overlay.
	separateWindow: boolean;
	displayMode: DisplayMode;
	fontScale: number; // 0.8 - 1.4
	followAnchor: number; // 0.1 - 0.9 (0=top, 1=bottom)
	overlay: OverlayPosition;
	overlayWidth: number; // px
	overlayBgOpacity: number; // 0 - 1
	highlightStyle: HighlightStyle;
	wordSync: boolean;
}

export const DEFAULT_SETTINGS: SettingsData = {
	enabled: true,
	separateWindow: false,
	displayMode: 'karaoke',
	fontScale: 1,
	followAnchor: 1 / 3,
	overlay: { right: 12, bottom: 12 },
	overlayWidth: 320,
	overlayBgOpacity: 1,
	highlightStyle: 'bg',
	wordSync: true
};

export function clampNumber(n: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, n));
}

export function clampFontScale(n: number): number {
	const value = Number.isFinite(n) ? n : DEFAULT_SETTINGS.fontScale;
	return clampNumber(value, 0.8, 1.4);
}

export function clampFollowAnchor(n: number): number {
	const value = Number.isFinite(n) ? n : DEFAULT_SETTINGS.followAnchor;
	return clampNumber(value, 0.1, 0.9);
}

export function clampOverlayWidth(n: number): number {
	const value = Number.isFinite(n) ? Math.round(n) : DEFAULT_SETTINGS.overlayWidth;
	return clampNumber(value, 240, 520);
}

export function clampOverlayBgOpacity(n: number): number {
	const value = Number.isFinite(n) ? n : DEFAULT_SETTINGS.overlayBgOpacity;
	return clampNumber(value, 0, 1);
}

export function normalizeHighlightStyle(input: unknown): HighlightStyle {
	return input === 'bold' ? 'bold' : 'bg';
}

export function normalizeWordSync(v: unknown): boolean {
	return v === false ? false : true;
}
