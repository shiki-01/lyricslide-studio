/**
 * Svelte 5 runes store managing the active StudioProject, selection, clipboard,
 * Undo/Redo history, VAD segments, and debounced IndexedDB auto-save.
 */

import { ensureUniqueWordTimings } from '$lib/formats/validator';
import {
	deleteProject as deleteProjectFromDb,
	getMeta,
	getProject,
	listProjects,
	saveMeta,
	saveProject
} from '$lib/storage/indexedDb';
import type { AlignResult, VadSegment } from '$lib/types/api';
import type { StudioLyricsLine, StudioProject } from '$lib/types/lyrics';
import { HistoryStack } from './history';
import {
	addLine,
	clampMoveOrResize,
	cloneLines,
	copySelectedLines,
	createLineId,
	deleteLines,
	ensureUniqueTimestamps,
	mergeLines,
	pasteLinesAtPlayhead,
	pasteTimingOnlyAtPlayhead,
	scaleLines,
	shiftLines,
	splitLineAt,
	updateLineText,
	type ClampMoveOrResizeOptions,
	type LyricsClipboard,
	type ScaleSpec
} from './lineOperations';

const LAST_PROJECT_META_KEY = 'lastProjectId';
const AUTO_SAVE_DEBOUNCE_MS = 500;

export type SelectionMode = 'replace' | 'toggle' | 'range';

export interface CreateProjectInput {
	id?: string;
	videoId?: string;
	title?: string;
	artist?: string;
	album?: string;
	lines?: StudioLyricsLine[];
	audioFileName?: string;
	audioMimeType?: string;
	audioSizeBytes?: number;
	durationMs?: number;
}

export class ProjectStore {
	project = $state<StudioProject | null>(null);
	selectedLineIds = $state<Set<string>>(new Set());
	activeLineId = $state<string | null>(null);
	clipboard = $state<LyricsClipboard | null>(null);
	vadSegments = $state<VadSegment[]>([]);

	dirty = $state(false);
	isSaving = $state(false);
	lastSavedAt = $state<number | null>(null);
	saveError = $state<string | null>(null);

	canUndo = $state(false);
	canRedo = $state(false);
	undoLabel = $state<string | null>(null);
	redoLabel = $state<string | null>(null);

	lines = $derived<StudioLyricsLine[]>(this.project?.lines ?? []);
	hasSelection = $derived(this.selectedLineIds.size > 0);
	selectedLines = $derived<StudioLyricsLine[]>(
		this.lines.filter((line) => this.selectedLineIds.has(line.id))
	);
	activeLine = $derived<StudioLyricsLine | null>(
		this.activeLineId ? (this.lines.find((line) => line.id === this.activeLineId) ?? null) : null
	);

	private history = new HistoryStack<StudioLyricsLine[]>([]);
	private saveTimer: ReturnType<typeof setTimeout> | null = null;
	private anchorSelectionId: string | null = null;

	createNewProject(input: CreateProjectInput = {}): StudioProject {
		const now = Date.now();
		const id =
			input.id ??
			(typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
				? crypto.randomUUID()
				: `proj-${now.toString(36)}`);

		const project: StudioProject = {
			id,
			videoId: input.videoId ?? '',
			title: input.title ?? 'Untitled Project',
			artist: input.artist,
			album: input.album,
			lines: ensureUniqueTimestamps(input.lines ?? []),
			audioFileName: input.audioFileName,
			audioMimeType: input.audioMimeType,
			audioSizeBytes: input.audioSizeBytes,
			durationMs: input.durationMs,
			createdAt: now,
			updatedAt: now
		};

		this.setProject(project, { markDirty: true });
		void saveMeta(LAST_PROJECT_META_KEY, project.id);
		return project;
	}

	setProject(project: StudioProject | null, options: { markDirty?: boolean } = {}): void {
		this.cancelSaveTimer();
		this.project = project
			? {
					...project,
					lines: ensureUniqueTimestamps(project.lines)
				}
			: null;
		this.selectedLineIds = new Set();
		this.activeLineId = this.project?.lines[0]?.id ?? null;
		this.anchorSelectionId = this.activeLineId;
		this.vadSegments = [];
		this.saveError = null;

		this.history.clear(this.project ? cloneLines(this.project.lines) : [], 'Load project');
		this.syncHistoryFlags();

		if (options.markDirty && this.project) {
			this.markDirtyAndScheduleSave();
		} else {
			this.dirty = false;
		}
	}

	async loadProject(id: string): Promise<StudioProject | null> {
		const found = await getProject(id);
		if (!found) return null;
		this.setProject(found, { markDirty: false });
		this.lastSavedAt = found.updatedAt;
		await saveMeta(LAST_PROJECT_META_KEY, found.id);
		return found;
	}

