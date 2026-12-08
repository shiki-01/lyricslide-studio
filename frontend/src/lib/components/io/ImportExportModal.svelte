<script lang="ts">
	import {
		AlertTriangle,
		Check,
		Clipboard,
		Download,
		FileDown,
		FileUp,
		Sparkles,
		Upload,
		X
	} from '@lucide/svelte';
	import { projectStore } from '$lib/stores/projectStore.svelte';
	import { createLineId } from '$lib/stores/lineOperations';
	import {
		autoFixLines,
		detectFormat,
		exportLyrics,
		extractVideoId,
		importLyrics,
		parseLyricSlideJsonAll,
		validateLines,
		type ExportResult,
		type FormatKind,
		type ImportResult,
		type ValidationIssue
	} from '$lib/formats';
	import type { LyricsData, StudioLyricsLine } from '$lib/types/lyrics';

	export interface ImportExportModalProps {
		open: boolean;
		onClose: () => void;
		/** Tab to switch to whenever the modal transitions from closed to open. */
		initialTab?: 'import' | 'export';
		/** Lyrics text to pre-fill into the import textarea on the next open (e.g. from a file drop). */
		initialText?: string;
		/** Filename associated with `initialText`, used for format auto-detection. */
		initialFilename?: string;
	}

	let { open, onClose, initialTab, initialText, initialFilename }: ImportExportModalProps = $props();

	type ImportFormatChoice = FormatKind | 'auto';

	const IMPORT_FORMATS: { value: ImportFormatChoice; label: string }[] = [
		{ value: 'auto', label: '自動判定' },
		{ value: 'lyricslide-json', label: 'LyricSlide JSON' },
		{ value: 'lrc', label: 'LRC' },
		{ value: 'elrc', label: 'Enhanced LRC' },
		{ value: 'srt', label: 'SRT' },
		{ value: 'vtt', label: 'WebVTT' },
		{ value: 'ass', label: 'ASS / SSA' },
		{ value: 'ttml', label: 'TTML' },
		{ value: 'timeline', label: 'タイムライン (txt)' },
		{ value: 'plain', label: 'プレーン' }
	];

	const EXPORT_FORMATS: { value: FormatKind; label: string }[] = [
		{ value: 'lyricslide-json', label: 'LyricSlide JSON' },
		{ value: 'lrc', label: 'LRC' },
		{ value: 'elrc', label: 'Enhanced LRC' },
		{ value: 'srt', label: 'SRT' },
		{ value: 'vtt', label: 'WebVTT' },
		{ value: 'ass', label: 'ASS' },
		{ value: 'ttml', label: 'TTML' }
	];

	let activeTab = $state<'import' | 'export'>('import');

	// --- Import tab state ---
	let rawText = $state('');
	let filename = $state<string | undefined>(undefined);
	let importFormat = $state<ImportFormatChoice>('auto');
	/** Index into `multiSongCandidates`, not `videoId` — a videoId can be empty or repeated across songs in a multi-song export. */
	let selectedSongIndex = $state(0);
	let isDragging = $state(false);
	let applyFeedback = $state<string | null>(null);

	const multiSongCandidates = $derived<LyricsData[]>(
		(() => {
			if (!rawText.trim()) return [];
			if (importFormat !== 'auto' && importFormat !== 'lyricslide-json') return [];
			if (detectFormat(rawText, filename) !== 'lyricslide-json') return [];
			try {
				return parseLyricSlideJsonAll(rawText);
			} catch {
				return [];
			}
		})()
	);

	// Reset the song pick whenever the candidate list changes (new paste/file), so a stale
	// out-of-range index from a previous, longer list can never silently misselect.
	let lastSongCandidates: LyricsData[] | null = null;
	$effect(() => {
		if (multiSongCandidates !== lastSongCandidates) {
			lastSongCandidates = multiSongCandidates;
			selectedSongIndex = 0;
		}
	});

	function songToImportResult(song: LyricsData): ImportResult {
		return {
			format: 'lyricslide-json',
			lines: song.lines.map((l) => ({
				id: createLineId(),
				timestamp: l.timestamp,
				text: l.text,
				endTimestamp: l.endTimestamp
			})),
			meta: { title: song.title || undefined, artist: song.artist, videoId: song.videoId || undefined }
		};
	}

	const importOutcome = $derived<{ result: ImportResult; issues: ValidationIssue[] } | { error: string } | null>(
		(() => {
			if (!rawText.trim()) return null;
			try {
				const result =
					multiSongCandidates.length > 1
						? songToImportResult(multiSongCandidates[Math.min(selectedSongIndex, multiSongCandidates.length - 1)])
						: importLyrics(rawText, { format: importFormat, filename });
				return { result, issues: validateLines(result.lines) };
			} catch (err) {
				return { error: err instanceof Error ? err.message : String(err) };
			}
		})()
	);

	/**
	 * Replaces only the text of existing lines, in order, keeping each line's own
	 * timestamp/endTimestamp/formatProps untouched. Extra imported lines beyond the
	 * existing count are appended as-is; if there are no existing lines, the import
	 * is taken wholesale.
	 */
	function mergeTextOnly(existing: StudioLyricsLine[], imported: StudioLyricsLine[]): StudioLyricsLine[] {
		if (existing.length === 0) return imported;
		const merged = existing.map((line, i) => {
			const next = imported[i];
			return next ? { ...line, text: next.text } : line;
		});
		if (imported.length > existing.length) {
			merged.push(...imported.slice(existing.length));
		}
		return merged;
	}

	async function handleFiles(files: FileList | null): Promise<void> {
		const file = files?.[0];
		if (!file) return;
		filename = file.name;
		rawText = await file.text();
		applyFeedback = null;
	}

	function onDrop(e: DragEvent): void {
		e.preventDefault();
		isDragging = false;
		void handleFiles(e.dataTransfer?.files ?? null);
	}

	function applyImport(mode: 'overwrite' | 'textOnly'): void {
		if (!importOutcome || 'error' in importOutcome) return;
		const { result } = importOutcome;
		if (mode === 'textOnly' && projectStore.project) {
			const merged = mergeTextOnly(projectStore.lines, result.lines);
			projectStore.replaceLines(merged, 'インポート(テキストのみ)');
			applyFeedback = 'テキストのみプロジェクトに反映しました。';
			return;
		}
		if (projectStore.project) {
			if (result.meta?.title) projectStore.project.title = result.meta.title;
			if (result.meta?.artist) projectStore.project.artist = result.meta.artist;
			if (result.meta?.videoId) projectStore.project.videoId = result.meta.videoId;
			projectStore.replaceLines(result.lines, 'インポートで上書き');
			void projectStore.saveNow();
		} else {
			projectStore.createNewProject({
				title: result.meta?.title || 'Untitled Project',
				artist: result.meta?.artist,
				videoId: result.meta?.videoId ?? '',
				lines: result.lines
			});
		}
		applyFeedback = '現在のプロジェクトに反映しました。';
	}

	// --- Export tab state ---
	let exportFormat = $state<FormatKind>('lyricslide-json');
	let lrcDigits = $state<2 | 3>(3);
	let includeWords = $state(true);
	let copyFeedback = $state(false);
	let videoIdInput = $state('');

	const exportResult = $derived<ExportResult | null>(
		(() => {
			if (!projectStore.project) return null;
			return exportLyrics(
				exportFormat,
				{
					videoId: projectStore.project.videoId,
					title: projectStore.project.title,
					artist: projectStore.project.artist,
					album: projectStore.project.album,
					lines: projectStore.lines
				},
				{ digits: lrcDigits, includeWords }
			);
		})()
	);

	const exportIssues = $derived<ValidationIssue[]>(projectStore.project ? validateLines(projectStore.lines) : []);
	const exportErrorCount = $derived(exportIssues.filter((i) => i.severity === 'error').length);

	function autoFixExport(): void {
		if (!projectStore.project) return;
		projectStore.replaceLines(autoFixLines(projectStore.lines), 'エクスポート前の自動修正');
	}

	function applyVideoIdFromUrl(): void {
		if (!projectStore.project) return;
		const id = extractVideoId(videoIdInput);
		if (!id) return;
		projectStore.project.videoId = id;
		void projectStore.saveNow();
		videoIdInput = '';
	}

	async function copyExportToClipboard(): Promise<void> {
		if (!exportResult) return;
		try {
			await navigator.clipboard.writeText(exportResult.content);
			copyFeedback = true;
			setTimeout(() => (copyFeedback = false), 1500);
		} catch {
			// Clipboard API unavailable (insecure context / permissions) — the textarea remains selectable as a fallback.
		}
	}

	function downloadExport(): void {
		if (!exportResult) return;
		const blob = new Blob([exportResult.content], { type: exportResult.mimeType });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = exportResult.filename;
		a.click();
		URL.revokeObjectURL(url);
	}

	function handleKeydown(e: KeyboardEvent): void {
		if (e.key === 'Escape') onClose();
	}

	$effect(() => {
		if (!open) return;
		window.addEventListener('keydown', handleKeydown);
		return () => window.removeEventListener('keydown', handleKeydown);
	});

	// Apply the requested initial tab/text on each closed -> open transition.
	let wasOpen = $state(false);
	$effect(() => {
		if (open && !wasOpen) {
			if (initialTab) activeTab = initialTab;
			if (initialText !== undefined) {
				rawText = initialText;
				filename = initialFilename;
				importFormat = 'auto';
			}
		}
		wasOpen = open;
	});
