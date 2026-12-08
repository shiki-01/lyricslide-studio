<script lang="ts">
	import { AudioLines, Ellipsis, FileInput, Keyboard, Music4, Sparkles } from '@lucide/svelte';
	import { extractVideoId } from '$lib/formats';
	import { projectStore } from '$lib/stores/projectStore.svelte';
	import type { HealthResponse } from '$lib/types/api';

	export interface StudioHeaderProps {
		/** Local AI backend health snapshot, or `null` when unreachable (pure Web mode). */
		health: HealthResponse | null;
		onOpenProjectDrawer: () => void;
		onOpenAudioPicker: () => void;
		onOpenImportExport: (tab?: 'import' | 'export') => void;
		onOpenAutoAlign: () => void;
		onOpenShortcuts: () => void;
	}

	let {
		health,
		onOpenProjectDrawer,
		onOpenAudioPicker,
		onOpenImportExport,
		onOpenAutoAlign,
		onOpenShortcuts
	}: StudioHeaderProps = $props();

	const btnClass =
		'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 hover:border-cyan-400/60 hover:bg-slate-800';
	const fieldClass =
		'min-w-0 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500 disabled:opacity-40';

	const project = $derived(projectStore.project);

	// Local drafts: edits only reach the store on blur/change/Enter, so an
	// in-progress keystroke (e.g. deleting all text, or a trailing space)
	// never gets clobbered by a reactive re-sync or coerced to a fallback mid-edit.
	let titleDraft = $state('');
	let artistDraft = $state('');
	let titleFocused = $state(false);
	let artistFocused = $state(false);

	$effect(() => {
		const t = project?.title ?? '';
		if (!titleFocused) titleDraft = t;
	});
	$effect(() => {
		const a = project?.artist ?? '';
		if (!artistFocused) artistDraft = a;
	});

	// Keep the (non-two-way-bound) video URL field in sync whenever the active
	// project or its videoId changes elsewhere (ImportExportModal, ProjectDrawer, …),
	// but never while the user is actively editing it.
	let videoUrlInput = $state('');
	let videoUrlFocused = $state(false);
	$effect(() => {
		const v = project?.videoId ?? '';
		if (!videoUrlFocused) videoUrlInput = v;
	});

	let mobileMenuOpen = $state(false);

	const saveStatusLabel = $derived.by(() => {
		if (!project) return 'プロジェクト未選択';
		if (projectStore.isSaving) return '保存中…';
		if (projectStore.dirty) return '未保存の変更';
		return '保存済み';
	});

	const healthLabel = $derived.by(() => {
		if (!health) return 'AI バックエンド未接続';
		const dev = health.device === 'cuda' ? 'GPU' : health.device === 'mps' ? 'MPS' : 'CPU';
		return health.gpuName ? `${dev} (${health.gpuName})` : dev;
	});

	function commitTitle(): void {
		if (!project) return;
		const value = titleDraft.trim() || 'Untitled Project';
		titleDraft = value;
		projectStore.updateProjectMeta({ title: value });
	}

	function commitArtist(): void {
		if (!project) return;
		const value = artistDraft.trim();
		artistDraft = value;
		projectStore.updateProjectMeta({ artist: value || undefined });
	}

	function commitVideoUrl(): void {
		if (!project) return;
		const videoId = extractVideoId(videoUrlInput) ?? videoUrlInput.trim();
		projectStore.updateProjectMeta({ videoId });
	}

	function handleTextFieldKeydown(e: KeyboardEvent): void {
		if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
	}
</script>

<header
	class="flex h-12 shrink-0 flex-col justify-center border-b border-slate-800 bg-slate-950 text-slate-200"