	async loadLastProject(): Promise<StudioProject | null> {
		const lastId = await getMeta<string>(LAST_PROJECT_META_KEY);
		if (lastId) {
			const loaded = await this.loadProject(lastId);
			if (loaded) return loaded;
		}
		const all = await listProjects();
		if (all.length > 0) {
			return this.loadProject(all[0].id);
		}
		return null;
	}

	async deleteCurrentProject(): Promise<void> {
		if (!this.project) return;
		const id = this.project.id;
		this.cancelSaveTimer();
		await deleteProjectFromDb(id);
		this.setProject(null);
	}

	async saveNow(): Promise<void> {
		this.cancelSaveTimer();
		if (!this.project) return;

		this.isSaving = true;
		this.saveError = null;
		try {
			const now = Date.now();
			this.project.updatedAt = now;
			await saveProject(this.project);
			await saveMeta(LAST_PROJECT_META_KEY, this.project.id);
			this.dirty = false;
			this.lastSavedAt = now;
		} catch (err) {
			this.saveError = err instanceof Error ? err.message : String(err);
		} finally {
			this.isSaving = false;
		}
	}

	// --- Selection ---

	selectLine(lineId: string, mode: SelectionMode = 'replace'): void {
		if (!this.project) return;
		const exists = this.project.lines.some((l) => l.id === lineId);
		if (!exists) return;

		if (mode === 'replace') {
			this.selectedLineIds = new Set([lineId]);
			this.activeLineId = lineId;
			this.anchorSelectionId = lineId;
			return;
		}

		if (mode === 'toggle') {
			const next = new Set(this.selectedLineIds);
			if (next.has(lineId)) {
				next.delete(lineId);
			} else {
				next.add(lineId);
			}
			this.selectedLineIds = next;
			this.activeLineId = lineId;
			this.anchorSelectionId = lineId;
			return;
		}

		// Range selection from anchor to lineId.
		const anchorId = this.anchorSelectionId ?? this.activeLineId ?? lineId;
		const startIdx = this.project.lines.findIndex((l) => l.id === anchorId);
		const endIdx = this.project.lines.findIndex((l) => l.id === lineId);
		if (startIdx === -1 || endIdx === -1) {
			this.selectedLineIds = new Set([lineId]);
		} else {
			const lo = Math.min(startIdx, endIdx);
			const hi = Math.max(startIdx, endIdx);
			const next = new Set<string>();
			for (let i = lo; i <= hi; i++) {
				next.add(this.project.lines[i].id);
			}
			this.selectedLineIds = next;
		}
		this.activeLineId = lineId;
	}

	selectLines(lineIds: Iterable<string>): void {
		if (!this.project) return;
		const validIds = new Set(this.project.lines.map((l) => l.id));
		const next = new Set<string>();
		for (const id of lineIds) {
			if (validIds.has(id)) next.add(id);
		}
		this.selectedLineIds = next;
		const first = next.values().next().value ?? null;
		this.activeLineId = first;
		this.anchorSelectionId = first;
	}

	selectAll(): void {
		if (!this.project) return;
		this.selectedLineIds = new Set(this.project.lines.map((l) => l.id));
		if (!this.activeLineId && this.project.lines.length > 0) {
			this.activeLineId = this.project.lines[0].id;
		}
	}

	clearSelection(): void {
		this.selectedLineIds = new Set();
	}

	setActiveLine(lineId: string | null): void {
		this.activeLineId = lineId;
		if (lineId) {
			this.anchorSelectionId = lineId;
		}
	}

	// --- Project Metadata & VAD ---

	updateProjectMeta(
		patch: Partial<
			Pick<
				StudioProject,
				| 'videoId'
				| 'title'
				| 'artist'
				| 'album'
				| 'audioFileName'
				| 'audioMimeType'
				| 'audioSizeBytes'
				| 'durationMs'
				| 'bpmGrid'
			>
		>
	): void {
		if (!this.project) return;
		this.project = {
			...this.project,
			...patch,
			updatedAt: Date.now()
		};
		this.markDirtyAndScheduleSave();
	}

	setVadSegments(segments: VadSegment[]): void {
		this.vadSegments = segments.map((s) => ({ startMs: s.startMs, endMs: s.endMs }));
	}

