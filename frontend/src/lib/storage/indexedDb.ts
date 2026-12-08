/**
 * IndexedDB persistence layer for LyricSlide Studio projects, audio blobs, and metadata.
 *
 * Uses `idb` against database `'lyricslide-studio'` (v1) with three object stores:
 * - `projects` (keyPath: `'id'`)
 * - `audioBlobs` (keyPath: `'projectId'`)
 * - `meta` (keyPath: `'key'`)
 *
 * Automatically falls back to an isolated in-memory store when `indexedDB` is unavailable
 * (e.g., SSR or unit-test environments without a browser IDB implementation).
 */

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { StudioProject } from '$lib/types/lyrics';

export const DB_NAME = 'lyricslide-studio';
export const DB_VERSION = 1;

export type AudioBlobKind = 'original' | 'vocals';

export interface AudioBlobRecord {
	projectId: string;
	original?: Blob;
	vocals?: Blob;
	updatedAt: number;
}

export interface MetaRecord {
	key: string;
	value: unknown;
	updatedAt: number;
}

export interface ProjectStorageUsage {
	projectId: string;
	title?: string;
	originalBytes: number;
	vocalsBytes: number;
	totalBytes: number;
	updatedAt: number;
}

export interface StorageUsageSummary {
	totalBytes: number;
	originalBytes: number;
	vocalsBytes: number;
	projects: ProjectStorageUsage[];
}

interface StudioDBSchema extends DBSchema {
	projects: {
		key: string;
		value: StudioProject;
	};
	audioBlobs: {
		key: string;
		value: AudioBlobRecord;
	};
	meta: {
		key: string;
		value: MetaRecord;
	};
}

export interface StudioStorage {
	listProjects(): Promise<StudioProject[]>;
	getProject(id: string): Promise<StudioProject | undefined>;
	saveProject(project: StudioProject): Promise<void>;
	deleteProject(id: string): Promise<void>;
	saveAudioBlob(projectId: string, kind: AudioBlobKind, blob: Blob): Promise<void>;
	getAudioBlob(projectId: string, kind: AudioBlobKind): Promise<Blob | undefined>;
	clearAudioBlobs(projectId: string): Promise<void>;
	getStorageUsageSummary(): Promise<StorageUsageSummary>;
	saveMeta<T = unknown>(key: string, value: T): Promise<void>;
	getMeta<T = unknown>(key: string): Promise<T | undefined>;
	deleteMeta(key: string): Promise<void>;
}

/**
 * Strip Svelte 5 reactive proxies and clone plain JSON-like structures so
 * IndexedDB structured cloning never throws `DataCloneError`.
 * Preserves `Blob` and `Date` instances intact.
 */
function toPlainClone<T>(value: T): T {
	if (value === null || typeof value !== 'object') {
		return value;
	}
	if (typeof Blob !== 'undefined' && value instanceof Blob) {
		return value;
	}
	if (value instanceof Date) {
		return new Date(value.getTime()) as unknown as T;
	}
	if (Array.isArray(value)) {
		return value.map((item) => toPlainClone(item)) as unknown as T;
	}
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(value as Record<string, unknown>)) {
		const v = (value as Record<string, unknown>)[key];
		if (v !== undefined) {
			out[key] = toPlainClone(v);
		}
	}
	return out as T;
}

function buildStorageUsageSummary(
	projects: StudioProject[],
	audioRecords: AudioBlobRecord[]
): StorageUsageSummary {
	const titleById = new Map<string, string>();
	for (const project of projects) {
		titleById.set(project.id, project.title);
	}

	let totalBytes = 0;
	let originalBytes = 0;
	let vocalsBytes = 0;

	const projectUsages: ProjectStorageUsage[] = audioRecords.map((rec) => {
		const orig = rec.original?.size ?? 0;
		const voc = rec.vocals?.size ?? 0;
		const sum = orig + voc;
		originalBytes += orig;
		vocalsBytes += voc;
		totalBytes += sum;

		return {
			projectId: rec.projectId,
			title: titleById.get(rec.projectId),
			originalBytes: orig,
			vocalsBytes: voc,
			totalBytes: sum,
			updatedAt: rec.updatedAt
		};
	});

	projectUsages.sort((a, b) => b.totalBytes - a.totalBytes);

	return {
		totalBytes,
		originalBytes,
		vocalsBytes,
		projects: projectUsages
	};
}

