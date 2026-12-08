#!/usr/bin/env bash
# LyricSlide Studio - ローカル AI バックエンド ワンステップインストーラ (macOS / Linux)
#
# クローン不要で実行できます:
#   curl -LsSf https://raw.githubusercontent.com/shiki-01/lyricslide-studio/master/scripts/install-backend.sh | bash
set -euo pipefail

SCRIPT_NAME="$(basename "$0")"
REPO_URL="https://github.com/shiki-01/lyricslide-studio.git"
PAGES_URL="https://lyricslide-studio.pages.dev"

INSTALL_DIR="${LYRICSLIDE_HOME:-$HOME/.lyricslide-studio}"
MODELS=()
NO_DEMUCS=0
NO_VAD=0
CPU_ONLY=0
ASSUME_YES=0

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
RESET='\033[0m'

info() { printf '%b\n' "${CYAN}==>${RESET} $1"; }
ok() { printf '%b\n' "${GREEN}✓${RESET} $1"; }
warn() { printf '%b\n' "${YELLOW}!${RESET} $1"; }
fail() {
	printf '%b\n' "${RED}✗ $1${RESET}" >&2
	exit 1
}

print_help() {
	cat <<EOF
LyricSlide Studio ローカル AI バックエンド インストーラ

使い方:
  $SCRIPT_NAME [オプション]

オプション:
  --model <name>            事前取得する Whisper モデル (複数指定可。例: --model large-v3-turbo --model small)
  --no-demucs                Demucs ボーカル分離モデルの事前取得をスキップ
  --no-vad                    VAD モデルの事前取得をスキップ
  --cpu-only                   GPU 自動検出を無効化し CPU 版 PyTorch を使用 (Linux)
  --yes, --non-interactive     すべての確認に自動で "yes" を返す (CI・非対話実行向け)
  --dir <path>                 インストール先ディレクトリ (既定: \$HOME/.lyricslide-studio)
  -h, --help                   このヘルプを表示

環境変数:
  LYRICSLIDE_HOME             インストール先ディレクトリ (既定値の元。--dir が優先)
EOF
}

while [[ $# -gt 0 ]]; do
	case "$1" in
	--model)
		[[ $# -ge 2 ]] || fail "--model にはモデル名が必要です"
		MODELS+=("$2")
		shift 2
		;;
	--no-demucs)
		NO_DEMUCS=1
		shift
		;;
	--no-vad)
		NO_VAD=1
		shift
		;;
	--cpu-only)
		CPU_ONLY=1
		shift
		;;
	--yes | --non-interactive)
		ASSUME_YES=1
		shift
		;;
	--dir)
		[[ $# -ge 2 ]] || fail "--dir にはパスが必要です"
		INSTALL_DIR="$2"
		shift 2
		;;
	-h | --help)
		print_help
		exit 0
		;;
	*)
		fail "不明なオプション: $1 (--help で使い方を表示)"
		;;
	esac
done

OS_NAME="$(uname -s)"
IS_MAC=0
[[ "$OS_NAME" == "Darwin" ]] && IS_MAC=1

is_interactive() {
	[[ -t 0 && -t 1 ]]
}

confirm() {
	local prompt="$1" default="$2" reply
	if [[ $ASSUME_YES -eq 1 ]]; then
		return 0
	fi
	if ! is_interactive; then
		[[ "$default" == "y" ]]
		return $?
	fi
	if [[ "$default" == "y" ]]; then
		read -r -p "$prompt [Y/n]: " reply || reply=""
		[[ -z "$reply" || "$reply" =~ ^[yY] ]]
	else
		read -r -p "$prompt [y/N]: " reply || reply=""
		[[ "$reply" =~ ^[yY] ]]
	fi
}

install_uv() {
	info "uv をインストールします..."
	curl -LsSf https://astral.sh/uv/install.sh | sh
	export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
}

check_ffmpeg() {
	if command -v ffmpeg >/dev/null 2>&1; then
		ok "ffmpeg は導入済みです"
		return
	fi
	warn "ffmpeg が見つかりません (動画ファイルからの音声抽出に必要です)"
	if [[ $IS_MAC -eq 1 ]]; then
		echo "    macOS:          brew install ffmpeg"
	else
		echo "    Debian/Ubuntu:  sudo apt install ffmpeg"
		echo "    Fedora:         sudo dnf install ffmpeg"
		echo "    Arch:           sudo pacman -S ffmpeg"
	fi
	if confirm "ffmpeg が未導入のまま続行しますか?" "n"; then
		warn "ffmpeg 未導入のまま続行します (動画ファイルからの音声抽出は失敗します)"
	else
		fail "上記コマンドで ffmpeg をインストールしてから再実行してください"
	fi
}

