<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { AudioWaveform, Hand, ListMusic, MonitorPlay, Pause, Pencil, Play } from '@lucide/svelte';
	import AutoAlignModal from '$lib/components/ai/AutoAlignModal.svelte';
	import BatchToolsBar from '$lib/components/editor/BatchToolsBar.svelte';
	import LineInspector from '$lib/components/editor/LineInspector.svelte';
	import LyricsTable from '$lib/components/editor/LyricsTable.svelte';
	import ShortcutsModal from '$lib/components/editor/ShortcutsModal.svelte';
	import ImportExportModal from '$lib/components/io/ImportExportModal.svelte';
	import PreviewPanel from '$lib/components/preview/PreviewPanel.svelte';
	import ProjectDrawer from '$lib/components/project/ProjectDrawer.svelte';
	import StudioHeader from '$lib/components/StudioHeader.svelte';
	import TapSyncPanel from '$lib/components/tapsync/TapSyncPanel.svelte';
	import TimelinePanel from '$lib/components/timeline/TimelinePanel.svelte';
	import ToastContainer from '$lib/components/ToastContainer.svelte';
	import { checkHealth, fetchAudioBlob, uploadAudio } from '$lib/api/backendClient';
	import { formatMsToTimestamp } from '$lib/formats/timestamp';
	import { getAudioBlob, saveAudioBlob } from '$lib/storage/indexedDb';
	import { playbackStore } from '$lib/stores/playbackStore.svelte';
	import { projectStore } from '$lib/stores/projectStore.svelte';
	import { settingsStore } from '$lib/stores/settingsStore.svelte';
	import { timelineStore } from '$lib/stores/timelineStore.svelte';
	import { toastStore } from '$lib/stores/toastStore.svelte';
	import type { HealthResponse } from '$lib/types/api';

	type RightTab = 'preview' | 'inspector' | 'tapsync';
	type MobileTab = 'lyrics' | 'preview' | 'edit' | 'tapsync';

	const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'webm', 'opus']);
	const VIDEO_EXTS = new Set(['mp4', 'mkv', 'mov', 'avi']);
	const LYRICS_EXTS = new Set(['json', 'lrc', 'srt', 'vtt', 'ass', 'ssa', 'ttml', 'xml', 'txt']);

	// --- Top-level UI state ---
	let health = $state<HealthResponse | null>(null);
	let rightTab = $state<RightTab>('preview');

	let projectDrawerOpen = $state(false);
	let importExportOpen = $state(false);
	let importExportInitialTab = $state<'import' | 'export' | undefined>(undefined);
	let importExportInitialText = $state<string | undefined>(undefined);
	let importExportInitialFilename = $state<string | undefined>(undefined);
	let autoAlignOpen = $state(false);
	let shortcutsOpen = $state(false);

	// --- Resizable split layout ---
	let workspaceEl: HTMLDivElement | undefined = $state();
	let topRowEl: HTMLDivElement | undefined = $state();
	let topHeightPct = $state(55);
	let leftWidthPct = $state(58);

	// --- Mobile layout (< md): single-pane tab switcher + collapsible timeline drawer ---
	let isMobile = $state(false);
	let mobileTab = $state<MobileTab>('lyrics');
	let mobileTimelineOpen = $state(false);

	const showLyricsPane = $derived(!isMobile || mobileTab === 'lyrics');
	const showRightPane = $derived(!isMobile || mobileTab !== 'lyrics');
	const showPreview = $derived(isMobile ? mobileTab === 'preview' : rightTab === 'preview');
	const showInspector = $derived(isMobile ? mobileTab === 'edit' : rightTab === 'inspector');
	const showTapSync = $derived(isMobile ? mobileTab === 'tapsync' : rightTab === 'tapsync');
	const showTimelinePane = $derived(!isMobile || mobileTimelineOpen);

	const mobileSeekPct = $derived(
		playbackStore.durationMs > 0 ? (playbackStore.currentMs / playbackStore.durationMs) * 100 : 0
	);

	function handleMobileSeek(e: Event): void {
		const pct = Number((e.currentTarget as HTMLInputElement).value);
		if (playbackStore.durationMs > 0) playbackStore.seek((pct / 100) * playbackStore.durationMs);
	}

	// --- Window-wide drag & drop ---
	let dragDepth = $state(0);
	const isDraggingFiles = $derived(dragDepth > 0);

	let audioFileInputEl: HTMLInputElement | undefined = $state();
	let timelinePanelRef: TimelinePanel | undefined = $state();

	function clampNum(n: number, min: number, max: number): number {
		return Math.max(min, Math.min(max, n));
	}

	// Tracks the `md` breakpoint so layout/visibility decisions live in one place
	// (JS) instead of being split across Tailwind responsive classes and component
	// state — avoids ever mounting two instances of a stateful panel (e.g. TapSyncPanel).
	onMount(() => {
		const mq = window.matchMedia('(max-width: 767px)');
		const update = () => (isMobile = mq.matches);
		update();
		mq.addEventListener('change', update);
		return () => mq.removeEventListener('change', update);
	});

	// --- Startup / teardown ---
	onMount(() => {
		let disposed = false;
		(async () => {
			await settingsStore.load();
			const loaded = await projectStore.loadLastProject();
			if (!loaded) {
				projectStore.createNewProject({ title: '新しいプロジェクト' });
			}
			const result = await checkHealth(settingsStore.backendUrl);
			if (!disposed) health = result;
		})();
		return () => {
			disposed = true;
		};
	});

	onDestroy(() => {
		playbackStore.dispose();
		projectStore.dispose();
	});

	async function refreshHealth(): Promise<void> {
		health = await checkHealth(settingsStore.backendUrl);
	}

	// --- Keep playbackStore's loaded audio in sync with the active project ---
	let lastSyncedProjectId: string | null = null;
	$effect(() => {
		const id = projectStore.project?.id ?? null;
		if (id === lastSyncedProjectId) return;
		lastSyncedProjectId = id;
		void syncPlaybackWithProject(id);
	});

	async function syncPlaybackWithProject(projectId: string | null): Promise<void> {
		playbackStore.clearAudio();
		if (!projectId) return;
		const [original, vocals] = await Promise.all([
			getAudioBlob(projectId, 'original'),
			getAudioBlob(projectId, 'vocals')
		]);
		try {
			if (original) await playbackStore.loadOriginalAudio(original);
			if (vocals) await playbackStore.loadVocalsAudio(vocals);
		} catch {
			// Corrupt/undecodable cached audio: leave playback empty rather than failing startup.
		}
	}

	function handleAudioCacheCleared(projectId: string): void {
		if (projectId === projectStore.project?.id) {
			playbackStore.clearAudio();
		}
	}

	// --- Persisting newly loaded original audio against the active project ---
	async function persistOriginalAudio(blob: Blob, durationMs: number, filename?: string): Promise<void> {
		const project = projectStore.project;
		if (!project) return;
		await saveAudioBlob(project.id, 'original', blob);
		projectStore.updateProjectMeta({
			audioFileName: filename ?? project.audioFileName,
			audioMimeType: blob.type || project.audioMimeType,
			audioSizeBytes: blob.size,
			durationMs: durationMs || project.durationMs
		});
	}

	async function extractAudioViaBackend(file: File): Promise<void> {
		if (!health) {
			toastStore.push(
				'error',
				'動画ファイルからの音声抽出にはローカル AI バックエンドが必要です。'
			);
			return;
		}
		try {
			toastStore.push('info', `${file.name} から音声を抽出しています…`);
			const uploadRes = await uploadAudio(settingsStore.backendUrl, file, file.name);
			const blob = await fetchAudioBlob(settingsStore.backendUrl, uploadRes.sourceUrl);
			const result = await playbackStore.loadOriginalAudio(blob);
			await persistOriginalAudio(blob, result.durationMs, file.name);
			toastStore.push('success', `${file.name} から音声を抽出しました`);
		} catch (err) {
			toastStore.push('error', `音声抽出に失敗しました: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleAudioFile(file: File): Promise<void> {
		try {
			const result = await playbackStore.loadOriginalAudio(file);
			await persistOriginalAudio(file, result.durationMs, file.name);
			toastStore.push('success', `${file.name} を読み込みました`);
		} catch {
			await extractAudioViaBackend(file);
		}
	}

	function openImportExportWithText(text: string, filename: string): void {
		importExportInitialTab = 'import';
		importExportInitialText = text;
		importExportInitialFilename = filename;
		importExportOpen = true;
	}

	async function handleLyricsFile(file: File): Promise<void> {
		const text = await file.text();
		openImportExportWithText(text, file.name);
	}

	function extOf(name: string): string {
		const idx = name.lastIndexOf('.');
		return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
	}

	async function ingestFile(file: File): Promise<void> {
		const ext = extOf(file.name);
		if (VIDEO_EXTS.has(ext)) {
			await extractAudioViaBackend(file);
			return;
		}
		if (AUDIO_EXTS.has(ext) || file.type.startsWith('audio/')) {
			await handleAudioFile(file);
			return;
		}
		if (LYRICS_EXTS.has(ext) || file.type.startsWith('text/')) {
			await handleLyricsFile(file);
			return;
		}
		if (file.type.startsWith('video/')) {
			await extractAudioViaBackend(file);
			return;
		}
		// Unknown extension: best-effort as audio, with backend fallback on decode failure.
		await handleAudioFile(file);
	}

	// --- Header actions ---
	function openAudioPicker(): void {
		audioFileInputEl?.click();
	}

	async function handleAudioFileInputChange(e: Event): Promise<void> {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (file) await ingestFile(file);
	}

	function openImportExportDefault(tab?: 'import' | 'export'): void {
		importExportInitialTab = tab;
		importExportInitialText = undefined;
		importExportInitialFilename = undefined;
		importExportOpen = true;
	}

	function handleSwitchToTapSync(): void {
		autoAlignOpen = false;
		rightTab = 'tapsync';
	}

	// --- Window-wide drag & drop overlay ---
	function hasFiles(e: DragEvent): boolean {
		return Array.from(e.dataTransfer?.types ?? []).includes('Files');
	}

	function handleWindowDragEnter(e: DragEvent): void {
		if (!hasFiles(e)) return;
		e.preventDefault();
		dragDepth += 1;
	}

	function handleWindowDragOver(e: DragEvent): void {
		if (!hasFiles(e)) return;
		e.preventDefault();
	}

	function handleWindowDragLeave(e: DragEvent): void {
		if (!hasFiles(e)) return;
		dragDepth = Math.max(0, dragDepth - 1);
	}

	async function handleWindowDrop(e: DragEvent): Promise<void> {
		if (!hasFiles(e)) return;
		e.preventDefault();
		dragDepth = 0;
		const files = Array.from(e.dataTransfer?.files ?? []);
		for (const file of files) {
			await ingestFile(file);
		}
	}

	// --- Resizable split layout ---
	function startVerticalResize(e: PointerEvent): void {
		e.preventDefault();
		const startY = e.clientY;
		const startPct = topHeightPct;
		const containerHeight = workspaceEl?.clientHeight ?? 0;
		const minBottomPx = 220;

		function onMove(ev: PointerEvent): void {
			if (containerHeight <= 0) return;
			const deltaPct = ((ev.clientY - startY) / containerHeight) * 100;
			const maxTopPct = 100 - (minBottomPx / containerHeight) * 100;
			topHeightPct = clampNum(startPct + deltaPct, 20, Math.min(85, maxTopPct));
		}
		function onUp(): void {
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
		}
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
	}

	function handleVerticalResizeKeydown(e: KeyboardEvent): void {
		if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
		e.preventDefault();
		e.stopPropagation();
		const containerHeight = workspaceEl?.clientHeight ?? 0;
		const minBottomPx = 220;
		const maxTopPct = containerHeight > 0 ? 100 - (minBottomPx / containerHeight) * 100 : 85;
		const delta = e.key === 'ArrowUp' ? -2 : 2;
		topHeightPct = clampNum(topHeightPct + delta, 20, Math.min(85, maxTopPct));
	}

	function startHorizontalResize(e: PointerEvent): void {
		e.preventDefault();
		const startX = e.clientX;
		const startPct = leftWidthPct;
		const containerWidth = topRowEl?.clientWidth ?? 0;

		function onMove(ev: PointerEvent): void {
			if (containerWidth <= 0) return;
			const deltaPct = ((ev.clientX - startX) / containerWidth) * 100;
			leftWidthPct = clampNum(startPct + deltaPct, 25, 80);
		}
		function onUp(): void {
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
		}
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
	}

	function handleHorizontalResizeKeydown(e: KeyboardEvent): void {
		if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
		e.preventDefault();
		e.stopPropagation();
		const delta = e.key === 'ArrowLeft' ? -2 : 2;
		leftWidthPct = clampNum(leftWidthPct + delta, 25, 80);
	}

	// --- Global keyboard shortcuts ---
	function isTypingTarget(target: EventTarget | null): boolean {
		if (!(target instanceof HTMLElement)) return false;
		if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
		return target.isContentEditable;
	}

	function isAnyModalOpen(): boolean {
		return projectDrawerOpen || importExportOpen || autoAlignOpen || shortcutsOpen;
	}

	function closeTopModal(): boolean {
		if (shortcutsOpen) {
			shortcutsOpen = false;
			return true;
		}
		// autoAlignOpen is intentionally not handled here: AutoAlignModal owns its
		// own Escape handler, which refuses to close while a job is running.
		if (importExportOpen) {
			importExportOpen = false;
			return true;
		}
		if (projectDrawerOpen) {
			projectDrawerOpen = false;
			return true;
		}
		return false;
	}

	function handleKeydown(e: KeyboardEvent): void {
		const cmd = e.ctrlKey || e.metaKey;

		if (e.key === 'Escape') {
			if (closeTopModal()) e.preventDefault();
			return;
		}

		if (cmd && e.key.toLowerCase() === 's') {
			e.preventDefault();
			void projectStore.saveNow().then(() => toastStore.push('success', 'プロジェクトを保存しました'));
			return;
		}

		if (isTypingTarget(e.target) || isAnyModalOpen()) return;

		const key = e.key;
		const lower = key.toLowerCase();

		if (key === ' ') {
			e.preventDefault();
			void playbackStore.togglePlay();
			return;
		}

		if (key === 'ArrowLeft' || key === 'ArrowRight') {
			e.preventDefault();
			const sign = key === 'ArrowLeft' ? -1 : 1;
			const magnitude = e.shiftKey ? 50 : cmd ? 5000 : 1000;
			playbackStore.seekRelative(sign * magnitude);
			return;
		}

		if (key === 'ArrowUp' || key === 'ArrowDown') {
			e.preventDefault();
			const lines = projectStore.lines;
			if (lines.length === 0) return;
			const currentIdx = projectStore.activeLineId
				? lines.findIndex((l) => l.id === projectStore.activeLineId)
				: -1;
			const nextIdx =
				currentIdx === -1 ? 0 : clampNum(currentIdx + (key === 'ArrowUp' ? -1 : 1), 0, lines.length - 1);
			projectStore.selectLine(lines[nextIdx].id, 'replace');
			return;
		}

		if (key === 'Home') {
			e.preventDefault();
			playbackStore.seek(0);
			return;
		}

		if (cmd && lower === 'a') {
			e.preventDefault();
			projectStore.selectAll();
			return;
		}

		if (key === 'Delete' || key === 'Backspace') {
			e.preventDefault();
			projectStore.deleteSelectedLines();
			return;
		}

		if (!cmd && !e.altKey && lower === 'i') {
			const line = projectStore.activeLine;
			if (line) {
				projectStore.moveOrResizeLine(
					line.id,
					playbackStore.currentMs,
					line.endTimestamp ?? null,
					undefined,
					'開始時刻をセット'
				);
			}
			return;
		}

		if (!cmd && !e.altKey && lower === 'o') {
			const line = projectStore.activeLine;
			if (line) {
				projectStore.moveOrResizeLine(
					line.id,
					line.timestamp,
					playbackStore.currentMs,
					undefined,
					'終了時刻をセット'
				);
			}
			return;
		}

		if (!cmd && !e.altKey && lower === 'r') {
			timelinePanelRef?.toggleSelectedLineLoop();
			return;
		}

		if (!cmd && !e.altKey && lower === 's') {
			const line = projectStore.activeLine;
			if (line) projectStore.splitLine(line.id, playbackStore.currentMs);
			return;
		}

		if (!cmd && !e.altKey && lower === 'm') {
			projectStore.mergeSelectedLines();
			return;
		}

		if (cmd && lower === 'c') {
			e.preventDefault();
			if (projectStore.copySelection()) toastStore.push('success', '選択行をコピーしました');
			return;
		}

		if (cmd && lower === 'v') {
			e.preventDefault();
			if (e.shiftKey) {
				const ids = projectStore.pasteTimingOnly(playbackStore.currentMs);
				if (ids.length > 0) toastStore.push('success', 'タイミングのみ貼り付けました');
			} else {
				const ids = projectStore.pasteAtPlayhead(playbackStore.currentMs);
				if (ids.length > 0) toastStore.push('success', '貼り付けました');
			}
			return;
		}

		if (cmd && lower === 'z') {
			e.preventDefault();
			if (e.shiftKey) projectStore.redo();
			else projectStore.undo();
			return;
		}

		if (cmd && lower === 'y') {
			e.preventDefault();
			projectStore.redo();
			return;
		}

		if (key === '+' || key === '=') {
			e.preventDefault();
			timelineStore.zoomBy(0.8);
			return;
		}

		if (key === '-') {
			e.preventDefault();
			timelineStore.zoomBy(1.25);
			return;
		}

		if (key === '?') {
			e.preventDefault();
			shortcutsOpen = !shortcutsOpen;
			return;
		}
	}
</script>

<svelte:window
	onkeydown={handleKeydown}
	ondragenter={handleWindowDragEnter}
	ondragover={handleWindowDragOver}
	ondragleave={handleWindowDragLeave}
	ondrop={(e) => void handleWindowDrop(e)}
/>

<input
	bind:this={audioFileInputEl}
	type="file"
	accept="audio/*,video/*"
	class="hidden"
	onchange={(e) => void handleAudioFileInputChange(e)}
/>

<div class="flex h-[100dvh] flex-col overflow-hidden overflow-x-hidden bg-[var(--color-studio-bg)] text-[var(--color-studio-text)]">
	<StudioHeader
		{health}
		onOpenProjectDrawer={() => (projectDrawerOpen = true)}
		onOpenAudioPicker={openAudioPicker}
		onOpenImportExport={openImportExportDefault}
		onOpenAutoAlign={() => (autoAlignOpen = true)}
		onOpenShortcuts={() => (shortcutsOpen = true)}
	/>

	<div bind:this={workspaceEl} class="flex min-h-0 flex-1 flex-col overflow-hidden">
		<div
			bind:this={topRowEl}
			class="flex min-h-0 flex-1 overflow-hidden md:flex-none"
			style={isMobile ? undefined : `height:${topHeightPct}%`}
		>
			<div
				class="flex min-w-0 flex-col overflow-hidden"
				class:hidden={!showLyricsPane}
				class:flex-1={isMobile}
				style={isMobile ? undefined : `width:${leftWidthPct}%`}
			>
				{#if !playbackStore.hasAudio}
					<div class="flex shrink-0 items-center justify-center border-b border-slate-800 bg-slate-900/60 px-3 py-1.5 text-center text-[11px] text-slate-400">
						音声ファイルをドロップまたは選択して波形・再生を有効化（音声なしでも編集は可能です）
					</div>
				{/if}
				<BatchToolsBar class="shrink-0" />
				<div class="min-h-0 flex-1 overflow-auto">
					<LyricsTable />
				</div>
			</div>

			<div
				class="hidden w-1 shrink-0 cursor-col-resize bg-slate-800 hover:bg-cyan-400/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400/70 md:block"
				onpointerdown={startHorizontalResize}
				onkeydown={handleHorizontalResizeKeydown}
				role="slider"
				tabindex={0}
				aria-orientation="vertical"
				aria-valuemin={25}
				aria-valuemax={80}
				aria-valuenow={Math.round(leftWidthPct)}
				aria-label="左右のペインをリサイズ"
			></div>

			<div class="flex min-w-0 flex-1 flex-col overflow-hidden" class:hidden={!showRightPane}>
				<div class="hidden shrink-0 border-b border-slate-800 bg-slate-950/60 text-xs md:flex">
					<button
						type="button"
						class={`flex-1 px-3 py-1.5 ${rightTab === 'preview' ? 'border-b-2 border-cyan-400 text-cyan-300' : 'text-slate-400 hover:text-slate-200'}`}
						onclick={() => (rightTab = 'preview')}
					>
						プレビュー
					</button>
					<button
						type="button"
						class={`flex-1 px-3 py-1.5 ${rightTab === 'inspector' ? 'border-b-2 border-cyan-400 text-cyan-300' : 'text-slate-400 hover:text-slate-200'}`}
						onclick={() => (rightTab = 'inspector')}
					>
						インスペクタ
					</button>
					<button
						type="button"
						class={`flex-1 px-3 py-1.5 ${rightTab === 'tapsync' ? 'border-b-2 border-cyan-400 text-cyan-300' : 'text-slate-400 hover:text-slate-200'}`}
						onclick={() => (rightTab = 'tapsync')}
					>
						タップ同期
					</button>
				</div>
				<div class="min-h-0 flex-1 overflow-auto p-2">
					<div class="h-full" class:hidden={!showPreview}>
						<PreviewPanel class="h-full" />
					</div>
					<div class="h-full" class:hidden={!showInspector}>
						<LineInspector class="h-full" />
					</div>
					<div class="h-full" class:hidden={!showTapSync}>
						<TapSyncPanel class="h-full" />
					</div>
				</div>
			</div>
		</div>

		<div
			class="hidden h-1 shrink-0 cursor-row-resize bg-slate-800 hover:bg-cyan-400/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400/70 md:block"
			onpointerdown={startVerticalResize}
			onkeydown={handleVerticalResizeKeydown}
			role="slider"
			tabindex={0}
			aria-orientation="horizontal"
			aria-valuemin={20}
			aria-valuemax={85}
			aria-valuenow={Math.round(topHeightPct)}
			aria-label="上下のペインをリサイズ"
		></div>

		<!-- Mobile-only mini transport bar: sits between the tab content and the collapsible waveform drawer. -->
		<div class="flex shrink-0 items-center gap-2 border-t border-slate-800 bg-slate-950 px-2 py-1 md:hidden">
			<button
				type="button"
				class="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-slate-200 active:bg-slate-800"
				onclick={() => void playbackStore.togglePlay()}
				aria-label={playbackStore.isPlaying ? '一時停止' : '再生'}
			>
				{#if playbackStore.isPlaying}
					<Pause size={20} />
				{:else}
					<Play size={20} />
				{/if}
			</button>
			<span class="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
				{formatMsToTimestamp(playbackStore.currentMs)}
			</span>
			<input
				type="range"
				min="0"
				max="100"
				step="0.1"
				value={mobileSeekPct}
				disabled={playbackStore.durationMs <= 0}
				oninput={handleMobileSeek}
				class="min-w-0 flex-1 accent-cyan-400 disabled:opacity-40"
				aria-label="シークバー"
			/>
			<button
				type="button"
				class={`flex h-11 w-11 shrink-0 items-center justify-center rounded-md active:bg-slate-800 ${
					mobileTimelineOpen ? 'text-cyan-300' : 'text-slate-200'
				}`}
				onclick={() => (mobileTimelineOpen = !mobileTimelineOpen)}
				aria-pressed={mobileTimelineOpen}
				aria-label="波形タイムライン開閉"
			>
				<AudioWaveform size={20} />
			</button>
		</div>

		<!-- Timeline: always-visible flexed pane on desktop; a collapsible ~42dvh drawer on mobile. -->
		<div
			class="overflow-hidden md:min-h-[220px] md:flex-1"
			class:hidden={!showTimelinePane}
			style={isMobile ? 'height:42dvh' : undefined}
		>
			<TimelinePanel bind:this={timelinePanelRef} />
		</div>
	</div>

	<!-- Mobile-only bottom tab bar -->
	<div class="flex shrink-0 border-t border-slate-800 bg-slate-950 pb-[env(safe-area-inset-bottom)] text-[11px] text-slate-400 md:hidden">
		<button
			type="button"
			class={`flex flex-1 flex-col items-center gap-0.5 py-2 ${mobileTab === 'lyrics' ? 'text-cyan-300' : ''}`}
			onclick={() => (mobileTab = 'lyrics')}
			aria-pressed={mobileTab === 'lyrics'}
		>
			<ListMusic size={18} />
			歌詞
		</button>
		<button
			type="button"
			class={`flex flex-1 flex-col items-center gap-0.5 py-2 ${mobileTab === 'preview' ? 'text-cyan-300' : ''}`}
			onclick={() => (mobileTab = 'preview')}
			aria-pressed={mobileTab === 'preview'}
		>
			<MonitorPlay size={18} />
			プレビュー
		</button>
		<button
			type="button"
			class={`flex flex-1 flex-col items-center gap-0.5 py-2 ${mobileTab === 'edit' ? 'text-cyan-300' : ''}`}
			onclick={() => (mobileTab = 'edit')}
			aria-pressed={mobileTab === 'edit'}
		>
			<Pencil size={18} />
			編集
		</button>
		<button
			type="button"
			class={`flex flex-1 flex-col items-center gap-0.5 py-2 ${mobileTab === 'tapsync' ? 'text-cyan-300' : ''}`}
			onclick={() => (mobileTab = 'tapsync')}
			aria-pressed={mobileTab === 'tapsync'}
		>
			<Hand size={18} />
			タップ同期
		</button>
	</div>
</div>

{#if isDraggingFiles}
	<div class="pointer-events-none fixed inset-0 z-[150] flex items-center justify-center bg-cyan-400/10 backdrop-blur-sm">
		<div class="rounded-xl border-2 border-dashed border-cyan-400/70 bg-slate-950/90 px-8 py-6 text-center text-cyan-200">
			<p class="text-sm font-medium">ここにファイルをドロップ</p>
			<p class="mt-1 text-xs text-slate-400">音声・動画・歌詞ファイルを自動で振り分けます</p>
		</div>
	</div>
{/if}

<ProjectDrawer
	open={projectDrawerOpen}
	onClose={() => (projectDrawerOpen = false)}
	onAudioCacheCleared={handleAudioCacheCleared}
/>
<ImportExportModal
	open={importExportOpen}
	onClose={() => (importExportOpen = false)}
	initialTab={importExportInitialTab}
	initialText={importExportInitialText}
	initialFilename={importExportInitialFilename}
/>
<AutoAlignModal
	open={autoAlignOpen}
	onClose={() => (autoAlignOpen = false)}
	{health}
	onRefreshHealth={refreshHealth}
	onSwitchToTapSync={handleSwitchToTapSync}
/>
<ShortcutsModal open={shortcutsOpen} onClose={() => (shortcutsOpen = false)} />

<ToastContainer />
