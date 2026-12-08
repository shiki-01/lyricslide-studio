<#
.SYNOPSIS
    LyricSlide Studio - ローカル AI バックエンド ワンステップインストーラ (Windows)

.DESCRIPTION
    クローン不要で実行できます:
      irm https://raw.githubusercontent.com/shiki-01/lyricslide-studio/master/scripts/install-backend.ps1 | iex

.PARAMETER Model
    事前取得する Whisper モデル名 (複数指定可。例: -Model large-v3-turbo,small)

.PARAMETER NoDemucs
    Demucs ボーカル分離モデルの事前取得をスキップ

.PARAMETER NoVad
    VAD モデルの事前取得をスキップ

.PARAMETER CpuOnly
    GPU 自動検出を無効化し CPU 版 PyTorch を使用

.PARAMETER Yes
    すべての確認に自動で "yes" を返す (CI・非対話実行向け)

.PARAMETER InstallDir
    インストール先ディレクトリ (既定: $env:USERPROFILE\.lyricslide-studio)
#>
[CmdletBinding()]
param(
    [string[]]$Model = @(),
    [switch]$NoDemucs,
    [switch]$NoVad,
    [switch]$CpuOnly,
    [switch]$Yes,
    [string]$InstallDir = (Join-Path $env:USERPROFILE ".lyricslide-studio")
)

$ErrorActionPreference = "Stop"

$RepoUrl = "https://github.com/shiki-01/lyricslide-studio.git"
$PagesUrl = "https://lyricslide-studio.pages.dev"

function Write-Info($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host "[OK] $msg" -ForegroundColor Green }
function Write-WarnMsg($msg) { Write-Host "[!] $msg" -ForegroundColor Yellow }
function Write-FailAndExit($msg) {
    Write-Host "[FAIL] $msg" -ForegroundColor Red
    exit 1
}

function Confirm-Action([string]$Prompt, [string]$Default) {
    if ($Yes) { return $true }
    if ([Console]::IsInputRedirected) { return $Default -eq "y" }
    $suffix = if ($Default -eq "y") { "[Y/n]" } else { "[y/N]" }
    $reply = Read-Host "$Prompt $suffix"
    if ([string]::IsNullOrWhiteSpace($reply)) { return $Default -eq "y" }
    return $reply -match "^[yY]"
}

Write-Host "LyricSlide Studio ローカル AI バックエンド インストーラ"
Write-Host "インストール先: $InstallDir"
Write-Host ""

# --- 前提ツールの確認 -------------------------------------------------------

Write-Info "前提ツールを確認します..."

if (Get-Command ffmpeg -ErrorAction SilentlyContinue) {
    Write-Ok "ffmpeg は導入済みです"
} else {
    Write-WarnMsg "ffmpeg が見つかりません (動画ファイルからの音声抽出に必要です)"
    Write-Host "    winget install Gyan.FFmpeg"
    if (Confirm-Action "ffmpeg が未導入のまま続行しますか?" "n") {
        Write-WarnMsg "ffmpeg 未導入のまま続行します (動画ファイルからの音声抽出は失敗します)"
    } else {
        Write-FailAndExit "上記コマンドで ffmpeg をインストールしてから再実行してください"
    }
}

if (Get-Command git -ErrorAction SilentlyContinue) {
    Write-Ok "git は導入済みです"
} else {
    Write-WarnMsg "git が見つかりません (インストールパッケージの取得に必要です)"
    Write-Host "    winget install Git.Git"
    Write-FailAndExit "git をインストールしてから再実行してください"
}

if (Get-Command uv -ErrorAction SilentlyContinue) {
    Write-Ok "uv は導入済みです"
} else {
    Write-WarnMsg "uv (Python パッケージ・venv マネージャ) が見つかりません"
    Write-Host "    winget install astral-sh.uv"
    Write-Host "    公式インストーラ: irm https://astral.sh/uv/install.ps1 | iex"
    if (Confirm-Action "公式インストーラで uv を自動導入しますか?" "y") {
        Write-Info "uv をインストールします..."
        Invoke-Expression (Invoke-RestMethod "https://astral.sh/uv/install.ps1")
        $env:PATH = "$env:USERPROFILE\.local\bin;$env:PATH"
        if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
            Write-FailAndExit "uv のインストールに失敗しました。ターミナルを再起動してから再実行してください"
        }
    } else {
        Write-FailAndExit "uv をインストールしてから再実行してください"
    }
}

Write-Host ""

# --- GPU 自動判定 -----------------------------------------------------------

$HasNvidiaGpu = $false
if (-not $CpuOnly) {
    if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
        try {
            & nvidia-smi *>$null
            if ($LASTEXITCODE -eq 0) { $HasNvidiaGpu = $true }
        } catch {
            $HasNvidiaGpu = $false
        }
    }
}

# --- 独立 Python 3.12 仮想環境の構築 -----------------------------------------

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

Write-Info "Python 3.12 の独立した仮想環境を作成します ($InstallDir\.venv)..."
uv venv --allow-existing --python 3.12 "$InstallDir\.venv"
if ($LASTEXITCODE -ne 0) { Write-FailAndExit "仮想環境の作成に失敗しました" }

$VenvPython = Join-Path $InstallDir ".venv\Scripts\python.exe"
$PackageSpec = "lyricslide-backend[ai] @ git+$RepoUrl#subdirectory=backend"

