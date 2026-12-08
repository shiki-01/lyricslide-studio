<script lang="ts">
	import {
		Copy,
		Disc3,
		FolderOpen,
		HardDrive,
		Pencil,
		Plus,
		Trash2,
		Volume2,
		VolumeX,
		X
	} from '@lucide/svelte';
	import { extractVideoId } from '$lib/formats';
	import {
		clearAudioBlobs,
		deleteProject as deleteProjectFromDb,
		getStorageUsageSummary,
		listProjects,
		saveProject,
		type StorageUsageSummary
	} from '$lib/storage/indexedDb';
	import { projectStore } from '$lib/stores/projectStore.svelte';
	import type { StudioProject } from '$lib/types/lyrics';

	export interface ProjectDrawerProps {
		open: boolean;
		onClose: () => void;
		/** Called after a project's cached audio blobs are cleared (e.g. to resync playbackStore). */
		onAudioCacheCleared?: (projectId: string) => void;
	}

	let { open, onClose, onAudioCacheCleared }: ProjectDrawerProps = $props();

	let projects = $state<StudioProject[]>([]);
	let usage = $state<StorageUsageSummary | null>(null);

	let creating = $state(false);
	let newTitle = $state('');
	let newArtist = $state('');
	let newVideoUrl = $state('');

	let editingId = $state<string | null>(null);
	let editTitle = $state('');
	let editArtist = $state('');
	let editVideoUrl = $state('');

	let confirmDeleteId = $state<string | null>(null);

	async function refresh(): Promise<void> {
		const [list, summary] = await Promise.all([listProjects(), getStorageUsageSummary()]);
		projects = list.slice().sort((a, b) => b.updatedAt - a.updatedAt);
		usage = summary;
	}

	$effect(() => {
		if (open) void refresh();
	});

	function formatBytes(n: number): string {
		if (!Number.isFinite(n) || n <= 0) return '0 B';
		const units = ['B', 'KB', 'MB', 'GB'];
		const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
		return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
	}

	function audioBytesFor(projectId: string): number {
		return usage?.projects.find((p) => p.projectId === projectId)?.totalBytes ?? 0;
	}

	function formatDate(ms: number): string {
		return new Date(ms).toLocaleString();
	}

	function newProjectId(): string {
		return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
			? crypto.randomUUID()
			: `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	}

	function startCreate(): void {
		creating = true;
		editingId = null;
		newTitle = '';
		newArtist = '';
		newVideoUrl = '';
	}

	async function confirmCreate(): Promise<void> {
		projectStore.createNewProject({
			title: newTitle.trim() || 'Untitled Project',
			artist: newArtist.trim() || undefined,
			videoId: extractVideoId(newVideoUrl) ?? ''
		});
		await projectStore.saveNow();
		creating = false;
		await refresh();
	}

	async function switchTo(id: string): Promise<void> {
		if (projectStore.project?.id === id) return;
		await projectStore.loadProject(id);
		onClose();
	}

	async function duplicate(project: StudioProject): Promise<void> {
		const now = Date.now();
		const copy: StudioProject = {
			...project,
			id: newProjectId(),
			title: `${project.title} のコピー`,
			lines: project.lines.map((l) => ({ ...l, formatProps: l.formatProps ? { ...l.formatProps } : undefined })),
			createdAt: now,
			updatedAt: now
		};
		await saveProject(copy);
		await refresh();
	}

	async function remove(project: StudioProject): Promise<void> {
		if (confirmDeleteId !== project.id) {
			confirmDeleteId = project.id;
			return;
		}
		confirmDeleteId = null;
		const wasActive = projectStore.project?.id === project.id;
		if (wasActive) {
			await projectStore.deleteCurrentProject();
		} else {
			await deleteProjectFromDb(project.id);
		}
		await refresh();
		// `projects` is sorted by updatedAt desc, so [0] is the most recently
		// touched remaining project — auto-switch to it (loads its audio too,
		// via +page.svelte's projectStore.project.id sync effect).
		if (wasActive && projects.length > 0) {
			await projectStore.loadProject(projects[0].id);
		}
	}

	async function clearAudioCache(projectId: string): Promise<void> {
		await clearAudioBlobs(projectId);
		await refresh();
		onAudioCacheCleared?.(projectId);
	}

	function startEdit(project: StudioProject): void {
		editingId = project.id;
		creating = false;
		editTitle = project.title;
		editArtist = project.artist ?? '';
		editVideoUrl = project.videoId;
	}

	async function confirmEdit(): Promise<void> {
		if (!editingId) return;
		const videoId = extractVideoId(editVideoUrl) ?? editVideoUrl.trim();
		if (projectStore.project?.id === editingId) {
			projectStore.project.title = editTitle.trim() || 'Untitled Project';
			projectStore.project.artist = editArtist.trim() || undefined;
			projectStore.project.videoId = videoId;
			await projectStore.saveNow();
		} else {
			const project = projects.find((p) => p.id === editingId);
			if (project) {
				await saveProject({
					...project,
					title: editTitle.trim() || 'Untitled Project',
					artist: editArtist.trim() || undefined,
					videoId,
					updatedAt: Date.now()
				});
			}
		}
		editingId = null;
		await refresh();
	}

	function handleKeydown(e: KeyboardEvent): void {
		if (e.key === 'Escape') onClose();
	}

	$effect(() => {
		if (!open) return;
		window.addEventListener('keydown', handleKeydown);
		return () => window.removeEventListener('keydown', handleKeydown);
	});
</script>

{#if open}
	<div
		class="fixed inset-0 z-50 flex items-end justify-center bg-black/70 md:items-stretch md:justify-end"
		onclick={onClose}
		role="presentation"
	>
		<div
			class="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-slate-800 bg-slate-900 shadow-xl md:h-full md:max-h-full md:max-w-md md:rounded-none md:border-t-0 md:border-l"
			onclick={(e) => e.stopPropagation()}
			onkeydown={(e) => {
				if (e.key === 'Escape') onClose();
			}}
			role="dialog"
			aria-modal="true"
			aria-label="プロジェクト管理"
			tabindex="-1"
		>
			<div class="flex items-center justify-between border-b border-slate-800 px-4 py-3">
				<div class="flex items-center gap-1.5 text-sm font-medium text-slate-200">
					<Disc3 size={16} class="text-cyan-400" />
					プロジェクト
				</div>
				<button type="button" class="text-slate-500 hover:text-slate-200" onclick={onClose} aria-label="閉じる">
					<X size={18} />
				</button>
			</div>

			<div class="flex items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/60 px-4 py-2 text-xs text-slate-400">
				<span class="flex items-center gap-1.5">
					<HardDrive size={13} />
					音声キャッシュ合計: {formatBytes(usage?.totalBytes ?? 0)}
				</span>
				<button
					type="button"
					class="flex items-center gap-1 rounded-md border border-cyan-400/60 bg-cyan-400/10 px-2 py-1 text-xs font-medium text-cyan-300 hover:bg-cyan-400/20"
					onclick={startCreate}
				>
					<Plus size={13} />
					新規作成
				</button>
			</div>

			{#if creating}
				<div class="flex flex-col gap-1.5 border-b border-slate-800 bg-slate-950/40 p-3">
					<input
						bind:value={newTitle}
						placeholder="タイトル"
						class="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500"
					/>
					<input
						bind:value={newArtist}
						placeholder="アーティスト（任意）"
						class="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500"
					/>
					<input
						bind:value={newVideoUrl}
						placeholder="YouTube / YouTube Music URL または videoId（任意）"
						class="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500"
					/>
					{#if newVideoUrl && extractVideoId(newVideoUrl)}
						<div class="text-[11px] text-emerald-400">videoId: {extractVideoId(newVideoUrl)}</div>
					{/if}
					<div class="flex gap-1.5">
						<button
							type="button"
							class="flex-1 rounded-md border border-cyan-400/60 bg-cyan-400/10 px-2 py-1 text-xs font-medium text-cyan-300 hover:bg-cyan-400/20"
							onclick={() => void confirmCreate()}
						>
							作成
						</button>
						<button
							type="button"
							class="flex-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700"
							onclick={() => (creating = false)}
						>
							キャンセル
						</button>
					</div>
				</div>
			{/if}

			<div class="flex-1 overflow-y-auto">
				{#if projects.length === 0}
					<div class="p-4 text-sm text-slate-500">保存されたプロジェクトはありません。</div>
				{/if}
				{#each projects as project (project.id)}
					{@const isActive = projectStore.project?.id === project.id}
					{@const audioBytes = audioBytesFor(project.id)}
					<div class={`border-b border-slate-800 p-3 ${isActive ? 'bg-cyan-400/5' : ''}`}>
						{#if editingId === project.id}
							<div class="flex flex-col gap-1.5">
								<input
									bind:value={editTitle}
									placeholder="タイトル"
									class="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
								/>
								<input
									bind:value={editArtist}
									placeholder="アーティスト"
									class="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
								/>
								<input
									bind:value={editVideoUrl}
									placeholder="YouTube / YouTube Music URL または videoId"
									class="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
								/>
								{#if editVideoUrl && extractVideoId(editVideoUrl)}
									<div class="text-[11px] text-emerald-400">videoId: {extractVideoId(editVideoUrl)}</div>
								{/if}
								<div class="flex gap-1.5">
									<button
										type="button"
										class="flex-1 rounded-md border border-cyan-400/60 bg-cyan-400/10 px-2 py-1 text-xs font-medium text-cyan-300 hover:bg-cyan-400/20"
										onclick={() => void confirmEdit()}
									>
										保存
									</button>
									<button
										type="button"
										class="flex-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700"
										onclick={() => (editingId = null)}
									>
										キャンセル
									</button>
								</div>
							</div>
						{:else}
							<div class="flex items-start justify-between gap-2">
								<div class="min-w-0">
									<div class="flex items-center gap-1.5">
										<span class="truncate text-sm font-medium text-slate-100">{project.title}</span>
										{#if isActive}
											<span class="shrink-0 rounded-full bg-cyan-400/15 px-1.5 py-0.5 text-[10px] text-cyan-300">選択中</span>
										{/if}
									</div>
									<div class="truncate text-xs text-slate-500">
										{project.artist ?? '不明なアーティスト'} ・ {project.lines.length}行 ・ {formatDate(project.updatedAt)}
									</div>
									<div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
										<span class="rounded bg-slate-800 px-1.5 py-0.5">videoId: {project.videoId || '(未設定)'}</span>
										<span class="flex items-center gap-1">
											{#if audioBytes > 0}
												<Volume2 size={11} />
											{:else}
												<VolumeX size={11} class="opacity-50" />
											{/if}
											{formatBytes(audioBytes)}
										</span>
									</div>
								</div>
							</div>

							<div class="mt-2 flex flex-wrap gap-1.5">
								{#if !isActive}
									<button
										type="button"
										class="flex items-center gap-1 rounded-md border border-cyan-400/60 bg-cyan-400/10 px-2 py-1 text-[11px] font-medium text-cyan-300 hover:bg-cyan-400/20"
										onclick={() => void switchTo(project.id)}
									>
										<FolderOpen size={12} />
										開く
									</button>
								{/if}
								<button
									type="button"
									class="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
									onclick={() => startEdit(project)}
								>
									<Pencil size={12} />
									編集
								</button>
								<button
									type="button"
									class="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
									onclick={() => void duplicate(project)}
								>
									<Copy size={12} />
									複製
								</button>
								<button
									type="button"
									class="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
									disabled={audioBytes === 0}
									onclick={() => void clearAudioCache(project.id)}
								>
									<VolumeX size={12} />
									音声キャッシュのみ削除
								</button>
								<button
									type="button"
									class={`ml-auto flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
										confirmDeleteId === project.id
											? 'border-rose-400 bg-rose-400/20 text-rose-200'
											: 'border-rose-400/40 bg-rose-400/10 text-rose-300 hover:bg-rose-400/20'
									}`}
									onclick={() => void remove(project)}
								>
									<Trash2 size={12} />
									{confirmDeleteId === project.id ? '本当に削除しますか？' : '削除'}
								</button>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	</div>
{/if}
