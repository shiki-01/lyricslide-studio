"""Command-line interface for LyricSlide Studio backend (`serve`, `setup`, `doctor`)."""

from __future__ import annotations

import argparse
import importlib.util
import os
import platform
import shutil
import sys
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, TextIO

from lyricslide_backend import __version__
from lyricslide_backend.config import get_settings
from lyricslide_backend.main import detect_demucs, detect_device, run as run_uvicorn_server
from lyricslide_backend.schemas import DeviceType

DEFAULT_DEMUCS_MODEL = "htdemucs"
SILERO_VAD_REPO = "snakers4/silero-vad:master"
SILERO_VAD_MODEL = "silero_vad"


@dataclass(frozen=True)
class CachedModelFile:
    """Represents a cached model checkpoint file on disk."""

    name: str
    path: Path
    size_bytes: int


@dataclass(frozen=True)
class EnvironmentInfo:
    """Snapshot of local runtime, hardware, dependencies, and model caches."""

    python_version: str
    ffmpeg_available: bool
    ffmpeg_path: str | None
    torch_available: bool
    torch_version: str | None
    cuda_available: bool
    mps_available: bool
    device: DeviceType
    gpu_name: str | None
    demucs_available: bool
    stable_whisper_available: bool
    whisper_cache_dir: Path
    cached_whisper_models: list[CachedModelFile] = field(default_factory=list)
    demucs_cache_dir: Path = field(default_factory=lambda: Path.home() / ".cache/torch/hub/checkpoints")
    demucs_cached_files: list[Path] = field(default_factory=list)
    silero_vad_cache_dir: Path = field(default_factory=lambda: Path.home() / ".cache/torch/hub")
    silero_vad_cached_dirs: list[Path] = field(default_factory=list)

    @property
    def demucs_cached(self) -> bool:
        return len(self.demucs_cached_files) > 0

    @property
    def silero_vad_cached(self) -> bool:
        return len(self.silero_vad_cached_dirs) > 0


def default_whisper_loader(model_name: str) -> Any:
    """Download/verify a Whisper model on CPU to avoid VRAM usage during setup."""
    import stable_whisper  # type: ignore[import-not-found]

    return stable_whisper.load_model(model_name, device="cpu")


def default_demucs_loader(model_name: str = DEFAULT_DEMUCS_MODEL) -> Any:
    """Download/verify the Demucs pretrained model."""
    from demucs.pretrained import get_model  # type: ignore[import-not-found]

    return get_model(model_name)


def default_silero_vad_loader() -> Any:
    """Download/verify the Silero VAD model via torch.hub."""
    import torch  # type: ignore[import-not-found]

    return torch.hub.load(
        SILERO_VAD_REPO,
        SILERO_VAD_MODEL,
        onnx=False,
        trust_repo=True,
    )


@dataclass(frozen=True)
class SetupLoaders:
    """Injectable model loaders for the `setup` command (enables deterministic testing)."""

    whisper: Callable[[str], Any] = default_whisper_loader
    demucs: Callable[[str], Any] = default_demucs_loader
    silero_vad: Callable[[], Any] = default_silero_vad_loader


def _format_bytes(num_bytes: int) -> str:
    size = float(max(0, num_bytes))
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if size < 1024.0 or unit == "TB":
            if unit == "B":
                return f"{int(size)} B"
            return f"{size:.2f} {unit}"
        size /= 1024.0
    return f"{num_bytes} B"


def _resolve_whisper_cache_dir() -> Path:
    xdg_cache = os.environ.get("XDG_CACHE_HOME", "").strip()
    if xdg_cache:
        return Path(xdg_cache) / "whisper"
    return Path.home() / ".cache" / "whisper"


def _resolve_torch_hub_dir(torch_module: Any | None = None) -> Path:
    if torch_module is not None:
        try:
            hub = getattr(torch_module, "hub", None)
            if hub is not None and hasattr(hub, "get_dir"):
                return Path(hub.get_dir())
        except Exception:
            pass
    torch_home = os.environ.get("TORCH_HOME", "").strip()
    if torch_home:
        return Path(torch_home) / "hub"
    xdg_cache = os.environ.get("XDG_CACHE_HOME", "").strip()
    if xdg_cache:
        return Path(xdg_cache) / "torch" / "hub"
    return Path.home() / ".cache" / "torch" / "hub"