$InstallArgs = @("pip", "install", "--python", $VenvPython)
if ($HasNvidiaGpu) {
    Write-Info "NVIDIA GPU を検出しました。CUDA 12.8 版 PyTorch を含めてインストールします..."
    $InstallArgs += @("--extra-index-url", "https://download.pytorch.org/whl/cu128", "--index-strategy", "unsafe-best-match")
} else {
    Write-Info "NVIDIA GPU は検出されませんでした。CPU 版 PyTorch を含めてインストールします..."
    $InstallArgs += @("--extra-index-url", "https://download.pytorch.org/whl/cpu", "--index-strategy", "unsafe-best-match")
}
$InstallArgs += $PackageSpec

uv @InstallArgs
if ($LASTEXITCODE -ne 0) { Write-FailAndExit "lyricslide-backend のインストールに失敗しました" }
Write-Ok "lyricslide-backend のインストールが完了しました"
Write-Host ""

# --- モデル選択 & 事前ダウンロード ------------------------------------------

$Models = @($Model)
if ($Models.Count -eq 0) {
    if ($Yes) {
        $Models = @("large-v3-turbo")
        Write-Info "モデル未指定のため既定値 large-v3-turbo を使用します"
    } elseif (-not [Console]::IsInputRedirected) {
        Write-Host "ダウンロードする Whisper モデルを選択してください:"
        Write-Host "  1) large-v3-turbo (推奨・高精度 ~1.6GB)"
        Write-Host "  2) medium (~1.5GB)"
        Write-Host "  3) small (軽量 ~461MB)"
        Write-Host "  4) モデルは後でダウンロード"
        $choice = Read-Host "番号を選択 [1]"
        switch ($choice) {
            "2" { $Models = @("medium") }
            "3" { $Models = @("small") }
            "4" { $Models = @() }
            default { $Models = @("large-v3-turbo") }
        }
    } else {
        $Models = @("large-v3-turbo")
        Write-Info "非対話環境のため既定値 large-v3-turbo を使用します"
    }
}

if (-not $NoDemucs) {
    if (-not (Confirm-Action "Demucs ボーカル分離モデル (~80MB) も事前取得しますか?" "y")) {
        $NoDemucs = $true
    }
}

$SetupFlags = @()
if ($NoDemucs) { $SetupFlags += "--no-demucs" }
if ($NoVad) { $SetupFlags += "--no-vad" }

$BackendExe = Join-Path $InstallDir ".venv\Scripts\lyricslide-backend.exe"

function Invoke-BackendSetup {
    param([string[]]$ExtraArgs)
    if (Test-Path $BackendExe) {
        & $BackendExe setup @ExtraArgs
    } else {
        & $VenvPython -m lyricslide_backend.cli setup @ExtraArgs
    }
    if ($LASTEXITCODE -ne 0) { Write-FailAndExit "モデルセットアップに失敗しました" }
}

Write-Host ""
if ($Models.Count -eq 0) {
    Write-Info "モデルの事前取得はスキップします (起動後に Setup Models.bat から追加できます)"
    Invoke-BackendSetup -ExtraArgs (@("--check-only") + $SetupFlags)
} else {
    foreach ($m in $Models) {
        Write-Info "モデル '$m' をセットアップします..."
        Invoke-BackendSetup -ExtraArgs (@("--model", $m) + $SetupFlags)
    }
}
Write-Ok "セットアップが完了しました"
Write-Host ""

# --- 起動スクリプトの生成 ----------------------------------------------------

Write-Info "起動スクリプトを生成します..."

$StartBat = Join-Path $InstallDir "Start LyricSlide AI.bat"
$StartBatContent = @"
@echo off
cd /d "%~dp0"
echo Starting LyricSlide Studio Local AI Backend...
echo Open $PagesUrl in your browser (Endpoint: http://127.0.0.1:8765)
if exist ".venv\Scripts\lyricslide-backend.exe" (
    ".venv\Scripts\lyricslide-backend.exe" serve --host 127.0.0.1 --port 8765
) else (
    ".venv\Scripts\python.exe" -m uvicorn lyricslide_backend.main:app --host 127.0.0.1 --port 8765 --workers 1
)
pause
"@
Set-Content -Path $StartBat -Value $StartBatContent -Encoding ASCII
Write-Ok "作成しました: $StartBat"

$SetupModelsBat = Join-Path $InstallDir "Setup Models.bat"
$SetupModelsBatContent = @"
@echo off
cd /d "%~dp0"
if exist ".venv\Scripts\lyricslide-backend.exe" (
    ".venv\Scripts\lyricslide-backend.exe" setup %*
) else (
    ".venv\Scripts\python.exe" -m lyricslide_backend.cli setup %*
)
pause
"@
Set-Content -Path $SetupModelsBat -Value $SetupModelsBatContent -Encoding ASCII
Write-Ok "作成しました: $SetupModelsBat (例: ""Setup Models.bat"" --model medium)"

Write-Host ""
Write-Ok "インストールが完了しました！"
Write-Host ""
Write-Host "次回以降の起動方法:"
Write-Host "  $StartBat をダブルクリック"
Write-Host ""
Write-Host "起動後、ブラウザで $PagesUrl を開き「ローカル AI バックエンド」に接続してください。"