check_git() {
	if command -v git >/dev/null 2>&1; then
		ok "git は導入済みです"
		return
	fi
	warn "git が見つかりません (インストールパッケージの取得に必要です)"
	if [[ $IS_MAC -eq 1 ]]; then
		echo "    macOS: xcode-select --install   または   brew install git"
	else
		echo "    Debian/Ubuntu: sudo apt install git"
		echo "    Fedora:        sudo dnf install git"
	fi
	fail "git をインストールしてから再実行してください"
}

check_uv() {
	if command -v uv >/dev/null 2>&1; then
		ok "uv は導入済みです"
		return
	fi
	warn "uv (Python パッケージ・venv マネージャ) が見つかりません"
	if [[ $IS_MAC -eq 1 ]]; then
		echo "    macOS:    brew install uv"
	fi
	echo "    公式インストーラ: curl -LsSf https://astral.sh/uv/install.sh | sh"
	if confirm "公式インストーラで uv を自動導入しますか?" "y"; then
		install_uv
		command -v uv >/dev/null 2>&1 || fail "uv のインストールに失敗しました。シェルを再起動してから再実行してください"
	else
		fail "uv をインストールしてから再実行してください"
	fi
}

echo "LyricSlide Studio ローカル AI バックエンド インストーラ"
echo "インストール先: $INSTALL_DIR"
echo

info "前提ツールを確認します..."
check_ffmpeg
check_git
check_uv
echo

HAS_NVIDIA_GPU=0
if [[ $IS_MAC -eq 0 && $CPU_ONLY -eq 0 ]]; then
	if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi >/dev/null 2>&1; then
		HAS_NVIDIA_GPU=1
	fi
fi

mkdir -p "$INSTALL_DIR"

info "Python 3.12 の独立した仮想環境を作成します ($INSTALL_DIR/.venv)..."
uv venv --allow-existing --python 3.12 "$INSTALL_DIR/.venv"

VENV_BIN="$INSTALL_DIR/.venv/bin"
PACKAGE_SPEC="lyricslide-backend[ai] @ git+${REPO_URL}#subdirectory=backend"

INSTALL_ARGS=(pip install --python "$VENV_BIN/python")
if [[ $IS_MAC -eq 1 ]]; then
	info "macOS 用 PyTorch (Apple Silicon MPS / Intel CPU) を含めてインストールします..."
elif [[ $HAS_NVIDIA_GPU -eq 1 ]]; then
	info "NVIDIA GPU を検出しました。CUDA 12.8 版 PyTorch を含めてインストールします..."
	INSTALL_ARGS+=(--extra-index-url https://download.pytorch.org/whl/cu128 --index-strategy unsafe-best-match)
else
	info "NVIDIA GPU は検出されませんでした。CPU 版 PyTorch を含めてインストールします..."
	INSTALL_ARGS+=(--extra-index-url https://download.pytorch.org/whl/cpu --index-strategy unsafe-best-match)
fi

uv "${INSTALL_ARGS[@]}" "$PACKAGE_SPEC"
ok "lyricslide-backend のインストールが完了しました"
echo

if [[ ${#MODELS[@]} -eq 0 ]]; then
	if [[ $ASSUME_YES -eq 1 ]]; then
		MODELS=("large-v3-turbo")
		info "モデル未指定のため既定値 large-v3-turbo を使用します"
	elif is_interactive; then
		echo "ダウンロードする Whisper モデルを選択してください:"
		echo "  1) large-v3-turbo (推奨・高精度 ~1.6GB)"
		echo "  2) medium (~1.5GB)"
		echo "  3) small (軽量・Mac 8GB向け ~461MB)"
		echo "  4) モデルは後でダウンロード"
		read -r -p "番号を選択 [1]: " model_choice || model_choice=""
		case "${model_choice:-1}" in
		1) MODELS=("large-v3-turbo") ;;
		2) MODELS=("medium") ;;
		3) MODELS=("small") ;;
		4) MODELS=() ;;
		*)
			warn "不明な選択のため既定値 large-v3-turbo を使用します"
			MODELS=("large-v3-turbo")
			;;
		esac
	else
		MODELS=("large-v3-turbo")
		info "非対話環境のため既定値 large-v3-turbo を使用します"
	fi