def inspect_environment(
    *,
    whisper_cache_dir: Path | None = None,
    torch_hub_dir: Path | None = None,
) -> EnvironmentInfo:
    """Inspect Python, FFmpeg, PyTorch/accelerator, AI packages, and local model caches."""
    ffmpeg_path = shutil.which("ffmpeg")
    torch_spec = importlib.util.find_spec("torch")
    torch_available = torch_spec is not None
    torch_version: str | None = None
    cuda_available = False
    mps_available = False
    torch_module: Any | None = None

    if torch_available:
        try:
            import torch  # type: ignore[import-not-found]

            torch_module = torch
            torch_version = str(getattr(torch, "__version__", "unknown"))
            cuda_available = bool(torch.cuda.is_available())
            mps_backend = getattr(getattr(torch, "backends", None), "mps", None)
            mps_available = bool(mps_backend is not None and mps_backend.is_available())
        except Exception:
            torch_version = "error"

    device, gpu_name = detect_device()
    demucs_available = detect_demucs()
    stable_whisper_available = importlib.util.find_spec("stable_whisper") is not None

    resolved_whisper_dir = whisper_cache_dir or _resolve_whisper_cache_dir()
    cached_whisper_models: list[CachedModelFile] = []
    if resolved_whisper_dir.is_dir():
        for pt_file in sorted(resolved_whisper_dir.glob("*.pt")):
            if pt_file.is_file():
                try:
                    size_bytes = pt_file.stat().st_size
                except OSError:
                    size_bytes = 0
                cached_whisper_models.append(
                    CachedModelFile(
                        name=pt_file.stem,
                        path=pt_file,
                        size_bytes=size_bytes,
                    )
                )

    resolved_hub_dir = torch_hub_dir or _resolve_torch_hub_dir(torch_module)
    demucs_cache_dir = resolved_hub_dir / "checkpoints"
    demucs_cached_files: list[Path] = []
    if demucs_cache_dir.is_dir():
        demucs_cached_files = sorted(
            p for p in demucs_cache_dir.glob("*.th") if p.is_file()
        )

    silero_vad_cached_dirs: list[Path] = []
    if resolved_hub_dir.is_dir():
        silero_vad_cached_dirs = sorted(
            p for p in resolved_hub_dir.glob("snakers4_silero-vad*") if p.is_dir()
        )

    return EnvironmentInfo(
        python_version=platform.python_version(),
        ffmpeg_available=ffmpeg_path is not None,
        ffmpeg_path=ffmpeg_path,
        torch_available=torch_available,
        torch_version=torch_version,
        cuda_available=cuda_available,
        mps_available=mps_available,
        device=device,
        gpu_name=gpu_name,
        demucs_available=demucs_available,
        stable_whisper_available=stable_whisper_available,
        whisper_cache_dir=resolved_whisper_dir,
        cached_whisper_models=cached_whisper_models,
        demucs_cache_dir=demucs_cache_dir,
        demucs_cached_files=demucs_cached_files,
        silero_vad_cache_dir=resolved_hub_dir,
        silero_vad_cached_dirs=silero_vad_cached_dirs,
    )


def resolve_setup_models(
    models_append: list[str] | None,
    models_list: list[str] | None,
    *,
    default_model: str = "large-v3-turbo",
) -> list[str]:
    """Combine `--model` and `--models` values into a deduplicated ordered list."""
    raw_items: list[str] = []
    if models_append:
        raw_items.extend(models_append)
    if models_list:
        raw_items.extend(models_list)

    resolved: list[str] = []
    seen: set[str] = set()
    for item in raw_items:
        for part in item.split(","):
            name = part.strip()
            if name and name not in seen:
                seen.add(name)
                resolved.append(name)

    if not resolved:
        return [default_model]
    return resolved


def _print_ai_install_guide(err_out: TextIO, missing: list[str]) -> None:
    missing_str = ", ".join(missing)
    print(f"Error: Missing required AI dependencies ({missing_str}).", file=err_out)
    print("Install the optional [ai] dependency group and re-run setup:", file=err_out)
    print("  uv --directory backend sync --extra ai", file=err_out)
    print("  # or from inside backend/:", file=err_out)
    print("  uv sync --extra ai", file=err_out)


def _print_environment_summary(env: EnvironmentInfo, out: TextIO) -> None:
    device_desc = env.device
    if env.gpu_name:
        device_desc = f"{env.device} ({env.gpu_name})"
    ffmpeg_desc = f"available ({env.ffmpeg_path})" if env.ffmpeg_available else "MISSING"
    print(f"Python:          {env.python_version}", file=out)
    print(f"FFmpeg:          {ffmpeg_desc}", file=out)
    print(f"Device:          {device_desc}", file=out)
    print(
        f"stable_whisper:  {'installed' if env.stable_whisper_available else 'not installed'}",
        file=out,
    )
    print(
        f"demucs:          {'installed' if env.demucs_available else 'not installed'}",
        file=out,
    )