class InMemoryStudioStorage implements StudioStorage {
	private projects = new Map<string, StudioProject>();
	private audioBlobs = new Map<string, AudioBlobRecord>();
	private meta = new Map<string, MetaRecord>();

	async listProjects(): Promise<StudioProject[]> {
		return Array.from(this.projects.values())
			.map((p) => toPlainClone(p))
			.sort((a, b) => b.updatedAt - a.updatedAt);
	}

	async getProject(id: string): Promise<StudioProject | undefined> {
		const found = this.projects.get(id);
		return found ? toPlainClone(found) : undefined;
	}

	async saveProject(project: StudioProject): Promise<void> {
		this.projects.set(project.id, toPlainClone(project));
	}

	async deleteProject(id: string): Promise<void> {
		this.projects.delete(id);
		this.audioBlobs.delete(id);
	}

	async saveAudioBlob(projectId: string, kind: AudioBlobKind, blob: Blob): Promise<void> {
		const existing = this.audioBlobs.get(projectId) ?? {
			projectId,
			updatedAt: Date.now()
		};
		const next: AudioBlobRecord = {
			...existing,
			[kind]: blob,
			updatedAt: Date.now()
		};
		this.audioBlobs.set(projectId, next);
	}

	async getAudioBlob(projectId: string, kind: AudioBlobKind): Promise<Blob | undefined> {
		return this.audioBlobs.get(projectId)?.[kind];
	}

	async clearAudioBlobs(projectId: string): Promise<void> {
		this.audioBlobs.delete(projectId);
	}

	async getStorageUsageSummary(): Promise<StorageUsageSummary> {
		return buildStorageUsageSummary(
			Array.from(this.projects.values()),
			Array.from(this.audioBlobs.values())
		);
	}

	async saveMeta<T = unknown>(key: string, value: T): Promise<void> {
		this.meta.set(key, {
			key,
			value: toPlainClone(value),
			updatedAt: Date.now()
		});
	}

	async getMeta<T = unknown>(key: string): Promise<T | undefined> {
		const rec = this.meta.get(key);
		return rec ? (toPlainClone(rec.value) as T) : undefined;
	}

	async deleteMeta(key: string): Promise<void> {
		this.meta.delete(key);
	}

	clearAll(): void {
		this.projects.clear();
		this.audioBlobs.clear();
		this.meta.clear();
	}
}

class IndexedDbStudioStorage implements StudioStorage {
	private dbPromise: Promise<IDBPDatabase<StudioDBSchema>> | null = null;
	private readonly dbName: string;

	constructor(dbName = DB_NAME) {
		this.dbName = dbName;
	}

	private getDb(): Promise<IDBPDatabase<StudioDBSchema>> {
		if (!this.dbPromise) {
			this.dbPromise = openDB<StudioDBSchema>(this.dbName, DB_VERSION, {
				upgrade(db) {
					if (!db.objectStoreNames.contains('projects')) {
						db.createObjectStore('projects', { keyPath: 'id' });
					}
					if (!db.objectStoreNames.contains('audioBlobs')) {
						db.createObjectStore('audioBlobs', { keyPath: 'projectId' });
					}
					if (!db.objectStoreNames.contains('meta')) {
						db.createObjectStore('meta', { keyPath: 'key' });
					}
				}
			});
		}
		return this.dbPromise;
	}

	async listProjects(): Promise<StudioProject[]> {
		const db = await this.getDb();
		const all = await db.getAll('projects');
		return all.sort((a, b) => b.updatedAt - a.updatedAt);
	}

	async getProject(id: string): Promise<StudioProject | undefined> {
		const db = await this.getDb();
		return db.get('projects', id);
	}

	async saveProject(project: StudioProject): Promise<void> {
		const db = await this.getDb();
		await db.put('projects', toPlainClone(project));
	}