>
	<!-- Mobile compact header (< md) -->
	<div class="flex h-12 w-full items-center gap-1 px-2 md:hidden">
		<button
			type="button"
			class="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden rounded-md px-1.5 py-1 text-left active:bg-slate-800"
			onclick={onOpenProjectDrawer}
			title={saveStatusLabel}
		>
			<Music4 size={16} class="shrink-0 text-cyan-400" />
			<span class="min-w-0 truncate text-sm font-medium text-slate-100">
				{project?.title ?? 'プロジェクト未選択'}
			</span>
			<span
				class={`h-1.5 w-1.5 shrink-0 rounded-full ${
					!project ? 'bg-slate-600' : projectStore.isSaving ? 'bg-cyan-400' : projectStore.dirty ? 'bg-amber-400' : 'bg-emerald-400'
				}`}
			></span>
		</button>
		<button
			type="button"
			class="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-slate-300 active:bg-slate-800"
			onclick={onOpenAudioPicker}
			aria-label="音声を開く"
		>
			<AudioLines size={18} />
		</button>
		<button
			type="button"
			class="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-slate-300 active:bg-slate-800"
			onclick={onOpenAutoAlign}
			aria-label="AI バックエンド状態"
			title={healthLabel}
		>
			<Sparkles size={18} class={health ? 'text-emerald-400' : 'text-slate-500'} />
		</button>
		<button
			type="button"
			class="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-slate-300 active:bg-slate-800"
			onclick={() => (mobileMenuOpen = true)}
			aria-label="メニュー"
		>
			<Ellipsis size={20} />
		</button>
	</div>

	<!-- Desktop header (>= md) -->
	<div class="hidden h-12 w-full items-center gap-2 overflow-x-auto px-3 md:flex">
		<div class="flex shrink-0 items-center gap-1.5 text-cyan-400">
			<Music4 size={18} />
			<span class="text-sm font-semibold tracking-tight text-slate-100">LyricSlide Studio</span>
		</div>

		<button type="button" class={btnClass} onclick={onOpenProjectDrawer} title={saveStatusLabel}>
			<span class="max-w-[10rem] truncate font-medium">{project?.title ?? 'プロジェクト未選択'}</span>
			<span
				class={`h-1.5 w-1.5 shrink-0 rounded-full ${
					!project ? 'bg-slate-600' : projectStore.isSaving ? 'bg-cyan-400' : projectStore.dirty ? 'bg-amber-400' : 'bg-emerald-400'
				}`}
			></span>
		</button>

		<div class="flex min-w-0 flex-1 items-center gap-1.5">
			<input
				value={titleDraft}
				disabled={!project}
				oninput={(e) => (titleDraft = (e.currentTarget as HTMLInputElement).value)}
				onfocus={() => (titleFocused = true)}
				onblur={() => {
					titleFocused = false;
					commitTitle();
				}}
				onchange={commitTitle}
				onkeydown={handleTextFieldKeydown}
				placeholder="タイトル"
				class={`w-28 ${fieldClass}`}
			/>
			<input
				value={artistDraft}
				disabled={!project}
				oninput={(e) => (artistDraft = (e.currentTarget as HTMLInputElement).value)}
				onfocus={() => (artistFocused = true)}
				onblur={() => {
					artistFocused = false;
					commitArtist();
				}}
				onchange={commitArtist}
				onkeydown={handleTextFieldKeydown}
				placeholder="アーティスト"
				class={`w-24 ${fieldClass}`}
			/>
			<input
				bind:value={videoUrlInput}
				disabled={!project}
				onfocus={() => (videoUrlFocused = true)}
				onblur={() => {
					videoUrlFocused = false;
					commitVideoUrl();
				}}
				onchange={commitVideoUrl}
				onkeydown={handleTextFieldKeydown}
				placeholder="YouTube / Music URL / videoId"
				class={`min-w-[8rem] flex-1 ${fieldClass}`}
			/>
		</div>

		<button type="button" class={btnClass} onclick={onOpenAudioPicker}>
			<AudioLines size={14} />
			音声を開く
		</button>
		<button type="button" class={btnClass} onclick={() => onOpenImportExport()}>
			<FileInput size={14} />
			インポート / エクスポート
		</button>
		<button type="button" class={btnClass} onclick={onOpenAutoAlign} title={healthLabel}>
			<Sparkles size={14} />
			AI 自動生成
			<span class={`h-1.5 w-1.5 shrink-0 rounded-full ${health ? 'bg-emerald-400' : 'bg-slate-600'}`}></span>
			{#if health}<span class="text-[10px] text-slate-400">{healthLabel}</span>{/if}
		</button>
		<button type="button" class={btnClass} onclick={onOpenShortcuts} aria-label="ショートカット">
			<Keyboard size={14} />
			?
		</button>
	</div>
</header>

{#if mobileMenuOpen}
	<div
		class="fixed inset-0 z-50 flex items-end bg-black/60 md:hidden"
		role="presentation"
		onclick={() => (mobileMenuOpen = false)}
	>
		<div
			class="w-full max-h-[85dvh] overflow-y-auto rounded-t-2xl border-t border-slate-700 bg-[#121723] p-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] text-slate-100"
			role="dialog"
			aria-modal="true"
			aria-label="メニュー"
			tabindex={-1}
			onclick={(e) => e.stopPropagation()}
			onkeydown={(e) => e.stopPropagation()}
		>
			<div class="mx-auto mb-3 h-1 w-10 rounded-full bg-slate-700"></div>

			<div class="mb-4 flex flex-col gap-2">
				<span class="text-[11px] font-medium text-slate-400">曲名 / アーティスト / YouTube ID</span>
				<input
					value={titleDraft}
					disabled={!project}
					oninput={(e) => (titleDraft = (e.currentTarget as HTMLInputElement).value)}
					onfocus={() => (titleFocused = true)}
					onblur={() => {
						titleFocused = false;
						commitTitle();
					}}
					onkeydown={handleTextFieldKeydown}
					placeholder="タイトル"
					class={`w-full ${fieldClass} py-2 text-sm`}
				/>
				<input
					value={artistDraft}
					disabled={!project}
					oninput={(e) => (artistDraft = (e.currentTarget as HTMLInputElement).value)}
					onfocus={() => (artistFocused = true)}
					onblur={() => {
						artistFocused = false;
						commitArtist();
					}}
					onkeydown={handleTextFieldKeydown}
					placeholder="アーティスト"
					class={`w-full ${fieldClass} py-2 text-sm`}
				/>
				<input
					bind:value={videoUrlInput}
					disabled={!project}
					onfocus={() => (videoUrlFocused = true)}
					onblur={() => {
						videoUrlFocused = false;
						commitVideoUrl();
					}}
					onkeydown={handleTextFieldKeydown}
					placeholder="YouTube / Music URL / videoId"
					class={`w-full ${fieldClass} py-2 text-sm`}
				/>
			</div>

			<div class="grid grid-cols-3 gap-2 text-xs">
				<button
					type="button"
					class="flex flex-col items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-2.5 text-slate-200 active:bg-slate-800"
					onclick={() => {
						mobileMenuOpen = false;
						onOpenImportExport('import');
					}}
				>
					<FileInput size={16} />
					インポート
				</button>
				<button
					type="button"
					class="flex flex-col items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-2.5 text-slate-200 active:bg-slate-800"
					onclick={() => {
						mobileMenuOpen = false;
						onOpenImportExport('export');
					}}
				>
					<FileInput size={16} class="rotate-180" />
					エクスポート
				</button>
				<button
					type="button"
					class="flex flex-col items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-2.5 text-slate-200 active:bg-slate-800"
					onclick={() => {
						mobileMenuOpen = false;
						onOpenShortcuts();
					}}
				>
					<Keyboard size={16} />
					ショートカット
				</button>
			</div>
		</div>
	</div>
{/if}