def run_setup(
    *,
    models: list[str],
    no_demucs: bool = False,
    no_vad: bool = False,
    check_only: bool = False,
    loaders: SetupLoaders | None = None,
    env_info: EnvironmentInfo | None = None,
    out: TextIO | None = None,
    err_out: TextIO | None = None,
) -> int:
    """Execute `lyricslide-backend setup` to inspect environment and pre-download models."""
    stdout = out or sys.stdout
    stderr = err_out or sys.stderr
    resolved_loaders = loaders or SetupLoaders()
    env = env_info or inspect_environment()

    print(f"LyricSlide Backend Setup (v{__version__})", file=stdout)
    print("-" * 48, file=stdout)
    _print_environment_summary(env, stdout)
    print(f"Target Whisper:  {', '.join(models)}", file=stdout)
    print(f"Demucs:          {'skip (--no-demucs)' if no_demucs else DEFAULT_DEMUCS_MODEL}", file=stdout)
    print(f"Silero VAD:      {'skip (--no-vad)' if no_vad else 'enabled'}", file=stdout)

    if not env.ffmpeg_available:
        print(
            "Warning: FFmpeg was not found in PATH. Audio normalization requires FFmpeg.",
            file=stderr,
        )

    if check_only:
        print("-" * 48, file=stdout)
        whisper_names = ", ".join(m.name for m in env.cached_whisper_models) or "(none)"
        print(f"Whisper cache:   {whisper_names}", file=stdout)
        print(f"Demucs cache:    {'present' if env.demucs_cached else 'not cached'}", file=stdout)
        print(f"Silero VAD:      {'present' if env.silero_vad_cached else 'not cached'}", file=stdout)
        print("Check-only mode complete (no models downloaded).", file=stdout)
        return 0

    # Pre-check missing [ai] packages for steps using default loaders.
    missing_pkgs: list[str] = []
    uses_default_whisper = resolved_loaders.whisper is default_whisper_loader
    uses_default_demucs = (not no_demucs) and (resolved_loaders.demucs is default_demucs_loader)
    uses_default_vad = (not no_vad) and (resolved_loaders.silero_vad is default_silero_vad_loader)

    if (uses_default_whisper or uses_default_demucs or uses_default_vad) and not env.torch_available:
        missing_pkgs.append("torch")
    if uses_default_whisper and not env.stable_whisper_available:
        missing_pkgs.append("stable-ts (stable_whisper)")
    if uses_default_demucs and not env.demucs_available:
        missing_pkgs.append("demucs")

    if missing_pkgs:
        _print_ai_install_guide(stderr, missing_pkgs)
        return 1

    steps: list[tuple[str, Callable[[], Any]]] = []
    for model_name in models:
        steps.append(
            (
                f"Whisper model '{model_name}' (CPU verification)",
                lambda name=model_name: resolved_loaders.whisper(name),
            )
        )
    if not no_demucs:
        steps.append(
            (
                f"Demucs model '{DEFAULT_DEMUCS_MODEL}'",
                lambda: resolved_loaders.demucs(DEFAULT_DEMUCS_MODEL),
            )
        )
    if not no_vad:
        steps.append(
            (
                "Silero VAD model",
                resolved_loaders.silero_vad,
            )
        )

    print("-" * 48, file=stdout)
    total = len(steps)
    for idx, (label, loader_fn) in enumerate(steps, start=1):
        print(f"[{idx}/{total}] Downloading & verifying {label}...", file=stdout)
        try:
            loader_fn()
        except (ImportError, ModuleNotFoundError) as exc:
            _print_ai_install_guide(stderr, [str(exc)])
            return 1
        except Exception as exc:
            print(f"Error: Failed to load {label}: {exc}", file=stderr)
            return 1
        print(f"[{idx}/{total}] OK: {label} is ready.", file=stdout)

    print("-" * 48, file=stdout)
    print("Setup complete! All requested models are cached and verified.", file=stdout)
    return 0


