import { describe, expect, it } from 'vitest';
import { extractVideoId, extractVideoIdOrRaw } from './youtube';

describe('extractVideoId', () => {
	it('extracts from watch?v= URLs', () => {
		expect(extractVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
	});

	it('extracts from YouTube Music URLs (including share/list params and mobile)', () => {
		expect(extractVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
		expect(
			extractVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVMdQw4w9WgXcQ&si=abc123')
		).toBe('dQw4w9WgXcQ');
		expect(extractVideoId('music.youtube.com/watch?v=dQw4w9WgXcQ&feature=share')).toBe(
			'dQw4w9WgXcQ'
		);
		expect(extractVideoId('https://m.music.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
	});

	it('extracts from youtube-nocookie.com embed URLs', () => {
		expect(extractVideoId('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
	});

	it('extracts from youtu.be short links', () => {
		expect(extractVideoId('https://youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
	});

	it('extracts from /shorts/ URLs', () => {
		expect(extractVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
	});

	it('extracts from /embed/ URLs', () => {
		expect(extractVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
	});

	it('extracts from /live/ URLs', () => {
		expect(extractVideoId('https://www.youtube.com/live/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
	});

	it('accepts a bare 11-char videoId', () => {
		expect(extractVideoId('dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
	});

	it('returns null for an invalid URL', () => {
		expect(extractVideoId('https://example.com/not-youtube')).toBeNull();
	});

	it('returns null for garbage input', () => {
		expect(extractVideoId('not a url at all')).toBeNull();
		expect(extractVideoId('')).toBeNull();
	});
});

describe('extractVideoIdOrRaw', () => {
	it('falls back to the trimmed input when extraction fails', () => {
		expect(extractVideoIdOrRaw('  some-custom-id  ')).toBe('some-custom-id');
	});

	it('still extracts a real id when possible', () => {
		expect(extractVideoIdOrRaw('https://youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
	});
});
