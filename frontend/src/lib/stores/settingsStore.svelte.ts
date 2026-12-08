/**
 * Svelte 5 runes store for LyricSlide-compatible preview settings (`SettingsData`),
 * local AI backend URL, and Studio extended preview mode.
 */

import { getMeta, saveMeta } from '$lib/storage/indexedDb';
import {
	DEFAULT_SETTINGS,
	clampFollowAnchor,
	clampFontScale,
	clampOverlayBgOpacity,
	clampOverlayWidth,
	normalizeHighlightStyle,
	normalizeWordSync,
	type DisplayMode,
	type SettingsData
} from '$lib/types/settings';

export const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8765';

const SETTINGS_META_KEY = 'lyricSlideSettings';
const STUDIO_PREFS_META_KEY = 'studioPreferences';

interface StudioPreferences {
	backendUrl: string;
	extendedPreview: boolean;
}

function normalizeDisplayMode(input: unknown): DisplayMode {
	if (input === 'plain' || input === 'karaoke' || input === 'all' || input === 'follow') {
		return input;
	}
	return DEFAULT_SETTINGS.displayMode;
}

function normalizeSettings(raw: Partial<SettingsData> | undefined): SettingsData {
	const src = raw ?? {};
	const overlayRight =
		typeof src.overlay?.right === 'number' && Number.isFinite(src.overlay.right)
			? Math.max(0, Math.round(src.overlay.right))
			: DEFAULT_SETTINGS.overlay.right;
	const overlayBottom =
		typeof src.overlay?.bottom === 'number' && Number.isFinite(src.overlay.bottom)
			? Math.max(0, Math.round(src.overlay.bottom))
			: DEFAULT_SETTINGS.overlay.bottom;

	return {
		enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_SETTINGS.enabled,
		separateWindow:
			typeof src.separateWindow === 'boolean'
				? src.separateWindow
				: DEFAULT_SETTINGS.separateWindow,
		displayMode: normalizeDisplayMode(src.displayMode),
		fontScale: clampFontScale(src.fontScale ?? DEFAULT_SETTINGS.fontScale),
		followAnchor: clampFollowAnchor(src.followAnchor ?? DEFAULT_SETTINGS.followAnchor),
		overlay: { right: overlayRight, bottom: overlayBottom },
		overlayWidth: clampOverlayWidth(src.overlayWidth ?? DEFAULT_SETTINGS.overlayWidth),
		overlayBgOpacity: clampOverlayBgOpacity(
			src.overlayBgOpacity ?? DEFAULT_SETTINGS.overlayBgOpacity
		),
		highlightStyle: normalizeHighlightStyle(src.highlightStyle),
		wordSync: normalizeWordSync(src.wordSync)
	};
}

function normalizeBackendUrl(url: string): string {
	const trimmed = url.trim().replace(/\/+$/, '');
	return trimmed.length > 0 ? trimmed : DEFAULT_BACKEND_URL;
}

export class SettingsStore {
	settings = $state<SettingsData>(normalizeSettings(DEFAULT_SETTINGS));
	backendUrl = $state(DEFAULT_BACKEND_URL);
	extendedPreview = $state(false);
	loaded = $state(false);

	async load(): Promise<void> {
		const [savedSettings, savedPrefs] = await Promise.all([
			getMeta<Partial<SettingsData>>(SETTINGS_META_KEY),
			getMeta<Partial<StudioPreferences>>(STUDIO_PREFS_META_KEY)
		]);

		if (savedSettings) {
			this.settings = normalizeSettings(savedSettings);
		}
		if (savedPrefs) {
			if (typeof savedPrefs.backendUrl === 'string') {
				this.backendUrl = normalizeBackendUrl(savedPrefs.backendUrl);
			}
			if (typeof savedPrefs.extendedPreview === 'boolean') {
				this.extendedPreview = savedPrefs.extendedPreview;
			}
		}
		this.loaded = true;
	}

	updateSettings(patch: Partial<SettingsData>): void {
		this.settings = normalizeSettings({
			...this.settings,
			...patch,
			overlay: patch.overlay ? { ...this.settings.overlay, ...patch.overlay } : this.settings.overlay
		});
		void saveMeta(SETTINGS_META_KEY, this.exportLyricSlideSettings());
	}

	resetSettings(): void {
		this.settings = normalizeSettings(DEFAULT_SETTINGS);
		void saveMeta(SETTINGS_META_KEY, this.exportLyricSlideSettings());
	}

	setBackendUrl(url: string): void {
		this.backendUrl = normalizeBackendUrl(url);
		void this.persistStudioPrefs();
	}

	setExtendedPreview(enabled: boolean): void {
		this.extendedPreview = Boolean(enabled);
		void this.persistStudioPrefs();
	}

	/**
	 * Return a plain `SettingsData` object field-for-field compatible with `shiki-01/lyricslide`.
	 */
	exportLyricSlideSettings(): SettingsData {
		return {
			enabled: this.settings.enabled,
			separateWindow: this.settings.separateWindow,
			displayMode: this.settings.displayMode,
			fontScale: this.settings.fontScale,
			followAnchor: this.settings.followAnchor,
			overlay: {
				right: this.settings.overlay.right,
				bottom: this.settings.overlay.bottom
			},
			overlayWidth: this.settings.overlayWidth,
			overlayBgOpacity: this.settings.overlayBgOpacity,
			highlightStyle: this.settings.highlightStyle,
			wordSync: this.settings.wordSync
		};
	}

	private persistStudioPrefs(): Promise<void> {
		const prefs: StudioPreferences = {
			backendUrl: this.backendUrl,
			extendedPreview: this.extendedPreview
		};
		return saveMeta(STUDIO_PREFS_META_KEY, prefs);
	}
}

export const settingsStore = new SettingsStore();