def run_doctor(
    *,
    env_info: EnvironmentInfo | None = None,
    out: TextIO | None = None,
) -> int:
    """Execute `lyricslide-backend doctor` and print a diagnostic report."""
    stdout = out or sys.stdout
    env = env_info or inspect_environment()

    print(f"LyricSlide Backend Doctor (v{__version__})", file=stdout)
    print("=" * 48, file=stdout)
    print(f"Python:          {env.python_version}", file=stdout)
    ffmpeg_status = (
        f"OK ({env.ffmpeg_path})"
        if env.ffmpeg_available
        else "MISSING (install ffmpeg and ensure it is in PATH)"
    )
    print(f"FFmpeg:          {ffmpeg_status}", file=stdout)
    print(
        f"PyTorch:         {env.torch_version if env.torch_available else 'not installed'}",
        file=stdout,
    )
    cuda_status = (
        f"available ({env.gpu_name})"
        if env.cuda_available and env.gpu_name
        else ("available" if env.cuda_available else "not available")
    )
    mps_status = "available (Apple Silicon MPS)" if env.mps_available else "not available"
    print(f"CUDA:            {cuda_status}", file=stdout)
    print(f"MPS:             {mps_status}", file=stdout)
    print(f"Active Device:   {env.device}", file=stdout)
    print(f"GPU Name:        {env.gpu_name or 'N/A'}", file=stdout)
    print(
        f"stable-ts:       {'installed' if env.stable_whisper_available else 'not installed'}",
        file=stdout,
    )
    print(
        f"Demucs pkg:      {'installed' if env.demucs_available else 'not installed'}",
        file=stdout,
    )
    print("-" * 48, file=stdout)
    print(f"Whisper Cache:   {env.whisper_cache_dir}", file=stdout)
    if env.cached_whisper_models:
        for item in env.cached_whisper_models:
            print(
                f"  - {item.name} ({item.path.name}, {_format_bytes(item.size_bytes)})",
                file=stdout,
            )
    else:
        print("  (none cached)", file=stdout)

    demucs_cache_status = (
        f"cached ({len(env.demucs_cached_files)} checkpoint file(s))"
        if env.demucs_cached
        else "not cached"
    )
    print(f"Demucs Cache:    {demucs_cache_status} ({env.demucs_cache_dir})", file=stdout)

    if env.silero_vad_cached:
        vad_names = ", ".join(d.name for d in env.silero_vad_cached_dirs)
        vad_status = f"cached ({vad_names})"
    else:
        vad_status = "not cached"
    print(f"Silero VAD:      {vad_status} ({env.silero_vad_cache_dir})", file=stdout)
    print("=" * 48, file=stdout)
    return 0


def build_parser() -> argparse.ArgumentParser:
    """Create the top-level CLI argument parser."""
    settings = get_settings()
    parser = argparse.ArgumentParser(
        prog="lyricslide-backend",
        description="LyricSlide Studio local backend CLI (defaults to `serve` when called with no arguments).",
    )
    subparsers = parser.add_subparsers(dest="command")

    serve_parser = subparsers.add_parser(
        "serve",
        help="Start the local FastAPI/Uvicorn server (single worker).",
    )
    serve_parser.add_argument(
        "--host",
        default=None,
        help=f"Bind host address (default: {settings.host})",
    )
    serve_parser.add_argument(
        "--port",
        type=int,
        default=None,
        help=f"Bind port number (default: {settings.port})",
    )

    setup_parser = subparsers.add_parser(
        "setup",
        help="Pre-download and verify Whisper, Demucs, and Silero VAD models.",
    )
    setup_parser.add_argument(
        "--model",
        action="append",
        dest="models_append",
        metavar="MODEL",
        help=f"Whisper model to download (repeatable, default: {settings.default_model})",
    )
    setup_parser.add_argument(
        "--models",
        nargs="+",
        dest="models_list",
        metavar="MODEL",
        help="One or more Whisper models to download (space or comma separated).",
    )
    setup_parser.add_argument(
        "--no-demucs",
        action="store_true",
        help="Skip downloading the Demucs vocal separation model.",
    )
    setup_parser.add_argument(
        "--no-vad",
        action="store_true",
        help="Skip downloading the Silero VAD model.",
    )
    setup_parser.add_argument(
        "--check-only",
        action="store_true",
        help="Only check environment and caches without downloading models.",
    )

    subparsers.add_parser(
        "doctor",
        help="Inspect FFmpeg, PyTorch, CUDA/MPS, and cached models.",
    )

    return parser


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """Parse CLI arguments, defaulting empty invocation to `serve` for backward compatibility."""
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    if len(raw_argv) == 0:
        raw_argv = ["serve"]
    parser = build_parser()
    return parser.parse_args(raw_argv)


def main(
    argv: list[str] | None = None,
    *,
    server_runner: Callable[[str, int], None] | None = None,
    setup_loaders: SetupLoaders | None = None,
    env_info: EnvironmentInfo | None = None,
    out: TextIO | None = None,
    err_out: TextIO | None = None,
) -> int:
    """CLI entry point registered as `lyricslide-backend`."""
    args = parse_args(argv)
    settings = get_settings()

    if args.command == "serve" or args.command is None:
        host = args.host if getattr(args, "host", None) is not None else settings.host
        port = args.port if getattr(args, "port", None) is not None else settings.port
        runner = server_runner or (lambda h, p: run_uvicorn_server(host=h, port=p))
        runner(host, port)
        return 0

    if args.command == "setup":
        models = resolve_setup_models(
            args.models_append,
            args.models_list,
            default_model=settings.default_model,
        )
        return run_setup(
            models=models,
            no_demucs=bool(args.no_demucs),
            no_vad=bool(args.no_vad),
            check_only=bool(args.check_only),
            loaders=setup_loaders,
            env_info=env_info,
            out=out,
            err_out=err_out,
        )

    if args.command == "doctor":
        return run_doctor(env_info=env_info, out=out)

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
