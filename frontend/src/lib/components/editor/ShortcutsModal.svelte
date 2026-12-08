<script lang="ts">
	import { Keyboard, X } from '@lucide/svelte';

	export interface ShortcutsModalProps {
		open: boolean;
		onClose: () => void;
	}

	let { open, onClose }: ShortcutsModalProps = $props();

	interface ShortcutEntry {
		keys: string[];
		description: string;
	}

	interface ShortcutGroup {
		title: string;
		items: ShortcutEntry[];
	}

	const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
		{
			title: '再生・ナビゲーション',
			items: [
				{ keys: ['Space'], description: '再生 / 一時停止' },
				{ keys: ['←', '→'], description: '1秒シーク（Shift で 50ミリ秒、Ctrl/Cmd で 5秒）' },
				{ keys: ['Home'], description: '先頭 (0:00.000) へ移動' },
				{ keys: ['R'], description: '選択行ループ再生の切替' },
				{ keys: ['+', '-'], description: 'タイムラインのズームイン / アウト' },
				{ keys: ['Wheel'], description: 'タイムライン横スクロール' },
				{ keys: ['Ctrl', 'Wheel'], description: 'カーソル位置中心のズーム' }
			]
		},
		{
			title: 'タイムライン直接操作',
			items: [
				{ keys: ['ドラッグ'], description: 'クリップ単体 / 選択中全行の移動' },
				{ keys: ['端ドラッグ'], description: '開始 / 終了時刻のリサイズ（オープンエンド行は終了時刻を新規付与）' },
				{ keys: ['Alt', 'ドラッグ'], description: 'スナップを一時解除して微調整' },
				{ keys: ['ダブルクリック (クリップ)'], description: '歌詞テキストのインライン編集' },
				{ keys: ['ダブルクリック (空白)'], description: 'その位置に新規歌詞行を追加' },
				{ keys: ['空白ドラッグ'], description: '矩形マーキー範囲選択' }
			]
		},
		{
			title: '選択・編集・タイミング',
			items: [
				{ keys: ['Shift', 'クリック'], description: '範囲選択' },
				{ keys: ['Ctrl', 'クリック'], description: '選択の追加 / 解除（トグル）' },
				{ keys: ['Ctrl', 'A'], description: '全行選択' },
				{ keys: ['I'], description: '現在再生位置を選択行の開始時刻にセット' },
				{ keys: ['O'], description: '現在再生位置を選択行の終了時刻にセット' },
				{ keys: ['S'], description: '現在再生位置で選択行を分割' },
				{ keys: ['M'], description: '選択中の複数行を結合' },
				{ keys: ['Enter'], description: '選択行テキストの編集開始' },
				{ keys: ['Delete'], description: '選択行を削除' }
			]
		},
		{
			title: '2番・3番コピペ / 履歴',
			items: [
				{ keys: ['Ctrl', 'C'], description: '選択行を相対オフセット付きでコピー' },
				{ keys: ['Ctrl', 'V'], description: '再生ヘッド位置へ貼り付け' },
				{ keys: ['Ctrl', 'Shift', 'V'], description: '再生ヘッド位置へタイミングのみ貼り付け（歌詞維持）' },
				{ keys: ['Ctrl', 'Z'], description: '元に戻す (Undo)' },
				{ keys: ['Ctrl', 'Shift', 'Z'], description: 'やり直す (Redo)（Ctrl+Y でも可）' },
				{ keys: ['?'], description: 'このショートカット一覧を表示' },
				{ keys: ['Esc'], description: '編集 / ドラッグ / モーダルをキャンセル' }
			]
		}
	];

	function handleWindowKeyDown(e: KeyboardEvent): void {
		if (open && e.key === 'Escape') {
			e.preventDefault();
			onClose();
		}
	}
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

{#if open}
	<!-- Backdrop -->
	<div
		role="presentation"
		class="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 backdrop-blur-xs md:items-center md:p-4"
		onclick={(e) => {
			if (e.target === e.currentTarget) {
				onClose();
			}
		}}
	>
		<!-- Dialog -->
		<div
			role="dialog"
			aria-modal="true"
			aria-labelledby="shortcuts-modal-title"
			class="flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl border border-slate-700 bg-[#121723] text-slate-100 shadow-2xl md:max-h-[85vh] md:rounded-xl"
		>
			<div class="flex items-center justify-between border-b border-slate-800 bg-[#161c2b] px-5 py-3.5">
				<div class="flex items-center gap-2">
					<Keyboard class="h-4 w-4 text-cyan-400" />
					<h2 id="shortcuts-modal-title" class="text-sm font-semibold">
						キーボードショートカット一覧
					</h2>
				</div>
				<button
					type="button"
					class="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
					aria-label="Close shortcuts modal"
					onclick={onClose}
				>
					<X class="h-4 w-4" />
				</button>
			</div>

			<div class="grid gap-4 overflow-y-auto p-5 md:grid-cols-2">
				{#each SHORTCUT_GROUPS as group (group.title)}
					<section class="rounded-lg border border-slate-800/90 bg-slate-950/60 p-3.5">
						<h3 class="mb-2.5 text-xs font-semibold uppercase tracking-wider text-cyan-300">
							{group.title}
						</h3>
						<dl class="space-y-2">
							{#each group.items as item (item.description)}
								<div class="flex items-start justify-between gap-3 text-xs">
									<dt class="flex shrink-0 flex-wrap items-center gap-1">
										{#each item.keys as key, kIdx (`${key}-${kIdx}`)}
											{#if kIdx > 0}
												<span class="text-[10px] text-slate-600">+</span>
											{/if}
											<kbd
												class="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-200 shadow-xs"
											>
												{key}
											</kbd>
										{/each}
									</dt>
									<dd class="text-right text-[11px] leading-snug text-slate-300">
										{item.description}
									</dd>
								</div>
							{/each}
						</dl>
					</section>
				{/each}
			</div>

			<div class="flex items-center justify-between border-t border-slate-800 bg-[#161c2b] px-5 py-2.5 text-[11px] text-slate-400">
				<span>macOS では Ctrl の代わりに Cmd (⌘) を使用できます。</span>
				<button
					type="button"
					class="rounded-md border border-slate-700 bg-slate-900 px-3 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800"
					onclick={onClose}
				>
					閉じる (Esc)
				</button>
			</div>
		</div>
	</div>
{/if}
