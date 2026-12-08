<script lang="ts">
	import {
		AlertTriangle,
		Check,
		CheckCircle2,
		Clipboard,
		Cpu,
		Download,
		FileAudio,
		Hand,
		Loader2,
		Play,
		RefreshCw,
		ServerOff,
		Sparkles,
		Square,
		Terminal,
		Wand2,
		X
	} from '@lucide/svelte';
	import {
		cancelAlignJob,
		fetchAudioBlob,
		startAlignJob,
		subscribeJobEvents,
		uploadAudio
	} from '$lib/api/backendClient';
	import { getAudioBlob, saveAudioBlob } from '$lib/storage/indexedDb';
	import { playbackStore } from '$lib/stores/playbackStore.svelte';
	import { projectStore } from '$lib/stores/projectStore.svelte';
	import { settingsStore } from '$lib/stores/settingsStore.svelte';
	import type {
		AlignLineInput,
		AlignMode,
		AlignRequest,
		AlignResult,
		EndTimestampMode,
		EngineType,
		HealthResponse,
		JobEvent,
		WordGranularity
	} from '$lib/types/api';
	import AlignDiffModal, { type AlignDiffMeta } from './AlignDiffModal.svelte';

	export interface AutoAlignModalProps {
		open: boolean;
		onClose: () => void;
		health: HealthResponse | null;
		onRefreshHealth: () => Promise<void>;
		onSwitchToTapSync?: () => void;
	}

	let { open, onClose, health, onRefreshHealth, onSwitchToTapSync }: AutoAlignModalProps = $props();

	type ModalStep = 'setup' | 'running' | 'diff';
	type LyricsSourceMode = 'project' | 'paste';

	const LANGUAGE_PRESETS: { value: string; label: string }[] = [
		{ value: 'ja', label: '日本語 (ja)' },
		{ value: 'en', label: '英語 (en)' },
		{ value: 'auto', label: '自動判定 (auto)' },
		{ value: 'zh', label: '中国語 (zh)' },
		{ value: 'ko', label: '韓国語 (ko)' },
		{ value: '__custom__', label: '任意コードを指定...' }
	];

	const MODEL_OPTIONS: { value: string; label: string }[] = [
		{ value: 'large-v3-turbo', label: 'large-v3-turbo（推奨・高速＆高精度）' },
		{ value: 'medium', label: 'medium（バランス）' },
		{ value: 'large-v3', label: 'large-v3（最高精度・VRAM多め）' },
		{ value: 'small', label: 'small（軽量）' },
		{ value: 'tiny', label: 'tiny（最速・テスト向け）' }
	];

	const ENGINE_OPTIONS: { value: EngineType; label: string; description: string }[] = [
		{
			value: 'stable-ts',
			label: 'stable-ts',
			description: 'Whisper ベース強制アライメント / 文字起こし'
		},
		{
			value: 'ctc-forced-aligner',
			label: 'ctc-forced-aligner',
			description: 'CTC ベース強制アライメント（オプション）'
		}
	];

	const END_TIMESTAMP_OPTIONS: { value: EndTimestampMode; label: string }[] = [
		{ value: 'gap', label: '間奏前のみ付与（推奨 / gap）' },
		{ value: 'always', label: '全行に終了時刻を付与（always）' },
		{ value: 'never', label: '終了時刻を付与しない（never）' }
	];

	interface PipelineStep {
		id: 'upload' | 'demucs' | 'align' | 'post';
		label: string;
	}

	const PIPELINE_STEPS: readonly PipelineStep[] = [
		{ id: 'upload', label: '音声アップロード' },
		{ id: 'demucs', label: 'Demucs ボーカル分離' },
		{ id: 'align', label: 'Whisper 強制アライメント' },
		{ id: 'post', label: '後処理・ボーカル反映' }
	];

	type InstallOs = 'mac' | 'windows' | 'linux';

	interface OsInstallGuide {
		label: string;
		scriptPath: string;
		scriptFilename: string;
		installCommand: string;
		oneLiner: string;
		oneLinerNote: string;
		restartSteps: string[];
	}

	const OS_INSTALL_GUIDES: Record<InstallOs, OsInstallGuide> = {
		mac: {
			label: 'macOS',
			scriptPath: '/scripts/install-backend.sh',
			scriptFilename: 'install-backend.sh',
			installCommand: 'chmod +x install-backend.sh && ./install-backend.sh',
			oneLiner:
				'curl -LsSf https://raw.githubusercontent.com/shiki-01/lyricslide-studio/master/scripts/install-backend.sh | bash',
			oneLinerNote: 'ダウンロードせずターミナルに直接ペーストして実行',
			restartSteps: [
				'Finder で「~/.lyricslide-studio/Start LyricSlide AI.command」をダブルクリック',
				'または ターミナルで ~/.lyricslide-studio/start.sh を実行'
			]
		},
		windows: {
			label: 'Windows',
			scriptPath: '/scripts/install-backend.ps1',
			scriptFilename: 'install-backend.ps1',
			installCommand: 'powershell -ExecutionPolicy Bypass -File install-backend.ps1',
			oneLiner:
				'irm https://raw.githubusercontent.com/shiki-01/lyricslide-studio/master/scripts/install-backend.ps1 | iex',
			oneLinerNote: 'PowerShell に直接ペーストして実行',
			restartSteps: ['「%USERPROFILE%\\.lyricslide-studio\\Start LyricSlide AI.bat」をダブルクリック']
		},
		linux: {
			label: 'Linux',
			scriptPath: '/scripts/install-backend.sh',
			scriptFilename: 'install-backend.sh',
			installCommand: 'chmod +x install-backend.sh && ./install-backend.sh',
			oneLiner:
				'curl -LsSf https://raw.githubusercontent.com/shiki-01/lyricslide-studio/master/scripts/install-backend.sh | bash',
			oneLinerNote: 'ダウンロードせずターミナルに直接ペーストして実行',
			restartSteps: ['~/.lyricslide-studio/start.sh を実行']
		}
	};

	const INSTALL_OS_LIST: InstallOs[] = ['mac', 'windows', 'linux'];

	function detectInstallOs(): InstallOs {
		if (typeof navigator === 'undefined') return 'linux';
		const ua = navigator.userAgent;
		if (/Mac|iPhone|iPad|iPod/.test(ua)) return 'mac';
		if (/Win/.test(ua)) return 'windows';
		return 'linux';
	}

	// --- Step & connection state ---
	let step = $state<ModalStep>('setup');
	let backendUrlInput = $state(settingsStore.backendUrl);
	let isRefreshingHealth = $state(false);
	let copiedCommand = $state<string | null>(null);
	let selectedInstallOs = $state<InstallOs>('linux');

	// --- Alignment form options ---
	let alignMode = $state<AlignMode>('full');
	let wordsOnlyScope = $state<'all' | 'selected'>('selected');
	let granularity = $state<WordGranularity>('word');
	let lyricsSource = $state<LyricsSourceMode>('project');
	let pastedLyrics = $state('');
	let languageChoice = $state('ja');
	let customLanguage = $state('');
	let model = $state('large-v3-turbo');
	let engine = $state<EngineType>('stable-ts');
	let useDemucs = $state(true);
	let useVad = $state(true);
	let endTimestampMode = $state<EndTimestampMode>('gap');
	let gapThresholdMs = $state(1500);
	let includeWords = $state(true);

	// Optional fallback audio file if user hasn't loaded one into IndexedDB yet
	let fallbackAudioFile = $state<File | null>(null);
	let cachedProjectAudioAvailable = $state<boolean | null>(null);

	// --- Running job state ---
	let activeJobId = $state<string | null>(null);
	let currentStage = $state<string>('uploading');
	let progressPct = $state<number>(0);
	let latestMessage = $state<string>('');
	let recentLogs = $state<string[]>([]);
	let elapsedSeconds = $state<number>(0);
	let isCancelling = $state<boolean>(false);
	let runError = $state<string | null>(null);

	// --- Completed result for Diff step ---
	let completedResult = $state<AlignResult | null>(null);
	let diffMeta = $state<AlignDiffMeta | undefined>(undefined);
	// Line count snapshotted when the job was submitted, so the diff step can detect
	// whether lines were added/removed/reordered while the job was running and, if so,
	// refuse id-less index-fallback matching (which would otherwise attach a proposed
	// row to the wrong, shifted existing line).
	let submittedLineCount = $state(0);
	let diffAllowIndexFallback = $state(true);

	// Non-reactive handles for cleanup
	let unsubscribeEvents: (() => void) | null = null;
	let elapsedTimer: ReturnType<typeof setInterval> | null = null;
	let wasOpen = false;
	let runGeneration = 0;

	const projectLineCount = $derived(projectStore.lines.length);
	const availableEngines = $derived(health?.availableEngines ?? []);
	const demucsAvailable = $derived(health?.demucsAvailable ?? false);
	const effectiveLanguage = $derived(
		languageChoice === '__custom__' ? customLanguage.trim() || 'auto' : languageChoice
	);
	const deviceSummary = $derived.by(() => {
		if (!health) return '';
		if (health.device === 'cuda') {
			return health.gpuName ? `CUDA · ${health.gpuName}` : 'CUDA GPU';
		}
		if (health.device === 'mps') {
			return 'MPS (Apple Silicon)';
		}
		return 'CPU モード';
	});
	const activeAudioLabel = $derived.by(() => {
		if (fallbackAudioFile) return fallbackAudioFile.name;
		if (projectStore.project?.audioFileName) return projectStore.project.audioFileName;
		if (playbackStore.hasOriginalAudio) return 'プロジェクト読み込み済み音源';
		return null;
	});
	const hasReadyAudio = $derived(
		fallbackAudioFile !== null ||
			cachedProjectAudioAvailable === true ||
			playbackStore.hasOriginalAudio
	);
	const isSelectedEngineAvailable = $derived(availableEngines.includes(engine));
	const osGuide = $derived(OS_INSTALL_GUIDES[selectedInstallOs]);
	const selectedLineCount = $derived(projectStore.selectedLineIds.size);
	const hasExistingLines = $derived(projectLineCount > 0);
	const wordsOnlyTargetCount = $derived(
		wordsOnlyScope === 'selected' ? selectedLineCount : projectLineCount
	);
	const canSubmit = $derived(
		health !== null &&
			hasReadyAudio &&
			isSelectedEngineAvailable &&
			(alignMode === 'words-only'
				? wordsOnlyTargetCount > 0
				: lyricsSource === 'paste' || projectLineCount > 0)
	);

	function stopJobResources(): void {
		if (unsubscribeEvents) {
			unsubscribeEvents();
			unsubscribeEvents = null;
		}
		if (elapsedTimer !== null) {
			clearInterval(elapsedTimer);
			elapsedTimer = null;
		}
	}

	function startElapsedTimer(): void {
		if (elapsedTimer !== null) {
			clearInterval(elapsedTimer);
		}
		elapsedSeconds = 0;
		elapsedTimer = setInterval(() => {
			elapsedSeconds += 1;
		}, 1000);
	}

	function appendLog(msg: string): void {
		const trimmed = msg.trim();
		if (!trimmed) return;
		latestMessage = trimmed;
		if (recentLogs[recentLogs.length - 1] !== trimmed) {
			recentLogs = [...recentLogs.slice(-5), trimmed];
		}
	}

	function stageLabel(stage: string | null): string {
		switch (stage) {
			case 'uploading':
				return '音声ファイルをローカルバックエンドへアップロード中';
			case 'queued':
				return 'ジョブ待機中 (queued)';
			case 'preparing_audio':
				return '音声ファイルを正規化中 (FFmpeg)';
			case 'demucs_loading':
				return 'Demucs モデル読込中';
			case 'demucs_running':
				return 'Demucs ボーカル分離を実行中';
			case 'demucs_cached':
				return 'キャッシュ済みボーカル音源を利用';
			case 'align_loading':
				return 'Whisper / stable-ts モデル読込中';
			case 'align_running':
				return '強制アライメント / 文字起こしを実行中';
			case 'postprocessing':
				return '後処理（行マッピング・終了時刻生成）中';
			case 'fetching_vocals':
				return '分離ボーカル音源をブラウザへ読み込み中';
			case 'done':
				return '完了';
			case 'cancelled':
				return 'キャンセルされました';
			case 'error':
				return 'エラーが発生しました';
			default:
				return stage ? `処理中 (${stage})` : '処理中...';
		}
	}

	function pipelineIndexForStage(stage: string | null): number {
		switch (stage) {
			case 'uploading':
			case 'queued':
				return 0;
			case 'preparing_audio':
			case 'demucs_loading':
			case 'demucs_running':
			case 'demucs_cached':
				return 1;
			case 'align_loading':
			case 'align_running':
				return 2;
			case 'postprocessing':
			case 'fetching_vocals':
			case 'done':
				return 3;
			default:
				return 0;
		}
	}

	function formatElapsed(seconds: number): string {
		const mins = Math.floor(seconds / 60);
		const secs = seconds % 60;
		return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
	}

	async function probeProjectAudio(): Promise<void> {
		const projectId = projectStore.project?.id;
		if (!projectId) {
			cachedProjectAudioAvailable = false;
			return;
		}
		try {
			const blob = await getAudioBlob(projectId, 'original');
			cachedProjectAudioAvailable = blob !== undefined;
		} catch {
			cachedProjectAudioAvailable = false;
		}
	}

	$effect(() => {
		if (open && !wasOpen) {
			wasOpen = true;
			step = 'setup';
			backendUrlInput = settingsStore.backendUrl;
			selectedInstallOs = detectInstallOs();
			lyricsSource = projectStore.lines.length > 0 ? 'project' : 'paste';
			alignMode = 'full';
			granularity = 'word';
			wordsOnlyScope = projectStore.selectedLineIds.size > 0 ? 'selected' : 'all';
			runError = null;
			activeJobId = null;
			completedResult = null;
			diffMeta = undefined;
			fallbackAudioFile = null;
			isCancelling = false;
			if (health && !health.demucsAvailable) {
				useDemucs = false;
			}
			void probeProjectAudio();
		} else if (!open && wasOpen) {
			wasOpen = false;
			stopJobResources();
		}
	});

	$effect(() => {
		if (!health) return;
		if (!health.demucsAvailable) {
			useDemucs = false;
		}
		if (
			health.availableEngines.length > 0 &&
			!health.availableEngines.includes(engine)
		) {
			const first = health.availableEngines[0];
			if (first === 'stable-ts' || first === 'ctc-forced-aligner') {
				engine = first;
			}
		}
	});

	$effect(() => {
		return () => {
			stopJobResources();
		};
	});

	async function handleSaveAndReconnect(): Promise<void> {
		settingsStore.setBackendUrl(backendUrlInput);
		backendUrlInput = settingsStore.backendUrl;
		isRefreshingHealth = true;
		try {
			await onRefreshHealth();
		} finally {
			isRefreshingHealth = false;
		}
	}

	async function copyCommand(cmd: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(cmd);
			copiedCommand = cmd;
			setTimeout(() => {
				if (copiedCommand === cmd) copiedCommand = null;
			}, 1800);
		} catch {
			// Ignore clipboard failures in restricted environments.
		}
	}

	function handleSwitchToTapSync(): void {
		onSwitchToTapSync?.();
		onClose();
	}

	async function handleFallbackAudioPick(e: Event): Promise<void> {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		fallbackAudioFile = file;
		runError = null;

		try {
			await playbackStore.loadOriginalAudio(file);
			if (projectStore.project) {
				await saveAudioBlob(projectStore.project.id, 'original', file);
				projectStore.updateProjectMeta({
					audioFileName: file.name,
					audioMimeType: file.type || undefined,
					audioSizeBytes: file.size,
					durationMs: playbackStore.durationMs || projectStore.project.durationMs
				});
				cachedProjectAudioAvailable = true;
			}
		} catch {
			// Even if browser decoding fails (e.g. MKV/unsupported codec), backend FFmpeg can still decode it.
		}
	}

	async function resolveAudioToUpload(): Promise<{ blob: Blob; filename: string }> {
		if (fallbackAudioFile) {
			return { blob: fallbackAudioFile, filename: fallbackAudioFile.name };
		}
		const project = projectStore.project;
		if (project) {
			const stored = await getAudioBlob(project.id, 'original');
			if (stored) {
				return {
					blob: stored,
					filename: project.audioFileName || 'audio.bin'
				};
			}
		}
		throw new Error(
			'アップロード対象の音声ファイルが見つかりません。音声ファイルを選択してから実行してください。'
		);
	}

	async function handleCompletedResult(result: AlignResult): Promise<void> {
		// 1. Reflect VAD segments to projectStore immediately.
		projectStore.setVadSegments(result.vadSegments);
		if (result.durationMs > 0 && projectStore.project && !projectStore.project.durationMs) {
			projectStore.updateProjectMeta({ durationMs: result.durationMs });
		}

		// 2. If Demucs produced separated vocals, fetch and load + persist to IndexedDB automatically.
		let vocalsLoaded = false;
		let vocalsWarning: string | null = null;
		if (result.hasVocals && result.vocalsUrl) {
			currentStage = 'fetching_vocals';
			progressPct = 97;
			appendLog('分離ボーカル音源をダウンロードして波形へ読み込み中...');
			try {
				const vocalsBlob = await fetchAudioBlob(settingsStore.backendUrl, result.vocalsUrl);
				await playbackStore.loadVocalsAudio(vocalsBlob);
				if (projectStore.project) {
					await saveAudioBlob(projectStore.project.id, 'vocals', vocalsBlob);
				}
				vocalsLoaded = true;
			} catch (err) {
				vocalsWarning = `ボーカル音源の自動読込に失敗しました (${err instanceof Error ? err.message : String(err)})`;
			}
		}

		stopJobResources();
		progressPct = 100;
		currentStage = 'done';
		completedResult = result;
		diffAllowIndexFallback = projectStore.lines.length === submittedLineCount;
		diffMeta = {
			engine: result.engine,
			model: result.model,
			durationMs: result.durationMs,
			hasVocals: result.hasVocals,
			vocalsLoaded,
			vocalsWarning,
			vadSegmentCount: result.vadSegments.length
		};
		step = 'diff';
	}

	function handleJobEvent(ev: JobEvent): void {
		if (ev.stage) {
			currentStage = ev.stage;
		}
		if (Number.isFinite(ev.progress)) {
			// Map backend 0..1 progress to 5..95% (leaving 0..5% for upload, 95..100% for vocals fetch).
			const clamped = Math.max(0, Math.min(1, ev.progress));
			progressPct = Math.round(5 + clamped * 90);
		}
		if (ev.message) {
			appendLog(ev.message);
		}

		if (ev.type === 'completed' && ev.result) {
			void handleCompletedResult(ev.result);
			return;
		}

		if (ev.type === 'cancelled') {
			stopJobResources();
			isCancelling = false;
			activeJobId = null;
			runError = 'AI アライメント処理をキャンセルしました。';
			step = 'setup';
			return;
		}

		if (ev.type === 'error') {
			stopJobResources();
			isCancelling = false;
			activeJobId = null;
			runError = ev.error || ev.message || 'AI アライメント中にエラーが発生しました。';
			step = 'setup';
		}
	}

	async function handleStartAlign(): Promise<void> {
		if (!canSubmit) return;

		const myRun = ++runGeneration;
		const baseUrl = settingsStore.backendUrl;
		runError = null;
		isCancelling = false;
		activeJobId = null;
		recentLogs = [];
		progressPct = 2;
		currentStage = 'uploading';
		appendLog('音声ファイルをアップロード中...');
		step = 'running';
		submittedLineCount = projectStore.lines.length;
		startElapsedTimer();

		try {
			const { blob, filename } = await resolveAudioToUpload();
			if (myRun !== runGeneration) return;
			const uploaded = await uploadAudio(baseUrl, blob, filename);
			if (myRun !== runGeneration) return;

			// If backend transcoded a non-Web format (e.g. MKV/WMA), optionally keep playback working.
			if (uploaded.needsTranscode && !playbackStore.hasOriginalAudio && uploaded.sourceUrl) {
				try {
					const webBlob = await fetchAudioBlob(baseUrl, uploaded.sourceUrl);
					if (myRun !== runGeneration) return;
					await playbackStore.loadOriginalAudio(webBlob);
					if (projectStore.project) {
						await saveAudioBlob(projectStore.project.id, 'original', webBlob);
					}
				} catch {
					// Non-fatal: alignment still proceeds on backend.
				}
			}

			if (myRun !== runGeneration) return;
			progressPct = 5;
			currentStage = 'queued';
			appendLog(`音声アップロード完了 (${uploaded.filename})。アライメントジョブを開始します...`);

			const trimmedPaste = pastedLyrics.trim();
			const req: AlignRequest = {
				audioId: uploaded.audioId,
				language: effectiveLanguage,
				model,
				engine,
				mode: alignMode,
				granularity,
				useDemucs: demucsAvailable ? useDemucs : false,
				useVad,
				endTimestampMode,
				gapThresholdMs: Math.max(0, Math.round(Number(gapThresholdMs) || 0))
			};

			if (alignMode === 'words-only') {
				// Line timing stays fixed server-side; `sliceEndTimestamp` tells the backend
				// exactly where to stop listening for this line's words, falling back to the
				// next project line's start (or the track duration for the very last line) so
				// that an open-ended selected line is still sliced correctly.
				const allLines = projectStore.lines;
				const targetIds =
					wordsOnlyScope === 'selected' ? projectStore.selectedLineIds : null;
				const durationFallback =
					playbackStore.durationMs > 0 ? Math.round(playbackStore.durationMs) : null;
				req.lines = allLines.reduce<AlignLineInput[]>((acc, line, idx) => {
					if (targetIds && !targetIds.has(line.id)) return acc;
					const nextLine = allLines[idx + 1];
					acc.push({
						id: line.id,
						text: line.text,
						timestamp: line.timestamp,
						endTimestamp: line.endTimestamp ?? null,
						sliceEndTimestamp: line.endTimestamp ?? nextLine?.timestamp ?? durationFallback
					});
					return acc;
				}, []);
			} else if (lyricsSource === 'project') {
				req.lines = projectStore.lines.map((line) => ({
					id: line.id,
					text: line.text
				}));
			} else if (trimmedPaste.length > 0) {
				req.lyricsText = trimmedPaste;
			}
			// When lyricsSource === 'paste' and trimmedPaste === '', omit both lines & lyricsText -> transcription mode.

			const created = await startAlignJob(baseUrl, req);
			if (myRun !== runGeneration) {
				void cancelAlignJob(baseUrl, created.jobId).catch(() => {});
				return;
			}
			activeJobId = created.jobId;

			unsubscribeEvents = subscribeJobEvents(
				baseUrl,
				created.jobId,
				(ev) => {
					if (myRun !== runGeneration) return;
					handleJobEvent(ev);
				},
				() => {
					if (myRun !== runGeneration) return;
					stopJobResources();
					isCancelling = false;
					activeJobId = null;
					runError =
						'バックエンドとの進捗ストリーム接続が切断されました。バックエンドの状態を確認してください。';
					step = 'setup';
				}
			);
		} catch (err) {
			if (myRun !== runGeneration) return;
			stopJobResources();
			activeJobId = null;
			runError = err instanceof Error ? err.message : String(err);
			step = 'setup';
		}
	}

	async function handleCancelJob(): Promise<void> {
		if (!activeJobId || isCancelling) {
			// Still uploading before jobId exists
			runGeneration += 1;
			stopJobResources();
			runError = '処理を中断しました。';
			step = 'setup';
			return;
		}
		isCancelling = true;
		appendLog('キャンセル要求を送信中（サブプロセスを即時停止しています）...');
		try {
			await cancelAlignJob(settingsStore.backendUrl, activeJobId);
		} catch (err) {
			stopJobResources();
			isCancelling = false;
			activeJobId = null;
			runError = `キャンセル要求に失敗しました: ${err instanceof Error ? err.message : String(err)}`;
			step = 'setup';
		}
	}

	function handleRequestClose(): void {
		if (step === 'running') {
			return;
		}
		stopJobResources();
		onClose();
	}

	function handleWindowKeyDown(e: KeyboardEvent): void {
		if (open && step !== 'diff' && step !== 'running' && e.key === 'Escape') {
			e.preventDefault();
			handleRequestClose();
		}
	}
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