	applyAlignmentResult(result: AlignResult, label = 'Apply AI alignment'): void {
		if (!this.project) return;

		const existingById = new Map(this.project.lines.map((l) => [l.id, l]));
		const nextLines: StudioLyricsLine[] = result.lines.map((aligned) => {
			const prev = aligned.id ? existingById.get(aligned.id) : undefined;
			const id = prev?.id ?? aligned.id ?? createLineId();
			const words = ensureUniqueWordTimings(
				aligned.words.map((w) => ({
					text: w.text,
					startMs: Math.round(w.startMs),
					endMs: Math.round(w.endMs),
					confidence: w.confidence
				}))
			);

			const line: StudioLyricsLine = {
				id,
				timestamp: Math.max(0, Math.round(aligned.timestamp)),
				text: aligned.text,
				confidence: aligned.confidence,
				formatProps: {
					...(prev?.formatProps ?? {}),
					...(words.length > 0 ? { words } : {})
				}
			};
			if (aligned.endTimestamp !== null) {
				line.endTimestamp = Math.max(line.timestamp + 1, Math.round(aligned.endTimestamp));
			}
			return line;
		});

		this.setVadSegments(result.vadSegments);
		if (result.durationMs > 0) {
			this.project.durationMs = result.durationMs;
		}
		this.commitLines(ensureUniqueTimestamps(nextLines), label);
	}

	// --- Line Operations (Undoable) ---

	replaceLines(lines: StudioLyricsLine[], label = 'Replace lines'): void {
		if (!this.project) return;
		this.commitLines(ensureUniqueTimestamps(lines), label);
	}

	addLine(
		input: Omit<StudioLyricsLine, 'id'> & { id?: string },
		label = 'Add line'
	): string | null {
		if (!this.project) return null;
		const { lines, addedLineId } = addLine(this.project.lines, input);
		this.commitLines(lines, label);
		this.selectLine(addedLineId, 'replace');
		return addedLineId;
	}

	deleteSelectedLines(label = 'Delete lines'): void {
		if (!this.project || this.selectedLineIds.size === 0) return;
		const next = deleteLines(this.project.lines, this.selectedLineIds);
		this.commitLines(next, label);
		this.selectedLineIds = new Set();
		if (this.activeLineId && !next.some((l) => l.id === this.activeLineId)) {
			this.activeLineId = next[0]?.id ?? null;
		}
	}

	updateLineText(lineId: string, text: string, label = 'Edit text'): void {
		if (!this.project) return;
		const next = updateLineText(this.project.lines, lineId, text);
		this.commitLines(next, label);
	}

	shiftSelectedLines(deltaMs: number, label = 'Shift lines'): void {
		if (!this.project || this.selectedLineIds.size === 0) return;
		const next = shiftLines(this.project.lines, this.selectedLineIds, deltaMs);
		this.commitLines(next, label);
	}

	scaleSelectedLines(scaleSpec: ScaleSpec, label = 'Scale lines'): void {
		if (!this.project || this.selectedLineIds.size === 0) return;
		const next = scaleLines(this.project.lines, this.selectedLineIds, scaleSpec);
		this.commitLines(next, label);
	}

	copySelection(): LyricsClipboard | null {
		if (!this.project) return null;
		const targetIds =
			this.selectedLineIds.size > 0
				? this.selectedLineIds
				: this.activeLineId
					? new Set([this.activeLineId])
					: new Set<string>();
		const clip = copySelectedLines(this.project.lines, targetIds);
		if (clip) {
			this.clipboard = clip;
		}
		return clip;
	}

	pasteAtPlayhead(playheadMs: number, label = 'Paste lines'): string[] {
		if (!this.project || !this.clipboard) return [];
		const { lines, insertedIds } = pasteLinesAtPlayhead(
			this.project.lines,
			this.clipboard,
			playheadMs
		);
		if (insertedIds.length === 0) return [];
		this.commitLines(lines, label);
		this.selectLines(insertedIds);
		return insertedIds;
	}

	pasteTimingOnly(
		playheadMs: number,
		target?: number | ReadonlySet<string> | readonly string[],
		label = 'Paste timing'
	): string[] {
		if (!this.project || !this.clipboard) return [];

		let resolvedTarget: number | ReadonlySet<string> | readonly string[];
		if (target !== undefined) {
			resolvedTarget = target;
		} else if (this.selectedLineIds.size > 1) {
			resolvedTarget = this.selectedLineIds;
		} else if (this.activeLineId) {
			const idx = this.project.lines.findIndex((l) => l.id === this.activeLineId);
			resolvedTarget = idx >= 0 ? idx : 0;
		} else if (this.selectedLineIds.size === 1) {
			const onlyId = this.selectedLineIds.values().next().value!;
			const idx = this.project.lines.findIndex((l) => l.id === onlyId);
			resolvedTarget = idx >= 0 ? idx : 0;
		} else {
			resolvedTarget = 0;
		}

		const { lines, updatedIds } = pasteTimingOnlyAtPlayhead(
			this.project.lines,
			this.clipboard,
			resolvedTarget,
			playheadMs
		);
		if (updatedIds.length === 0) return [];
		this.commitLines(lines, label);
		this.selectLines(updatedIds);
		return updatedIds;
	}