fi

if [[ $NO_DEMUCS -eq 0 ]] && ! confirm "Demucs ボーカル分離モデル (~80MB) も事前取得しますか?" "y"; then
	NO_DEMUCS=1
fi

SETUP_FLAGS=()
[[ $NO_DEMUCS -eq 1 ]] && SETUP_FLAGS+=(--no-demucs)
[[ $NO_VAD -eq 1 ]] && SETUP_FLAGS+=(--no-vad)

BACKEND_BIN="$VENV_BIN/lyricslide-backend"
run_backend_setup() {
	if [[ -x "$BACKEND_BIN" ]]; then
		"$BACKEND_BIN" setup ${1+"$@"}
	else
		"$VENV_BIN/python" -m lyricslide_backend.cli setup ${1+"$@"}
	fi
}

echo
if [[ ${#MODELS[@]} -eq 0 ]]; then
	info "モデルの事前取得はスキップします (起動後に setup-models.sh から追加できます)"
	run_backend_setup --check-only ${SETUP_FLAGS[@]+"${SETUP_FLAGS[@]}"}
else
	for m in "${MODELS[@]}"; do
		info "モデル '$m' をセットアップします..."
		run_backend_setup --model "$m" ${SETUP_FLAGS[@]+"${SETUP_FLAGS[@]}"}
	done
fi
ok "セットアップが完了しました"
echo

info "起動スクリプトを生成します..."

cat >"$INSTALL_DIR/start.sh" <<STARTEOF
#!/usr/bin/env bash
set -euo pipefail
cd "\$(dirname "\$0")"
export PYTORCH_ENABLE_MPS_FALLBACK=1
VENV_BIN="\$(pwd)/.venv/bin"
echo "LyricSlide Studio ローカル AI バックエンドを起動します..."
echo "ブラウザで ${PAGES_URL} を開いて接続してください (接続先: http://127.0.0.1:8765)"
if [[ -x "\$VENV_BIN/lyricslide-backend" ]]; then
	exec "\$VENV_BIN/lyricslide-backend" serve --host 127.0.0.1 --port 8765
else
	exec "\$VENV_BIN/python" -m uvicorn lyricslide_backend.main:app --host 127.0.0.1 --port 8765 --workers 1
fi
STARTEOF
chmod +x "$INSTALL_DIR/start.sh"
ok "作成しました: $INSTALL_DIR/start.sh"

cat >"$INSTALL_DIR/setup-models.sh" <<MODELSEOF
#!/usr/bin/env bash
set -euo pipefail
cd "\$(dirname "\$0")"
VENV_BIN="\$(pwd)/.venv/bin"
if [[ -x "\$VENV_BIN/lyricslide-backend" ]]; then
	exec "\$VENV_BIN/lyricslide-backend" setup \${1+"\$@"}
else
	exec "\$VENV_BIN/python" -m lyricslide_backend.cli setup \${1+"\$@"}
fi
MODELSEOF
chmod +x "$INSTALL_DIR/setup-models.sh"
ok "作成しました: $INSTALL_DIR/setup-models.sh (例: ./setup-models.sh --model medium)"

if [[ $IS_MAC -eq 1 ]]; then
	COMMAND_FILE="$INSTALL_DIR/Start LyricSlide AI.command"
	cat >"$COMMAND_FILE" <<COMMANDEOF
#!/usr/bin/env bash
set -euo pipefail
export PYTORCH_ENABLE_MPS_FALLBACK=1
cd "\$(dirname "\$0")"
exec ./start.sh
COMMANDEOF
	chmod +x "$COMMAND_FILE"
	ok "作成しました: $COMMAND_FILE (Finder からダブルクリックで起動できます)"
fi

echo
ok "インストールが完了しました！"
echo
echo "次回以降の起動方法:"
if [[ $IS_MAC -eq 1 ]]; then
	echo "  Finder で \"$INSTALL_DIR/Start LyricSlide AI.command\" をダブルクリック"
	echo "  または: $INSTALL_DIR/start.sh"
else
	echo "  $INSTALL_DIR/start.sh"
fi
echo
echo "起動後、ブラウザで ${PAGES_URL} を開き「ローカル AI バックエンド」に接続してください。"