	async deleteProject(id: string): Promise<void> {
		const db = await this.getDb();
		const tx = db.transaction(['projects', 'audioBlobs'], 'readwrite');
		await Promise.all([
			tx.objectStore('projects').delete(id),
			tx.objectStore('audioBlobs').delete(id),
			tx.done
		]);
	}

	async saveAudioBlob(projectId: string, kind: AudioBlobKind, blob: Blob): Promise<void> {
		const db = await this.getDb();
		const tx = db.transaction('audioBlobs', 'readwrite');
		const store = tx.objectStore('audioBlobs');
		const existing = (await store.get(projectId)) ?? {
			projectId,
			updatedAt: Date.now()
		};
		const next: AudioBlobRecord = {
			...existing,
			[kind]: blob,
			updatedAt: Date.now()
		};
		await store.put(next);
		await tx.done;
	}

	async getAudioBlob(projectId: string, kind: AudioBlobKind): Promise<Blob | undefined> {
		const db = await this.getDb();
		const rec = await db.get('audioBlobs', projectId);
		return rec?.[kind];
	}

	async clearAudioBlobs(projectId: string): Promise<void> {
		const db = await this.getDb();
		await db.delete('audioBlobs', projectId);
	}

	async getStorageUsageSummary(): Promise<StorageUsageSummary> {
		const db = await this.getDb();
		const [projects, audioRecords] = await Promise.all([
			db.getAll('projects'),
			db.getAll('audioBlobs')
		]);
		return buildStorageUsageSummary(projects, audioRecords);
	}

	async saveMeta<T = unknown>(key: string, value: T): Promise<void> {
		const db = await this.getDb();
		await db.put('meta', {
			key,
			value: toPlainClone(value),
			updatedAt: Date.now()
		});
	}

	async getMeta<T = unknown>(key: string): Promise<T | undefined> {
		const db = await this.getDb();
		const rec = await db.get('meta', key);
		return rec ? (rec.value as T) : undefined;
	}

	async deleteMeta(key: string): Promise<void> {
		const db = await this.getDb();
		await db.delete('meta', key);
	}
}

export function isIndexedDbAvailable(): boolean {
	return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

export function createStudioStorage(options?: {
	useMemory?: boolean;
	dbName?: string;
}): StudioStorage {
	if (options?.useMemory || !isIndexedDbAvailable()) {
		return new InMemoryStudioStorage();
	}
	return new IndexedDbStudioStorage(options?.dbName ?? DB_NAME);
}

let defaultStorage: StudioStorage = createStudioStorage();

/** Override the default storage instance (useful for testing). */
export function setDefaultStudioStorage(storage: StudioStorage): void {
	defaultStorage = storage;
}

/** Reset default storage back to environment-appropriate instance. */
export function resetDefaultStudioStorage(): void {
	defaultStorage = createStudioStorage();
}

export function listProjects(): Promise<StudioProject[]> {
	return defaultStorage.listProjects();
}

export function getProject(id: string): Promise<StudioProject | undefined> {
	return defaultStorage.getProject(id);
}

export function saveProject(project: StudioProject): Promise<void> {
	return defaultStorage.saveProject(project);
}

export function deleteProject(id: string): Promise<void> {
	return defaultStorage.deleteProject(id);
}

export function saveAudioBlob(
	projectId: string,
	kind: AudioBlobKind,
	blob: Blob
): Promise<void> {
	return defaultStorage.saveAudioBlob(projectId, kind, blob);
}

export function getAudioBlob(
	projectId: string,
	kind: AudioBlobKind
): Promise<Blob | undefined> {
	return defaultStorage.getAudioBlob(projectId, kind);
}

export function clearAudioBlobs(projectId: string): Promise<void> {
	return defaultStorage.clearAudioBlobs(projectId);
}

export function getStorageUsageSummary(): Promise<StorageUsageSummary> {
	return defaultStorage.getStorageUsageSummary();
}

export function saveMeta<T = unknown>(key: string, value: T): Promise<void> {
	return defaultStorage.saveMeta(key, value);
}

export function getMeta<T = unknown>(key: string): Promise<T | undefined> {
	return defaultStorage.getMeta<T>(key);
}

export function deleteMeta(key: string): Promise<void> {
	return defaultStorage.deleteMeta(key);
}
