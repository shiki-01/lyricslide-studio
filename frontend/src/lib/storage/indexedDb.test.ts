import { beforeEach, describe, expect, it } from 'vitest';
import type { StudioProject } from '$lib/types/lyrics';
import { DEFAULT_SETTINGS, type SettingsData } from '$lib/types/settings';
import {
	clearAudioBlobs,
	createStudioStorage,
	deleteMeta,
	deleteProject,
	getAudioBlob,
	getMeta,
	getProject,
	getStorageUsageSummary,
	listProjects,
	saveAudioBlob,
	saveMeta,
	saveProject,
	setDefaultStudioStorage
} from './indexedDb';

function makeProject(id: string, title: string, updatedAt: number): StudioProject {
	return {
		id,
		videoId: `vid-${id}`,
		title,
		artist: 'Test Artist',
		lines: [
			{ id: `${id}-1`, timestamp: 1000, endTimestamp: 3000, text: 'First line' },
			{ id: `${id}-2`, timestamp: 4000, text: 'Second line' }
		],
		createdAt: updatedAt - 1000,
		updatedAt
	};
}

describe('indexedDb storage (in-memory fallback & API contract)', () => {
	beforeEach(() => {
		setDefaultStudioStorage(createStudioStorage({ useMemory: true }));
	});

	it('saves, loads, lists (sorted by updatedAt desc), and isolates mutations', async () => {
		const p1 = makeProject('p1', 'Older Song', 1000);
		const p2 = makeProject('p2', 'Newer Song', 5000);

		await saveProject(p1);
		await saveProject(p2);

		// Mutate local object after save -> stored copy should remain unchanged.
		p1.title = 'Mutated';
		p1.lines[0].text = 'Mutated text';

		const fetched = await getProject('p1');
		expect(fetched?.title).toBe('Older Song');
		expect(fetched?.lines[0].text).toBe('First line');

		const list = await listProjects();
		expect(list.map((p) => p.id)).toEqual(['p2', 'p1']);
	});

	it('saves and retrieves original and vocals audio blobs independently', async () => {
		const origBlob = new Blob(['original-audio-bytes'], { type: 'audio/mpeg' });
		const vocalsBlob = new Blob(['vocals-bytes'], { type: 'audio/wav' });

		await saveAudioBlob('p1', 'original', origBlob);
		await saveAudioBlob('p1', 'vocals', vocalsBlob);

		const loadedOrig = await getAudioBlob('p1', 'original');
		const loadedVocals = await getAudioBlob('p1', 'vocals');

		expect(loadedOrig?.size).toBe(origBlob.size);
		expect(loadedVocals?.size).toBe(vocalsBlob.size);
	});

	it('clears audio blobs while preserving project lyrics data', async () => {
		await saveProject(makeProject('p1', 'Keep Lyrics', 2000));
		await saveAudioBlob('p1', 'original', new Blob([new Uint8Array(1024)]));
		await saveAudioBlob('p1', 'vocals', new Blob([new Uint8Array(512)]));

		await clearAudioBlobs('p1');

		expect(await getAudioBlob('p1', 'original')).toBeUndefined();
		expect(await getAudioBlob('p1', 'vocals')).toBeUndefined();

		const project = await getProject('p1');
		expect(project?.title).toBe('Keep Lyrics');
		expect(project?.lines.length).toBe(2);
	});

	it('deletes both project and associated audio blobs on deleteProject', async () => {
		await saveProject(makeProject('p1', 'To Delete', 3000));
		await saveAudioBlob('p1', 'original', new Blob([new Uint8Array(256)]));

		await deleteProject('p1');

		expect(await getProject('p1')).toBeUndefined();
		expect(await getAudioBlob('p1', 'original')).toBeUndefined();
	});

	it('calculates per-project and total storage usage summary', async () => {
		await saveProject(makeProject('p1', 'Song One', 1000));
		await saveProject(makeProject('p2', 'Song Two', 2000));

		await saveAudioBlob('p1', 'original', new Blob([new Uint8Array(1000)]));
		await saveAudioBlob('p1', 'vocals', new Blob([new Uint8Array(500)]));
		await saveAudioBlob('p2', 'original', new Blob([new Uint8Array(2000)]));

		const summary = await getStorageUsageSummary();
		expect(summary.originalBytes).toBe(3000);
		expect(summary.vocalsBytes).toBe(500);
		expect(summary.totalBytes).toBe(3500);
		expect(summary.projects).toHaveLength(2);
		// Sorted descending by totalBytes
		expect(summary.projects[0]).toMatchObject({
			projectId: 'p2',
			title: 'Song Two',
			originalBytes: 2000,
			vocalsBytes: 0,
			totalBytes: 2000
		});
		expect(summary.projects[1]).toMatchObject({
			projectId: 'p1',
			title: 'Song One',
			originalBytes: 1000,
			vocalsBytes: 500,
			totalBytes: 1500
		});
	});

	it('persists and retrieves meta entries (lastProjectId, SettingsData)', async () => {
		await saveMeta('lastProjectId', 'p2');
		const customSettings: SettingsData = {
			...DEFAULT_SETTINGS,
			displayMode: 'follow',
			fontScale: 1.2
		};
		await saveMeta('lyricSlideSettings', customSettings);

		expect(await getMeta<string>('lastProjectId')).toBe('p2');
		expect(await getMeta<SettingsData>('lyricSlideSettings')).toEqual(customSettings);

		await deleteMeta('lastProjectId');
		expect(await getMeta<string>('lastProjectId')).toBeUndefined();
	});
});