</script>

{#if open}
	<div
		class="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 md:items-center md:p-4"
		onclick={onClose}
		role="presentation"
	>
		<div
			class="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-slate-800 bg-slate-900 shadow-xl md:max-h-[85vh] md:rounded-lg"
			onclick={(e) => e.stopPropagation()}
			onkeydown={(e) => {
				if (e.key === 'Escape') onClose();
			}}
			role="dialog"
			aria-modal="true"
			aria-label="インポート・エクスポート"
			tabindex="-1"
		>
			<div class="flex items-center justify-between border-b border-slate-800 px-4 py-3">
				<div class="flex gap-1.5">
					<button
						type="button"
						class={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
							activeTab === 'import' ? 'bg-cyan-400/10 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
						}`}
						onclick={() => (activeTab = 'import')}
					>
						<FileUp size={15} />
						インポート
					</button>
					<button
						type="button"
						class={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
							activeTab === 'export' ? 'bg-cyan-400/10 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
						}`}
						onclick={() => (activeTab = 'export')}
					>
						<FileDown size={15} />
						エクスポート
					</button>
				</div>
				<button type="button" class="text-slate-500 hover:text-slate-200" onclick={onClose} aria-label="閉じる">
					<X size={18} />
				</button>
			</div>

			<div class="flex-1 overflow-y-auto p-4">
				{#if activeTab === 'import'}
					<div class="flex flex-col gap-3">
						<div
							class={`flex flex-col items-center justify-center gap-1.5 rounded-md border-2 border-dashed p-6 text-center transition-colors ${
								isDragging ? 'border-cyan-400 bg-cyan-400/5' : 'border-slate-700'
							}`}
							role="group"
							aria-label="ファイルドロップ領域"
							ondragover={(e) => {
								e.preventDefault();
								isDragging = true;
							}}
							ondragleave={() => (isDragging = false)}
							ondrop={onDrop}
						>
							<Upload size={24} class="text-slate-500" />
							<div class="text-sm text-slate-400">ここにファイルをドラッグ＆ドロップ</div>
							<label
								class="cursor-pointer rounded-md border border-slate-700 bg-slate-800 px-3 py-1 text-xs text-slate-300 hover:bg-slate-700"
							>
								ファイルを選択
								<input
									type="file"
									class="hidden"
									accept=".json,.lrc,.srt,.vtt,.ass,.ssa,.ttml,.xml,.txt"
									onchange={(e) => void handleFiles(e.currentTarget.files)}
								/>
							</label>
							{#if filename}
								<div class="text-[11px] text-slate-500">{filename}</div>
							{/if}
						</div>

						<textarea
							value={rawText}
							oninput={(e) => {
								rawText = (e.currentTarget as HTMLTextAreaElement).value;
								filename = undefined;
							}}
							rows={6}
							placeholder="またはここに歌詞/字幕テキストを貼り付け"
							class="w-full resize-none rounded-md border border-slate-700 bg-slate-950 p-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-400/60 focus:outline-none"
						></textarea>

						<label class="flex items-center gap-2 text-xs text-slate-400">
							<span class="shrink-0">形式</span>
							<select
								bind:value={importFormat}
								class="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-200"
							>
								{#each IMPORT_FORMATS as f (f.value)}
									<option value={f.value}>{f.label}</option>
								{/each}
							</select>
						</label>

						{#if multiSongCandidates.length > 1}
							<div class="rounded-md border border-slate-700 bg-slate-950/60 p-2">
								<div class="mb-1.5 text-xs text-slate-400">複数曲を検出しました。取り込む曲を選択してください:</div>
								<div class="flex flex-col gap-1">
									{#each multiSongCandidates as song, i (i)}
										<label class="flex items-center gap-2 rounded px-1.5 py-1 text-xs text-slate-200 hover:bg-slate-800">
											<input
												type="radio"
												name="song-pick"
												value={i}
												checked={selectedSongIndex === i}
												onchange={() => (selectedSongIndex = i)}
											/>
											{song.title || '(無題)'} — {song.artist ?? '不明なアーティスト'} ({song.lines.length}行)
										</label>
									{/each}
								</div>
							</div>
						{/if}

						{#if importOutcome && 'error' in importOutcome}
							<div class="flex items-center gap-1.5 rounded-md border border-rose-400/40 bg-rose-400/10 p-2 text-xs text-rose-300">
								<AlertTriangle size={13} />
								{importOutcome.error}
							</div>
						{:else if importOutcome}
							{@const { result, issues } = importOutcome}
							<div class="rounded-md border border-slate-700 bg-slate-950/60 p-2 text-xs text-slate-300">
								<div>検出形式: <span class="text-cyan-300">{result.format}</span> / 行数: {result.lines.length}</div>
								{#if result.meta}
									<div class="mt-1 text-slate-400">
										{result.meta.title ? `タイトル: ${result.meta.title}` : ''}
										{result.meta.artist ? ` / アーティスト: ${result.meta.artist}` : ''}
										{result.meta.videoId ? ` / videoId: ${result.meta.videoId}` : ''}
									</div>
								{/if}
								{#if issues.length > 0}
									<div class="mt-1 flex items-center gap-1 text-amber-400">
										<AlertTriangle size={12} />
										警告 {issues.length}件
									</div>
								{/if}
							</div>

							<div class="flex gap-1.5">
								<button
									type="button"
									class="flex-1 rounded-md border border-cyan-400/60 bg-cyan-400/10 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-400/20"
									onclick={() => applyImport('overwrite')}
								>
									現在のプロジェクトに反映（上書き）
								</button>
								<button
									type="button"
									class="flex-1 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
									disabled={!projectStore.project}
									onclick={() => applyImport('textOnly')}
								>
									歌詞のみ反映
								</button>
							</div>
							{#if applyFeedback}
								<div class="flex items-center gap-1 text-xs text-emerald-400">
									<Check size={12} />
									{applyFeedback}
								</div>
							{/if}
						{/if}
					</div>
				{:else}
					<div class="flex flex-col gap-3">
						{#if !projectStore.project}
							<div class="text-sm text-slate-400">プロジェクトが読み込まれていません。</div>
						{:else}
							<div class="flex flex-wrap gap-1.5">
								{#each EXPORT_FORMATS as f (f.value)}
									<button
										type="button"
										class={`rounded-md border px-2 py-1 text-xs transition-colors ${
											exportFormat === f.value
												? 'border-cyan-400/60 bg-cyan-400/10 text-cyan-300'
												: 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
										}`}
										onclick={() => (exportFormat = f.value)}
									>
										{f.label}
									</button>
								{/each}
							</div>

							{#if exportFormat === 'lrc' || exportFormat === 'elrc'}
								<label class="flex items-center gap-2 text-xs text-slate-400">
									<span>タイムスタンプ桁数</span>
									<select
										bind:value={lrcDigits}
										class="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-200"
									>
										<option value={2}>2桁</option>
										<option value={3}>3桁</option>
									</select>
								</label>
							{/if}

							{#if exportFormat === 'lyricslide-json'}
								<label class="flex items-center gap-2 text-xs text-slate-400">
									<input type="checkbox" bind:checked={includeWords} class="accent-cyan-400" />
									<span>単語タイムスタンプ（単語追従）を含める（LyricSlide / ytm-rs 対応）</span>
								</label>
							{/if}

							{#if exportFormat === 'lyricslide-json' && !projectStore.project.videoId}
								<div class="flex flex-col gap-1.5 rounded-md border border-amber-400/40 bg-amber-400/10 p-2 text-xs text-amber-300">
									<div class="flex items-center gap-1.5">
										<AlertTriangle size={13} />
										videoId が空です（本家ビューワは videoId でキャッシュを検索します）。
									</div>
									<div class="flex gap-1.5">
										<input
											bind:value={videoIdInput}
											placeholder="YouTube / YouTube Music URL または videoId"
											class="flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500"
										/>
										<button
											type="button"
											class="rounded-md border border-amber-400/60 bg-amber-400/10 px-2 py-1 text-xs text-amber-300 hover:bg-amber-400/20"
											onclick={applyVideoIdFromUrl}
										>
											抽出して設定
										</button>
									</div>
								</div>
							{/if}

							{#if exportErrorCount > 0}
								<div class="flex items-center justify-between gap-2 rounded-md border border-rose-400/40 bg-rose-400/10 p-2 text-xs text-rose-300">
									<span class="flex items-center gap-1.5"><AlertTriangle size={13} />検証エラー {exportErrorCount}件</span>
									<button
										type="button"
										class="flex items-center gap-1 rounded-md border border-rose-400/60 bg-rose-400/10 px-2 py-1 text-rose-200 hover:bg-rose-400/20"
										onclick={autoFixExport}
									>
										<Sparkles size={12} />
										ワンクリック自動修正
									</button>
								</div>
							{/if}

							{#if exportResult}
								{#if exportResult.droppedFeatures.length > 0}
									<div class="flex flex-wrap gap-1.5">
										{#each exportResult.droppedFeatures as feature (feature)}
											<span class="rounded-full border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 text-[10px] text-amber-300">
												省略: {feature}
											</span>
										{/each}
									</div>
								{/if}

								<textarea
									readonly
									rows={10}
									value={exportResult.content}
									class="w-full resize-none rounded-md border border-slate-700 bg-slate-950 p-2 font-mono text-[11px] text-slate-200"
								></textarea>

								<div class="flex gap-1.5">
									<button
										type="button"
										class="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
										onclick={() => void copyExportToClipboard()}
									>
										{#if copyFeedback}
											<Check size={13} class="text-emerald-400" />
											コピーしました
										{:else}
											<Clipboard size={13} />
											クリップボードにコピー
										{/if}
									</button>
									<button
										type="button"
										class="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-cyan-400/60 bg-cyan-400/10 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-400/20"
										onclick={downloadExport}
									>
										<Download size={13} />
										ファイルをダウンロード
									</button>
								</div>
							{/if}
						{/if}
					</div>
				{/if}
			</div>
		</div>
	</div>
{/if}
