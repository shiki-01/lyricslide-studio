import { describe, expect, it } from 'vitest';
import {
	DEFAULT_SETTINGS,
	clampFollowAnchor,
	clampFontScale,
	clampOverlayBgOpacity,
	clampOverlayWidth,
	normalizeHighlightStyle,
	normalizeWordSync
} from './settings';

describe('DEFAULT_SETTINGS', () => {
	it('matches the shiki-01/lyricslide default shape', () => {
		expect(DEFAULT_SETTINGS.displayMode).toBe('karaoke');
		expect(DEFAULT_SETTINGS.highlightStyle).toBe('bg');
		expect(DEFAULT_SETTINGS.overlay).toEqual({ right: 12, bottom: 12 });
		expect(DEFAULT_SETTINGS.wordSync).toBe(true);
	});
});

describe('clampFontScale', () => {
	it('clamps below range', () => {
		expect(clampFontScale(0.1)).toBe(0.8);
	});

	it('clamps above range', () => {
		expect(clampFontScale(5)).toBe(1.4);
	});

	it('falls back to the default for non-finite input', () => {
		expect(clampFontScale(Number.NaN)).toBe(DEFAULT_SETTINGS.fontScale);
	});
});

describe('clampFollowAnchor', () => {
	it('clamps to the 0.1 - 0.9 range', () => {
		expect(clampFollowAnchor(-1)).toBe(0.1);
		expect(clampFollowAnchor(2)).toBe(0.9);
	});
});

describe('clampOverlayWidth', () => {
	it('rounds and clamps to 240 - 520', () => {
		expect(clampOverlayWidth(100)).toBe(240);
		expect(clampOverlayWidth(999)).toBe(520);
		expect(clampOverlayWidth(300.6)).toBe(301);
	});
});

describe('clampOverlayBgOpacity', () => {
	it('clamps to 0 - 1', () => {
		expect(clampOverlayBgOpacity(-0.5)).toBe(0);
		expect(clampOverlayBgOpacity(1.5)).toBe(1);
	});
});

describe('normalizeHighlightStyle', () => {
	it('accepts only "bold" as non-default', () => {
		expect(normalizeHighlightStyle('bold')).toBe('bold');
		expect(normalizeHighlightStyle('anything-else')).toBe('bg');
		expect(normalizeHighlightStyle(undefined)).toBe('bg');
	});
});

describe('normalizeWordSync', () => {
	it('is false only when explicitly false, defaulting to true otherwise', () => {
		expect(normalizeWordSync(false)).toBe(false);
		expect(normalizeWordSync(true)).toBe(true);
		expect(normalizeWordSync(undefined)).toBe(true);
		expect(normalizeWordSync('false')).toBe(true);
		expect(normalizeWordSync(0)).toBe(true);
	});
});
