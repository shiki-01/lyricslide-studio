"""Backend runtime configuration."""

from __future__ import annotations

import os
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

from lyricslide_backend import __version__

DEFAULT_CORS_ORIGIN_REGEX = (
    r"^https://([a-zA-Z0-9-]+\.)+pages\.dev$"
    r"|^https?://(localhost|127\.0\.0\.1)(:\d+)?$"
)


def _parse_csv_env(name: str) -> list[str]:
    raw = os.getenv(name, "").strip()
    if not raw:
        return []
    return [item.strip() for item in raw.split(",") if item.strip()]


def _default_cache_dir() -> Path:
    backend_root = Path(__file__).resolve().parents[2]
    if (backend_root / "pyproject.toml").exists():
        return backend_root / ".cache"
    return Path(tempfile.gettempdir()) / "lyricslide-studio" / "cache"


@dataclass(frozen=True)
class Settings:
    """Application settings loaded from environment variables."""

    app_name: str = "LyricSlide Studio Backend"
    version: str = __version__
    host: str = "127.0.0.1"
    port: int = 8765
    data_dir: Path = field(
        default_factory=lambda: Path(tempfile.gettempdir()) / "lyricslide-studio"
    )
    cache_dir: Path = field(default_factory=_default_cache_dir)
    cancel_grace_seconds: float = 3.0
    cors_allow_origins: list[str] = field(default_factory=list)
    cors_allow_origin_regex: str = DEFAULT_CORS_ORIGIN_REGEX
    default_language: str = "ja"
    default_model: str = "large-v3-turbo"
    default_engine: str = "stable-ts"

    @classmethod
    def from_env(cls) -> Settings:
        data_dir_env = os.getenv("LYRICSLIDE_DATA_DIR")
        data_dir = (
            Path(data_dir_env)
            if data_dir_env
            else Path(tempfile.gettempdir()) / "lyricslide-studio"
        )
        cache_dir_env = os.getenv("LYRICSLIDE_CACHE_DIR")
        if cache_dir_env:
            cache_dir = Path(cache_dir_env)
        elif data_dir_env:
            cache_dir = data_dir / "cache"
        else:
            cache_dir = _default_cache_dir()
        return cls(
            host=os.getenv("LYRICSLIDE_HOST", "127.0.0.1"),
            port=int(os.getenv("LYRICSLIDE_PORT", "8765")),
            data_dir=data_dir,
            cache_dir=cache_dir,
            cancel_grace_seconds=float(
                os.getenv("LYRICSLIDE_CANCEL_GRACE_SECONDS", "3.0")
            ),
            cors_allow_origins=_parse_csv_env("LYRICSLIDE_CORS_ORIGINS"),
            cors_allow_origin_regex=os.getenv(
                "LYRICSLIDE_CORS_ORIGIN_REGEX",
                DEFAULT_CORS_ORIGIN_REGEX,
            ),
            default_language=os.getenv("LYRICSLIDE_DEFAULT_LANGUAGE", "ja"),
            default_model=os.getenv("LYRICSLIDE_DEFAULT_MODEL", "large-v3-turbo"),
            default_engine=os.getenv("LYRICSLIDE_DEFAULT_ENGINE", "stable-ts"),
        )


def get_settings() -> Settings:
    """Return current settings derived from environment variables."""
    return Settings.from_env()