{#if open && step === 'diff' && completedResult}
	<AlignDiffModal
		open={true}
		existingLines={projectStore.lines}
		alignedLines={completedResult.lines}
		meta={diffMeta}
		defaultIncludeWords={includeWords}
		defaultWordsOnly={alignMode === 'words-only'}
		allowIndexFallback={diffAllowIndexFallback}
		onBack={() => {
			step = 'setup';
		}}
		onApply={() => {
			step = 'setup';
			completedResult = null;
		}}
		onClose={() => {
			step = 'setup';
			completedResult = null;
			onClose();
		}}
	/>
{:else if open}
	<div
		role="presentation"
		class="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-xs md:items-center md:p-4"
		onclick={(e) => {
			if (e.target === e.currentTarget && step !== 'running') {
				handleRequestClose();
			}
		}}
	>
		<div
			role="dialog"
			aria-modal="true"
			aria-labelledby="auto-align-modal-title"
			class="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-slate-700 bg-[#121723] text-slate-100 shadow-2xl md:max-h-[90vh] md:rounded-xl"
		>
			<!-- Modal Header -->
			<div
				class="flex items-center justify-between border-b border-slate-800 bg-[#161c2b] px-5 py-3.5"
			>
				<div class="flex items-center gap-2.5">
					<Sparkles class="h-4 w-4 text-emerald-400" />
					<h2 id="auto-align-modal-title" class="text-sm font-semibold">
						AI 自動タイミング生成（強制アライメント）
					</h2>
				</div>
				{#if step !== 'running'}
					<button
						type="button"
						class="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
						aria-label="閉じる"
						onclick={handleRequestClose}
					>
						<X class="h-4 w-4" />
					</button>
				{/if}
			</div>

			<!-- Body -->
			<div class="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
				{#if health === null}
					<!-- Disconnected graceful fallback view -->
					<div class="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-4">
						<div class="flex items-start gap-3">
							<ServerOff class="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
							<div class="min-w-0 space-y-1.5">
								<h3 class="text-sm font-semibold text-amber-200">
									ローカル AI バックエンド未接続
								</h3>
								<p class="text-xs leading-relaxed text-slate-300">
									Demucs ボーカル分離と stable-ts 強制アライメントを使用するには、ローカル PC 上で
									AI バックエンドを起動してください。バックエンド未起動でも、それ以外のすべての機能はブラウザだけで動作します。
								</p>
							</div>
						</div>
					</div>

					<!-- OS-specific no-clone install guide -->
					<section class="space-y-3 rounded-lg border border-slate-800 bg-slate-950/70 p-4">
						<div class="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
							<Terminal class="h-3.5 w-3.5 text-emerald-400" />
							クローン不要セットアップガイド
						</div>

						<!-- OS tabs -->
						<div class="flex gap-1.5 rounded-md border border-slate-800 bg-slate-950/50 p-1">
							{#each INSTALL_OS_LIST as osKey (osKey)}
								<button
									type="button"
									class="flex-1 rounded px-2 py-1.5 text-[11px] font-semibold transition {selectedInstallOs ===
									osKey
										? 'bg-emerald-500 text-slate-950'
										: 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'}"
									onclick={() => (selectedInstallOs = osKey)}
								>
									{OS_INSTALL_GUIDES[osKey].label}
								</button>
							{/each}
						</div>

						<!-- 1. Download -->
						<div class="space-y-1.5">
							<div class="text-[11px] font-semibold text-slate-400">
								① セットアップスクリプトをダウンロード
							</div>
							<a
								href={osGuide.scriptPath}
								download={osGuide.scriptFilename}
								class="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
							>
								<Download class="h-3.5 w-3.5" />
								{osGuide.scriptFilename} をダウンロード
							</a>
						</div>

						<!-- 2. Run commands -->
						<div class="space-y-1.5">
							<div class="text-[11px] font-semibold text-slate-400">② コマンドで実行</div>
							<div class="space-y-2">
								{#each [
									{ cmd: osGuide.installCommand, note: 'ダウンロードしたフォルダ内で実行' },
									{ cmd: osGuide.oneLiner, note: osGuide.oneLinerNote }
								] as item (item.cmd)}
									<div
										class="flex items-center justify-between gap-2 rounded-md border border-slate-800 bg-[#0d111a] px-3 py-2"
									>
										<div class="min-w-0">
											<code class="block break-all font-mono text-xs text-emerald-300"
												>{item.cmd}</code
											>
											<span class="text-[11px] text-slate-400">{item.note}</span>
										</div>
										<button
											type="button"
											class="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 transition hover:bg-slate-800"
											onclick={() => copyCommand(item.cmd)}
										>
											{#if copiedCommand === item.cmd}
												<Check class="h-3 w-3 text-emerald-400" />
												コピー済
											{:else}
												<Clipboard class="h-3 w-3" />
												コピー
											{/if}
										</button>
									</div>
								{/each}
							</div>
						</div>

						<!-- 3. Restart instructions -->
						<div class="space-y-1.5">
							<div class="text-[11px] font-semibold text-slate-400">③ 2回目以降の起動方法</div>
							<ul class="space-y-1 text-xs text-slate-300">
								{#each osGuide.restartSteps as line (line)}
									<li class="flex items-start gap-1.5">
										<span class="mt-0.5 shrink-0 text-emerald-400">・</span>
										<span class="break-all">{line}</span>
									</li>
								{/each}
							</ul>
						</div>
					</section>

					<!-- Backend URL setting & reconnect -->
					<section class="space-y-2 rounded-lg border border-slate-800 bg-slate-950/50 p-4">
						<label for="backend-url-input" class="block text-xs font-semibold text-slate-200">
							バックエンド URL 設定
						</label>
						<div class="flex gap-2">
							<input
								id="backend-url-input"
								type="url"
								bind:value={backendUrlInput}
								placeholder="http://127.0.0.1:8765"
								class="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
							/>
							<button
								type="button"
								disabled={isRefreshingHealth}
								class="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
								onclick={handleSaveAndReconnect}
							>
								<RefreshCw class="h-3.5 w-3.5 {isRefreshingHealth ? 'animate-spin' : ''}" />
								{isRefreshingHealth ? '確認中...' : '再接続'}
							</button>
						</div>
					</section>

					<!-- Pure Web alternative: TapSync -->
					<section
						class="flex flex-col justify-between gap-3 rounded-xl border border-cyan-500/30 bg-cyan-500/[0.06] p-4 sm:flex-row sm:items-center"
					>
						<div class="space-y-1">
							<div class="flex items-center gap-1.5 text-xs font-semibold text-cyan-200">
								<Hand class="h-3.5 w-3.5 text-cyan-400" />
								ローカル AI なしですぐ同期する（純 Web モード）
							</div>
							<p class="text-xs text-slate-300">
								「タップ同期」を使えば、曲を聴きながらキーを押すだけでリアルタイムに歌詞タイミングを高速入力できます。
							</p>
						</div>
						<button
							type="button"
							class="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-cyan-400/50 bg-cyan-500/20 px-3.5 py-2 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/30"
							onclick={handleSwitchToTapSync}
						>
							<Hand class="h-3.5 w-3.5" />
							タップ同期へ移動
						</button>
					</section>
				{:else if step === 'running'}
					<!-- Running view with SSE real-time progress -->
					<div class="space-y-4">
						<div
							class="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/70 px-4 py-3"
						>
							<div class="flex items-center gap-2.5">
								<Loader2 class="h-4 w-4 animate-spin text-emerald-400" />
								<div>
									<div class="text-xs font-semibold text-slate-100">
										{stageLabel(currentStage)}
									</div>
									<div class="text-[11px] text-slate-400">
										{model} · {engine} {useDemucs && demucsAvailable ? '· Demucs ON' : ''}
									</div>
								</div>
							</div>
							<div class="text-right font-mono">
								<div class="text-sm font-semibold text-emerald-300">{progressPct}%</div>
								<div class="text-[11px] text-slate-400">経過 {formatElapsed(elapsedSeconds)}</div>
							</div>
						</div>

						<!-- Progress bar -->
						<div class="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
							<div
								class="h-full rounded-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all duration-300"
								style={`width: ${Math.max(2, Math.min(100, progressPct))}%`}
							></div>
						</div>

						<!-- Stage pipeline steps -->
						<ol class="grid grid-cols-2 gap-2 sm:grid-cols-4">
							{#each PIPELINE_STEPS as pStep, idx (pStep.id)}
								{@const currentIdx = pipelineIndexForStage(currentStage)}
								{@const isSkipped = pStep.id === 'demucs' && (!useDemucs || !demucsAvailable)}
								{@const isDone = !isSkipped && idx < currentIdx}
								{@const isActive = !isSkipped && idx === currentIdx}
								<li
									class="flex items-center gap-2 rounded-lg border px-2.5 py-2 text-[11px] {isSkipped
										? 'border-slate-800/60 bg-slate-950/30 text-slate-600 line-through'
										: isActive
											? 'border-emerald-400/60 bg-emerald-500/10 font-semibold text-emerald-200'
											: isDone
												? 'border-emerald-500/30 bg-slate-900/70 text-emerald-300'
												: 'border-slate-800 bg-slate-950/50 text-slate-500'}"
								>
									{#if isDone}
										<CheckCircle2 class="h-3.5 w-3.5 shrink-0 text-emerald-400" />
									{:else if isActive}
										<Loader2 class="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
									{:else}
										<span
											class="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border border-current text-[9px]"
										>
											{idx + 1}
										</span>
									{/if}
									<span class="truncate">{pStep.label}</span>
								</li>
							{/each}
						</ol>

						<!-- Latest log output -->
						<div class="rounded-lg border border-slate-800 bg-[#0b0f18] p-3">
							<div class="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
								実行ログ
							</div>
							<div class="space-y-1 font-mono text-[11px]">
								{#each recentLogs as log, idx (`${idx}-${log}`)}
									<div
										class={idx === recentLogs.length - 1
											? 'text-emerald-300'
											: 'text-slate-500'}
									>
										{log}
									</div>
								{/each}
								{#if recentLogs.length === 0 && latestMessage}
									<div class="text-emerald-300">{latestMessage}</div>
								{/if}
							</div>
						</div>
					</div>
				{:else}
					<!-- Connected Setup View -->
					<!-- Device & Capability badges -->
					<div
						class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/[0.06] px-3.5 py-2.5"
					>
						<div class="flex flex-wrap items-center gap-2 text-[11px]">
							<span
								class="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 font-medium text-emerald-200"
							>
								<Cpu class="h-3 w-3" />
								{deviceSummary}
							</span>
							<span
								class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 {demucsAvailable
									? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
									: 'border-slate-700 bg-slate-900 text-slate-400'}"
							>
								Demucs {demucsAvailable ? '対応' : '未導入'}
							</span>
							{#each availableEngines as eng (eng)}
								<span
									class="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-slate-300"
								>
									{eng}
								</span>
							{/each}
							{#if !health.ffmpegAvailable}
								<span
									class="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-amber-300"
								>
									<AlertTriangle class="h-3 w-3" />
									FFmpeg 未検出
								</span>
							{/if}
						</div>
						<button
							type="button"
							class="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900/80 px-2 py-1 text-[11px] text-slate-300 transition hover:bg-slate-800"
							onclick={handleSaveAndReconnect}
							disabled={isRefreshingHealth}
							title="バックエンド状態を再取得"
						>
							<RefreshCw class="h-3 w-3 {isRefreshingHealth ? 'animate-spin' : ''}" />
							更新
						</button>
					</div>

					<!-- Generation mode: full (lines + words) vs words-only (line timing pinned) -->
					<section class="space-y-2">
						<div class="text-xs font-semibold text-slate-200">生成モード</div>
						<div class="grid gap-2 sm:grid-cols-2">
							<label
								class="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition {alignMode ===
								'full'
									? 'border-emerald-400/60 bg-emerald-500/10'
									: 'border-slate-800 bg-slate-950/50 hover:border-slate-700'}"
							>
								<input
									type="radio"
									name="align-mode"
									value="full"
									bind:group={alignMode}
									class="mt-0.5 accent-emerald-400"
								/>
								<div class="text-xs">
									<div class="font-medium text-slate-100">全体生成（行＋単語）</div>
									<div class="mt-0.5 text-[11px] text-slate-400">
										歌詞テキストから行のタイミングと単語タイミングを自動生成します
									</div>
								</div>
							</label>

							<label
								class="flex items-start gap-2.5 rounded-lg border p-3 transition {!hasExistingLines
									? 'cursor-not-allowed border-slate-800 bg-slate-950/30 opacity-50'
									: alignMode === 'words-only'
										? 'cursor-pointer border-emerald-400/60 bg-emerald-500/10'
										: 'cursor-pointer border-slate-800 bg-slate-950/50 hover:border-slate-700'}"
							>
								<input
									type="radio"
									name="align-mode"
									value="words-only"
									disabled={!hasExistingLines}
									bind:group={alignMode}
									class="mt-0.5 accent-emerald-400"
								/>
								<div class="text-xs">
									<div class="font-medium text-slate-100">
										行タイミング固定・単語追従のみ
									</div>
									<div class="mt-0.5 text-[11px] text-slate-400">
										{#if hasExistingLines}
											配置済みの行タイミングは固定したまま、その区間内の音声だけから単語／文字追従を生成します
										{:else}
											既存の行タイミングがないため使用できません（先に行の時刻を配置してください）
										{/if}
									</div>
								</div>
							</label>
						</div>

						{#if alignMode === 'words-only' && hasExistingLines}
							<div
								class="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-slate-950/40 p-3"
							>
								<span class="text-[11px] font-medium text-slate-300">対象範囲:</span>
								<label
									class="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-200"
								>
									<input
										type="radio"
										name="words-only-scope"
										value="all"
										bind:group={wordsOnlyScope}
										class="accent-emerald-400"
									/>
									すべての行（{projectLineCount}行）
								</label>
								<label
									class="inline-flex items-center gap-1.5 text-xs {selectedLineCount > 0
										? 'cursor-pointer text-slate-200'
										: 'cursor-not-allowed text-slate-500'}"
								>
									<input
										type="radio"
										name="words-only-scope"
										value="selected"
										disabled={selectedLineCount === 0}
										bind:group={wordsOnlyScope}
										class="accent-emerald-400"
									/>
									選択中の行のみ（{selectedLineCount}行）
								</label>
							</div>
						{/if}
					</section>

					<!-- Error feedback -->
					{#if runError}
						<div
							class="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200"
						>
							<AlertTriangle class="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
							<span>{runError}</span>
						</div>
					{/if}

					<!-- Audio source status -->
					<div
						class="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs {hasReadyAudio
							? 'border-slate-800 bg-slate-950/60'
							: 'border-amber-500/40 bg-amber-500/[0.07]'}"
					>
						<div class="flex min-w-0 items-center gap-2">
							<FileAudio
								class="h-4 w-4 shrink-0 {hasReadyAudio ? 'text-emerald-400' : 'text-amber-400'}"
							/>
							{#if activeAudioLabel}
								<span class="truncate text-slate-200">
									対象音源: <strong class="font-medium">{activeAudioLabel}</strong>
								</span>
							{:else}
								<span class="text-amber-200">
									音声ファイルが未読込です。ここから音源を選択してください。
								</span>
							{/if}
						</div>
						<label
							class="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 transition hover:bg-slate-800"
						>
							<span>{hasReadyAudio ? '別ファイルを使用' : '音声ファイルを選択'}</span>
							<input
								type="file"
								accept="audio/*,video/*"
								class="hidden"
								onchange={handleFallbackAudioPick}
							/>
						</label>
					</div>

					<!-- Lyrics input source (hidden in words-only mode: line text/timing is fixed) -->
					{#if alignMode !== 'words-only'}
					<section class="space-y-2">
						<div class="text-xs font-semibold text-slate-200">歌詞入力ソース</div>
						<div class="grid gap-2 sm:grid-cols-2">
							<label
								class="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition {lyricsSource ===
								'project'
									? 'border-emerald-400/60 bg-emerald-500/10'
									: 'border-slate-800 bg-slate-950/50 hover:border-slate-700'} {projectLineCount ===
								0
									? 'cursor-not-allowed opacity-50'
									: ''}"
							>
								<input
									type="radio"
									name="lyrics-source"
									value="project"
									disabled={projectLineCount === 0}
									bind:group={lyricsSource}
									class="mt-0.5 accent-emerald-400"
								/>
								<div class="text-xs">
									<div class="font-medium text-slate-100">
										現在のプロジェクトの歌詞行を使う（{projectLineCount}行）
									</div>
									<div class="mt-0.5 text-[11px] text-slate-400">
										各行の ID と形式プロパティを保持したまま差分比較できます
									</div>
								</div>
							</label>

							<label
								class="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition {lyricsSource ===
								'paste'
									? 'border-emerald-400/60 bg-emerald-500/10'
									: 'border-slate-800 bg-slate-950/50 hover:border-slate-700'}"
							>
								<input
									type="radio"
									name="lyrics-source"
									value="paste"
									bind:group={lyricsSource}
									class="mt-0.5 accent-emerald-400"
								/>
								<div class="text-xs">
									<div class="font-medium text-slate-100">新規テキストを貼り付けて実行</div>
									<div class="mt-0.5 text-[11px] text-slate-400">
										空欄なら自動文字起こしモードで歌詞＋時刻を生成します
									</div>
								</div>
							</label>
						</div>

						{#if lyricsSource === 'paste'}
							<div class="space-y-1.5 pt-1">
								<textarea
									rows={5}
									bind:value={pastedLyrics}
									placeholder="1行ごとに歌詞を貼り付けてください（空欄のまま実行すると音声から自動文字起こしを行います）"
									class="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs leading-relaxed text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
								></textarea>
								<p class="text-[11px] text-slate-400">
									{#if pastedLyrics.trim().length === 0}
										空欄のため <strong class="text-cyan-300">自動文字起こしモード</strong> で実行されます。
									{:else}
										{pastedLyrics
											.split(/\r?\n/)
											.map((l) => l.trim())
											.filter(Boolean).length} 行のテキストで強制アライメントを実行します。
									{/if}
								</p>
							</div>
						{/if}
					</section>
					{/if}

					<!-- Alignment options grid -->
					<section class="grid gap-3 rounded-lg border border-slate-800 bg-slate-950/50 p-4 sm:grid-cols-2">
						<!-- Language -->
						<div class="space-y-1">
							<label for="ai-language" class="block text-xs font-medium text-slate-300">
								言語
							</label>
							<select
								id="ai-language"
								bind:value={languageChoice}
								class="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
							>
								{#each LANGUAGE_PRESETS as opt (opt.value)}
									<option value={opt.value}>{opt.label}</option>
								{/each}
							</select>
							{#if languageChoice === '__custom__'}
								<input
									type="text"
									bind:value={customLanguage}
									placeholder="ISO 639-1 コード (例: fr, es, de)"
									class="mt-1.5 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
								/>
							{/if}
						</div>

						<!-- Model -->
						<div class="space-y-1">
							<label for="ai-model" class="block text-xs font-medium text-slate-300">
								Whisper モデル
							</label>
							<select
								id="ai-model"
								bind:value={model}
								class="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
							>
								{#each MODEL_OPTIONS as opt (opt.value)}
									<option value={opt.value}>{opt.label}</option>
								{/each}
							</select>
						</div>

						<!-- Engine -->
						<div class="space-y-1 sm:col-span-2">
							<div class="text-xs font-medium text-slate-300">アライメントエンジン</div>
							<div class="grid gap-2 sm:grid-cols-2">
								{#each ENGINE_OPTIONS as opt (opt.value)}
									{@const installed = availableEngines.includes(opt.value)}
									<label
										class="flex items-start gap-2 rounded-md border px-3 py-2 text-xs {installed
											? engine === opt.value
												? 'cursor-pointer border-emerald-400/60 bg-emerald-500/10'
												: 'cursor-pointer border-slate-700 bg-slate-900/70 hover:border-slate-600'
											: 'cursor-not-allowed border-slate-800 bg-slate-950/40 opacity-50'}"
									>
										<input
											type="radio"
											name="ai-engine"
											value={opt.value}
											disabled={!installed}
											bind:group={engine}
											class="mt-0.5 accent-emerald-400"
										/>
										<div class="min-w-0">
											<div class="flex items-center gap-1.5 font-mono font-medium text-slate-100">
												<span>{opt.label}</span>
												{#if !installed}
													<span
														class="rounded bg-slate-800 px-1.5 py-0.2 font-sans text-[10px] text-slate-400"
													>
														未導入
													</span>
												{/if}
											</div>
											<div class="text-[11px] text-slate-400">{opt.description}</div>
										</div>
									</label>
								{/each}
							</div>
						</div>

						<!-- Word/char follow-up granularity (applies to both full and words-only modes) -->
						<div class="space-y-1 sm:col-span-2">
							<div class="text-xs font-medium text-slate-300">追従の粒度</div>
							<div class="grid gap-2 sm:grid-cols-2">
								<label
									class="flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-xs {granularity ===
									'word'
										? 'border-emerald-400/60 bg-emerald-500/10'
										: 'border-slate-700 bg-slate-900/70 hover:border-slate-600'}"
								>
									<input
										type="radio"
										name="ai-granularity"
										value="word"
										bind:group={granularity}
										class="mt-0.5 accent-emerald-400"
									/>
									<div class="min-w-0">
										<div class="font-medium text-slate-100">単語単位</div>
										<div class="text-[11px] text-slate-400">
											Enhanced LRC / ASS \k 用の単語ごとのタイミング
										</div>
									</div>
								</label>
								<label
									class="flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-xs {granularity ===
									'char'
										? 'border-emerald-400/60 bg-emerald-500/10'
										: 'border-slate-700 bg-slate-900/70 hover:border-slate-600'}"
								>
									<input
										type="radio"
										name="ai-granularity"
										value="char"
										bind:group={granularity}
										class="mt-0.5 accent-emerald-400"
									/>
									<div class="min-w-0">
										<div class="font-medium text-slate-100">1文字単位</div>
										<div class="text-[11px] text-slate-400">
											カラオケ追従向けの文字ごとのタイミング
										</div>
									</div>
								</label>
							</div>
						</div>

						<!-- End timestamp mode & gap threshold (hidden in words-only mode: line timing is fixed) -->
						{#if alignMode !== 'words-only'}
						<div class="space-y-1">
							<label for="ai-end-mode" class="block text-xs font-medium text-slate-300">
								終了時刻生成モード
							</label>
							<select
								id="ai-end-mode"
								bind:value={endTimestampMode}
								class="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
							>
								{#each END_TIMESTAMP_OPTIONS as opt (opt.value)}
									<option value={opt.value}>{opt.label}</option>
								{/each}
							</select>
						</div>

						<!-- Gap threshold -->
						<div class="space-y-1">
							<label for="ai-gap-threshold" class="block text-xs font-medium text-slate-300">
								間奏判定しきい値 (ms)
							</label>
							<input
								id="ai-gap-threshold"
								type="number"
								min={0}
								step={100}
								disabled={endTimestampMode !== 'gap'}
								bind:value={gapThresholdMs}
								class="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none disabled:opacity-40"
							/>
						</div>
						{/if}

						<!-- Toggle switches -->
						<div class="space-y-2 border-t border-slate-800 pt-3 sm:col-span-2">
							<label
								class="flex items-center justify-between gap-3 text-xs {demucsAvailable
									? 'cursor-pointer'
									: 'cursor-not-allowed opacity-50'}"
							>
								<div>
									<div class="font-medium text-slate-200">Demucs ボーカル分離を使用</div>
									<div class="text-[11px] text-slate-400">
										伴奏を分離して精度を大幅向上。分離ボーカルは波形表示にも自動読み込みされます
									</div>
								</div>
								<input
									type="checkbox"
									disabled={!demucsAvailable}
									bind:checked={useDemucs}
									class="h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 accent-emerald-400"
								/>
							</label>

							<label class="flex cursor-pointer items-center justify-between gap-3 text-xs">
								<div>
									<div class="font-medium text-slate-200">Silero VAD 無音区間除去</div>
									<div class="text-[11px] text-slate-400">
										歌唱区間のみを検出し、イントロ・間奏での誤吸着を防ぎます
									</div>
								</div>
								<input
									type="checkbox"
									bind:checked={useVad}
									class="h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 accent-emerald-400"
								/>
							</label>

							<label class="flex cursor-pointer items-center justify-between gap-3 text-xs">
								<div>
									<div class="font-medium text-slate-200">単語タイムスタンプ (words) も取り込む</div>
									<div class="text-[11px] text-slate-400">
										カラオケ / Enhanced LRC / ASS \k 用の単語単位タイミングを保持します
									</div>
								</div>
								<input
									type="checkbox"
									bind:checked={includeWords}
									class="h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 accent-emerald-400"
								/>
							</label>
						</div>
					</section>
				{/if}
			</div>

			<!-- Footer -->
			<div
				class="flex items-center justify-between border-t border-slate-800 bg-[#161c2b] px-5 py-3"
			>
				{#if health === null}
					<span class="text-[11px] text-slate-400">
						接続先: <code class="font-mono text-slate-300">{settingsStore.backendUrl}</code>
					</span>
					<button
						type="button"
						class="rounded-md border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
						onclick={handleRequestClose}
					>
						閉じる
					</button>
				{:else if step === 'running'}
					<span class="text-[11px] text-slate-400">
						完了すると自動的に差分プレビュー画面へ移動します
					</span>
					<button
						type="button"
						disabled={isCancelling}
						class="inline-flex items-center gap-1.5 rounded-md border border-red-500/60 bg-red-500/15 px-4 py-1.5 text-xs font-semibold text-red-200 transition hover:bg-red-500/25 disabled:opacity-50"
						onclick={handleCancelJob}
					>
						<Square class="h-3 w-3 fill-current" />
						{isCancelling ? '停止中...' : 'キャンセル'}
					</button>
				{:else}
					<span class="inline-flex items-center gap-1 text-[11px] text-slate-400">
						<Wand2 class="h-3.5 w-3.5 text-emerald-400" />
						結果は既存行を上書きせず差分確認画面で選択適用できます
					</span>
					<div class="flex items-center gap-2">
						<button
							type="button"
							class="rounded-md border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
							onclick={handleRequestClose}
						>
							キャンセル
						</button>
						<button
							type="button"
							disabled={!canSubmit}
							class="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
							onclick={handleStartAlign}
						>
							<Play class="h-3.5 w-3.5 fill-current" />
							AI 自動生成を実行
						</button>
					</div>
				{/if}
			</div>
		</div>
	</div>
{/if}
