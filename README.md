# LyricSlide Studio

YouTube 歌詞表示拡張機能 **[shiki-01/lyricslide](https://github.com/shiki-01/lyricslide)** に完全対応した、タイムライン式の歌詞同期・字幕制作エディタです。

ブラウザ単体で完結する **純 Web モード** に加え、手元の PC で動作する **ローカル AI バックエンド** と連携することで、Demucs によるボーカル分離や `stable-ts` (Whisper) による強制アライメント・自動タイムライン生成も行えます。

> **バックエンドなしで今すぐ試す（純 Web モード）**: `bun --cwd=frontend install && bun run dev` を実行するだけで、AI 機能以外の全機能（波形編集・タップ同期・全形式入出力など）を利用できます。

---

## ローカル AI バックエンドのセットアップ

Demucs によるボーカル分離や `stable-ts` による強制アライメント・自動文字起こしを使うには、手元の PC でローカル AI バックエンドを起動しておく必要があります。

### 方法 A: クローン不要の簡単セットアップ（推奨・エンドユーザー向け）

リポジトリをクローンせず、OS別のインストールスクリプトを1つ実行するだけでセットアップできます。

**macOS / Linux**

```bash
curl -LsSf https://raw.githubusercontent.com/shiki-01/lyricslide-studio/master/scripts/install-backend.sh | bash
```

**Windows (PowerShell)**

```powershell
irm https://raw.githubusercontent.com/shiki-01/lyricslide-studio/master/scripts/install-backend.ps1 | iex
```

アプリ内の「ローカル AI バックエンド未接続」案内（AI 自動タイムライン生成モーダル）からも、OS別にスクリプトのダウンロードボタンと実行コマンドをコピーできます。

スクリプトが自動で行うこと：

1. `ffmpeg` / `uv` / `git` の導入状況を確認し、未導入なら OS別のインストールコマンドを案内（`uv` は未導入時に自動導入も選択可能）
2. `~/.lyricslide-studio`（Windows は `%USERPROFILE%\.lyricslide-studio`）に **Python 3.12 の独立した仮想環境** を作成（既存のクローンや Python 環境と衝突しません）
3. OS・GPU を自動判定し、適切な PyTorch を含めて `lyricslide-backend` をインストール
   - **macOS**: Apple Silicon MPS / Intel CPU 対応版
   - **Linux + NVIDIA GPU**: CUDA 12.8 対応版
   - **Linux (GPU なし) / `--cpu-only`**: CPU 版
4. 対話形式で **Whisper モデル**（`large-v3-turbo` 推奨 / `medium` / `small` / 後でダウンロード）と **Demucs モデル** の事前ダウンロードを選択（`--yes` 指定時は推奨デフォルトを自動選択）
5. 起動用スクリプトを生成
   - **macOS**: `~/.lyricslide-studio/Start LyricSlide AI.command`（Finder からダブルクリックで起動）、`~/.lyricslide-studio/start.sh`
   - **Windows**: `%USERPROFILE%\.lyricslide-studio\Start LyricSlide AI.bat`（エクスプローラからダブルクリックで起動）
   - **Linux**: `~/.lyricslide-studio/start.sh`

**2回目以降の起動**は、上記で生成されたスクリプト（`.command` / `.bat` / `start.sh`）を実行するだけです。再インストールやコマンド実行は不要です。モデルを追加・再取得したい場合は、同じディレクトリの `setup-models.sh`（macOS/Linux）または `Setup Models.bat`（Windows）を実行してください。

起動後、ブラウザで [lyricslide-studio.pages.dev](https://lyricslide-studio.pages.dev) を開けば、自動的にローカル AI バックエンド (`http://127.0.0.1:8765`) に接続されます。

> **Mac でのモデル選びの目安**: メモリ 8GB の Mac は軽量な `small`、16GB 以上であれば既定の `large-v3-turbo`（高精度）を推奨します。

主なオプション（`install-backend.sh --help` / `install-backend.ps1 -?` で一覧表示）：

| オプション | 内容 |
| --- | --- |
| `--model <name>` | 事前取得する Whisper モデル（複数指定可） |
| `--no-demucs` / `--no-vad` | Demucs / VAD モデルの事前取得をスキップ |
| `--cpu-only` | GPU 自動検出を無効化し CPU 版 PyTorch を使用 |
| `--yes` (`-Yes`) | すべての確認に自動で "yes" を返す（CI・非対話実行向け） |
| `--dir <path>` (`-InstallDir`) | インストール先ディレクトリ（既定: `~/.lyricslide-studio`） |

### 方法 B: リポジトリクローン（開発者向け）

**必要要件**
- **Python 3.12**（`>=3.12,<3.13`）
- **[uv](https://docs.astral.sh/uv/)**（Python 仮想環境・依存管理）
- **Node.js** / **[Bun](https://bun.sh/)**（フロントエンド・同時起動スクリプト用）
- **FFmpeg**（`ffmpeg` コマンドが PATH 上で利用可能であること）
- **GPU（推奨）**: NVIDIA GPU（CUDA 12.8 対応 PyTorch ホイールを使用）。GPU がない環境でも CPU モードで動作します（処理時間は長くなります）

```bash
# 1. Frontend 依存のインストール
bun --cwd=frontend install

# 2. Backend 依存のインストール（Demucs / stable-ts / PyTorch 込み）
uv --directory backend sync --extra ai

# 3. AI モデルの取得（Whisper / Demucs 等）
uv --directory backend run lyricslide-backend setup

# 4. Frontend + Local AI Backend を同時起動
bun run dev:full
```

ローカル AI バックエンド単体で起動したい場合（Cloudflare Pages 等の HTTPS 配信ページから接続する場合）：

```bash
bun run dev:backend
```

デフォルトでは `http://127.0.0.1:8765` で待機します。必要に応じて以下の環境変数で挙動を変更できます。

| 環境変数 | 既定値 | 説明 |
| --- | --- | --- |
| `LYRICSLIDE_HOST` | `127.0.0.1` | バインドアドレス |
| `LYRICSLIDE_PORT` | `8765` | 待受ポート |
| `LYRICSLIDE_CORS_ORIGINS` | *(空)* | 追加許可するオリジン（カンマ区切り。独自ドメイン配信時など） |
| `LYRICSLIDE_CORS_ORIGIN_REGEX` | `*.pages.dev` / `localhost` / `127.0.0.1` | 許可オリジンの正規表現 |
| `LYRICSLIDE_DEFAULT_LANGUAGE` | `ja` | デフォルト言語コード |
| `LYRICSLIDE_DEFAULT_MODEL` | `large-v3-turbo` | デフォルト Whisper モデル |

---

## 主な機能

- **波形タイムライン編集**
  - 原曲・分離ボーカルの波形表示、ミニマップ、ズーム／自動追従（ページ送り・中央固定・OFF）、VAD 発話区間オーバーレイに対応
  - クリップのドラッグ移動・左右端リサイズ（オープンエンド行への終了時刻新規付与）・ダブルクリック編集／新規追加・矩形マーキー範囲選択
- **ハイブリッド音声再生**
  - Web Audio API と HTML5 `<audio>` による高精度シーク・可変速再生・選択行ループ再生（前後パディング付き）
  - 原曲と Demucs 分離ボーカル音源のリアルタイム切替
- **本家互換＋拡張ライブプレビュー**
  - `shiki-01/lyricslide` と同一の二分探索ロジックによる `カラオケ` / `シンプル` / `全行` / `追従` の 4 表示モード
  - ハイライトスタイル（背景／太字）、文字サイズ、追従位置、オーバーレイ幅、背景透過度をリアルタイム調整
  - **拡張プレビュー** ON 時には、水平配置・話者バッジ・背景コーラス表示・単語レベルハイライトも確認可能
- **多形式ファイル／コピペ入出力**
  - ファイルドロップ・選択・テキスト貼付からの自動形式判定、複数曲 JSON の取り込み曲選択
  - 対応形式: **LyricSlide JSON**, **LRC**, **Enhanced LRC (ELRC)**, **SRT**, **WebVTT**, **ASS / SSA**, **TTML**, **タイムラインテキスト (`M:SS.mmm`)**, **プレーン歌詞**
  - 本家互換バリデータ（重複・逆順・オーバーラップ・単語範囲外など）とワンクリック自動修正、エクスポート時の省略機能通知
- **形式固有プロパティ＆単語タイムスタンプ編集**
  - インスペクタから単一行／複数行の開始・終了時刻ナッジ、水平・垂直配置、話者／パート名、BG コーラスフラグ、ASS スタイル上書き、単語ごとのタイムスタンプを編集
- **2番・3番向けコピペ＆一括編集ツール**
  - 選択行を相対オフセット付きでコピーし、**再生ヘッド起点で貼付 (`Ctrl+V`)** または既存歌詞テキストを保ったまま **タイミングのみ貼付 (`Ctrl+Shift+V`)**
  - 一括シフト、先頭を再生位置へ揃える、時間スケーリング（倍率指定／目標終了時刻）、終了時刻の一括付与・クリア、行分割・結合
- **タップ同期（純 Web 対応）**
  - 未同期のプレーン歌詞を貼り付け、再生しながらキー打刻するだけでタイミングを作成
  - **ステップ打刻**（開始時刻を連続打刻）と **ホールド打刻**（押下〜離上で開始・終了時刻を同時記録）に対応、1行戻る／やり直し可能
- **任意 BPM グリッド**
  - BPM・オフセット・拍子・細分化を設定してタイムラインにグリッド表示＆弱スナップ（タップテンポ計測対応、`Alt` ドラッグで一時解除）
- **レスポンシブ／スマホレイアウト対応**
  - モバイル幅（`< 768px`）では 4タブ（歌詞・プレビュー・編集・タップ同期）＋常設ミニトランスポート＋開閉式波形タイムラインドロワー＋ボトムシートモーダルに自動切替し、タッチ操作でも快適に利用可能
- **オプションのローカル AI 自動タイムライン生成**
  - **Demucs** によるボーカル分離（分離済みボーカルは自動でブラウザに読み込み＆IndexedDB キャッシュ）
  - **`stable-ts`** による既存歌詞の強制アライメントおよび歌詞なし自動文字起こし（行・単語タイムスタンプ＋信頼度スコア生成）
  - **FFmpeg** による動画ファイル（MP4 / MKV / MOV / AVI 等）からの音声抽出
  - SSE によるリアルタイム進捗表示、サブプロセスの即時キャンセル、差分プレビュー＆行単位マージ（全行反映／未設定行のみ／変更行のみ等）

---

## 動作モード

| モード | 必要な環境 | 利用できる機能 |
| --- | --- | --- |
| **① 純 Web モード** | モダンブラウザのみ（ローカルサーバ不要） | 波形表示・音声再生・タイムライン編集・インスペクタ・ライブプレビュー・タップ同期・BPM グリッド・全形式の入出力・IndexedDB 自動保存 |
| **② ローカル AI 連携モード** | 純 Web ＋ ローカル PC 上の FastAPI バックエンド (`http://127.0.0.1:8765`) | ①の全機能 ＋ Demucs ボーカル分離、`stable-ts` 強制アライメント／文字起こし、FFmpeg による動画ファイルからの音声抽出 |

> バックエンドが起動していない場合でも、フロントエンドは自動的に純 Web モードとして動作し、AI 機能以外のすべてを利用できます。

---

## Cloudflare Pages への手動デプロイ手順

フロントエンドは `@sveltejs/adapter-static` による完全な静的 SPA (`frontend/build`) としてビルドされるため、Cloudflare Pages にそのまま配信できます。セキュリティヘッダは `frontend/static/_headers` に定義されています。

### ビルド設定（ダッシュボード連携時）

| 項目 | 設定値 |
| --- | --- |
| **Root directory** | `frontend` |
| **Build command** | `bun run build` |
| **Build output directory** | `build`（リポジトリルート基準では `frontend/build`） |

### Wrangler CLI による手動デプロイ

```bash
# 初回のみ Cloudflare へログイン
npx wrangler login

# 静的サイトをビルド（出力先: frontend/build）
bun run build

# Cloudflare Pages へ手動デプロイ（プロジェクト名: lyricslide-studio）
bun run deploy:pages
```

> `bun run deploy:pages` は `npx wrangler pages deploy frontend/build --project-name lyricslide-studio` を実行します。別のプロジェクト名で配信したい場合はコマンドを直接指定してください。

### HTTPS 配信ページからローカル AI バックエンドへ接続する仕組み

Cloudflare Pages（`https://<project>.pages.dev`）のような HTTPS ページからローカル PC 上の `http://127.0.0.1:8765` へリクエストを送る際、Chromium 系ブラウザは **Private Network Access (PNA)** のプリフライト確認を行います。

LyricSlide Studio のローカル AI バックエンドは以下を標準実装しています：

1. **CORS 許可**: `https://*.pages.dev` および `localhost` / `127.0.0.1` からのクロスオリジンアクセスをデフォルトで許可
2. **Private Network Access 対応**: `PrivateNetworkAccessMiddleware` が `Access-Control-Request-Private-Network: true` を含むプリフライトおよび通常レスポンスに対して `Access-Control-Allow-Private-Network: true` と `Vary` ヘッダを返却

これにより、ローカル PC で `bun run dev:backend` を起動しておくだけで、HTTPS 配信中の Cloudflare Pages 上の LyricSlide Studio からそのまま AI 自動生成・ボーカル分離・動画音声抽出を利用できます（カスタムドメインを使う場合は `LYRICSLIDE_CORS_ORIGINS=https://your-domain.example` を設定して起動してください）。

---

## 主要キーボードショートカット

> macOS では `Ctrl` の代わりに `Cmd (⌘)` を使用できます。テキスト入力欄にフォーカス中またはモーダル表示中は一部ショートカット（`Esc`・`Ctrl+S` を除く）が無効になります。

### 再生・ナビゲーション・表示

| キー | 動作 |
| --- | --- |
| `Space` | 再生 / 一時停止 |
| `Home` | 再生位置を先頭 (`0:00.000`) へ移動 |
| `←` / `→` | ±1 秒シーク |
| `Shift` + `←` / `→` | ±50 ms 微調整シーク |
| `Ctrl` + `←` / `→` | ±5 秒シーク |
| `↑` / `↓` | 前後の歌詞行を選択 |
| `R` | 選択行ループ再生の切替 |
| `+` (`=`) / `-` | タイムラインのズームイン / ズームアウト |
| `Wheel` / `Ctrl` + `Wheel` | タイムライン横スクロール / カーソル位置中心のズーム |
| `Ctrl` + `S` | プロジェクトを即時保存 |
| `?` | ショートカット一覧モーダルの表示切替 |
| `Esc` | モーダル・編集・ドラッグ操作のキャンセル |

### 選択・編集・タイミング操作

| キー / 操作 | 動作 |
| --- | --- |
| `I` | 現在再生位置を選択行の **開始時刻** にセット |
| `O` | 現在再生位置を選択行の **終了時刻** にセット |
| `S` | 現在再生位置で選択行を **分割** |
| `M` | 選択中の複数行を **結合** |
| `Ctrl` + `A` | すべての歌詞行を選択 |
| `Delete` / `Backspace` | 選択中の歌詞行を削除 |
| `Ctrl` + `C` | 選択行を相対オフセット付きでコピー |
| `Ctrl` + `V` | 再生ヘッド位置へ貼り付け |
| `Ctrl` + `Shift` + `V` | 再生ヘッド位置へ **タイミングのみ貼り付け**（既存歌詞テキストを維持） |
| `Ctrl` + `Z` | 元に戻す (Undo) |
| `Ctrl` + `Shift` + `Z` / `Ctrl` + `Y` | やり直す (Redo) |
| `Shift` + クリック / `Ctrl` + クリック | 範囲選択 / 個別選択トグル |
| タイムライン上 `Alt` + ドラッグ | スナップを一時解除して微調整 |
| クリップをダブルクリック / 空白をダブルクリック | テキストのインライン編集 / その位置に新規行を追加 |
| タップ同期中 `Enter` / `T` | ステップ打刻（ホールドモード時は長押しで開始〜終了を打刻） |

---

## テスト・検証コマンド

リポジトリルートから以下のコマンドを実行できます。

| コマンド | 内容 |
| --- | --- |
| `bun run check` | SvelteKit 同期 + `svelte-check` による TypeScript / Svelte 型チェック |
| `bun run test` | Frontend ユニットテスト（Vitest） |
| `bun run build` | Frontend 静的プロダクションビルド（出力先: `frontend/build`） |
| `bun run test:backend` | Backend テスト（pytest） |

---

## ディレクトリ構成

```text
lyricslide-studio/
├── frontend/          # SvelteKit (Svelte 5) + Tailwind CSS v4 + Canvas タイムライン
│   ├── src/lib/
│   │   ├── api/       # ローカル AI バックエンドクライアント (REST / SSE)
│   │   ├── audio/     # ハイブリッド音声エンジン・波形ピーク抽出
│   │   ├── components/# タイムライン・テーブル・インスペクタ・プレビュー・タップ同期・AI モーダル
│   │   ├── formats/   # LyricSlide JSON / LRC / ELRC / SRT / VTT / ASS / TTML パーサ・シリアライザ・バリデータ
│   │   ├── storage/   # IndexedDB 永続化 (プロジェクト・音声キャッシュ)
│   │   └── stores/    # Svelte 5 runes ストア (プロジェクト・再生・タイムライン・設定・Undo/Redo)
│   └── static/        # Cloudflare Pages 用 _headers 等、クローン不要インストーラ (scripts/ と同一コピー)
├── backend/           # FastAPI ローカル AI バックエンド (Demucs / stable-ts / FFmpeg / PNA 対応)
└── scripts/           # 開発用同時起動スクリプト (dev-full.mjs)、クローン不要インストーラ (install-backend.sh / .ps1)
```