	splitLine(
		lineId: string,
		splitMs: number,
		textSplitIndex?: number,
		label = 'Split line'
	): string | null {
		if (!this.project) return null;
		const { lines, secondLineId } = splitLineAt(
			this.project.lines,
			lineId,
			splitMs,
			textSplitIndex
		);
		if (!secondLineId) return null;
		this.commitLines(lines, label);
		this.selectLine(secondLineId, 'replace');
		return secondLineId;
	}

	mergeSelectedLines(separator = '\n', label = 'Merge lines'): string | null {
		if (!this.project || this.selectedLineIds.size < 2) return null;
		const { lines, mergedLineId } = mergeLines(
			this.project.lines,
			this.selectedLineIds,
			separator
		);
		if (!mergedLineId) return null;
		this.commitLines(lines, label);
		this.selectLine(mergedLineId, 'replace');
		return mergedLineId;
	}

	moveOrResizeLine(
		lineId: string,
		nextStart: number,
		nextEnd?: number | null,
		options?: ClampMoveOrResizeOptions,
		label = 'Adjust line timing'
	): void {
		if (!this.project) return;
		const next = clampMoveOrResize(this.project.lines, lineId, nextStart, nextEnd, {
			durationMs: this.project.durationMs,
			...options
		});
		this.commitLines(next, label);
	}

	// --- Drag / Continuous Edit Transactions ---

	beginEditTransaction(): void {
		if (!this.project) return;
		this.history.beginTransaction(cloneLines(this.project.lines));
	}

	previewMoveOrResizeLine(
		lineId: string,
		nextStart: number,
		nextEnd?: number | null,
		options?: ClampMoveOrResizeOptions
	): void {
		if (!this.project) return;
		this.project.lines = clampMoveOrResize(this.project.lines, lineId, nextStart, nextEnd, {
			durationMs: this.project.durationMs,
			...options
		});
	}

	previewShiftSelectedLines(deltaMs: number): void {
		if (!this.project || this.selectedLineIds.size === 0) return;
		this.project.lines = shiftLines(this.project.lines, this.selectedLineIds, deltaMs);
	}

	commitEditTransaction(label = 'Edit timing'): void {
		if (!this.project) return;
		this.history.commitTransaction(cloneLines(this.project.lines), label);
		this.syncHistoryFlags();
		this.markDirtyAndScheduleSave();
	}

	cancelEditTransaction(): void {
		const restored = this.history.cancelTransaction();
		if (restored && this.project) {
			this.project.lines = restored;
		}
		this.syncHistoryFlags();
	}

	// --- Undo / Redo ---

	undo(): boolean {
		if (!this.project) return false;
		const restored = this.history.undo();
		if (!restored) return false;
		this.project.lines = restored;
		this.pruneSelection();
		this.syncHistoryFlags();
		this.markDirtyAndScheduleSave();
		return true;
	}

	redo(): boolean {
		if (!this.project) return false;
		const restored = this.history.redo();
		if (!restored) return false;
		this.project.lines = restored;
		this.pruneSelection();
		this.syncHistoryFlags();
		this.markDirtyAndScheduleSave();
		return true;
	}

	dispose(): void {
		this.cancelSaveTimer();
	}

	private commitLines(nextLines: StudioLyricsLine[], label: string): void {
		if (!this.project) return;
		this.project.lines = nextLines;
		this.history.push(cloneLines(nextLines), label);
		this.syncHistoryFlags();
		this.markDirtyAndScheduleSave();
	}

	private pruneSelection(): void {
		if (!this.project) return;
		const validIds = new Set(this.project.lines.map((l) => l.id));
		const nextSelected = new Set<string>();
		for (const id of this.selectedLineIds) {
			if (validIds.has(id)) nextSelected.add(id);
		}
		this.selectedLineIds = nextSelected;
		if (this.activeLineId && !validIds.has(this.activeLineId)) {
			this.activeLineId = this.project.lines[0]?.id ?? null;
		}
	}

	private syncHistoryFlags(): void {
		this.canUndo = this.history.canUndo;
		this.canRedo = this.history.canRedo;
		this.undoLabel = this.history.undoLabel;
		this.redoLabel = this.history.redoLabel;
	}

	private markDirtyAndScheduleSave(): void {
		if (!this.project) return;
		this.dirty = true;
		this.project.updatedAt = Date.now();
		this.cancelSaveTimer();
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			void this.saveNow();
		}, AUTO_SAVE_DEBOUNCE_MS);
	}

	private cancelSaveTimer(): void {
		if (this.saveTimer !== null) {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
	}
}

export const projectStore = new ProjectStore();
