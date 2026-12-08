"""Audio upload management, SHA-256 deduplicated caching, FFmpeg/ffprobe helpers, and Range delivery."""

from __future__ import annotations

import hashlib
import json
import mimetypes
import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import BinaryIO

import anyio
from fastapi import UploadFile
from fastapi.responses import FileResponse

from lyricslide_backend.schemas import AudioUploadResponse

AUDIO_ID_RE = re.compile(r"^[a-fA-F0-9]{16,64}$")
SAFE_EXT_RE = re.compile(r"^\.[a-z0-9]{1,10}$")

WEB_PLAYABLE_EXTENSIONS: frozenset[str] = frozenset(
    {
        ".mp3",
        ".wav",
        ".ogg",
        ".oga",
        ".opus",
        ".flac",
        ".m4a",
        ".aac",
        ".webm",
    }
)

WEB_PLAYABLE_CODECS: frozenset[str] = frozenset(
    {
        "mp3",
        "pcm_s16le",
        "pcm_s24le",
        "pcm_s32le",
        "pcm_f32le",
        "pcm_u8",
        "vorbis",
        "opus",
        "flac",
        "aac",
    }
)

EXT_TO_MEDIA_TYPE: dict[str, str] = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".oga": "audio/ogg",
    ".opus": "audio/ogg",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".webm": "audio/webm",
}

UPLOAD_CHUNK_SIZE = 1024 * 1024  # 1 MiB


class AudioNotFoundError(FileNotFoundError):
    """Raised when an audioId or derived asset (source/vocals) does not exist."""


class AudioProcessingError(RuntimeError):
    """Raised when ffprobe/ffmpeg fails or an uploaded file is invalid."""


@dataclass(frozen=True)
class AudioProbeInfo:
    duration_ms: int
    sample_rate: int
    channels: int
    codec_name: str
    format_name: str
    has_video: bool


@dataclass(frozen=True)
class AudioRecord:
    audio_id: str
    filename: str
    original_filename: str
    source_filename: str
    source_media_type: str
    duration_ms: int
    sample_rate: int
    channels: int
    format_name: str
    needs_transcode: bool

    def to_upload_response(self) -> AudioUploadResponse:
        return AudioUploadResponse(
            audio_id=self.audio_id,
            filename=self.filename,
            duration_ms=self.duration_ms,
            sample_rate=self.sample_rate,
            channels=self.channels,
            needs_transcode=self.needs_transcode,
            source_url=f"/api/audio/{self.audio_id}/source",
        )


def validate_audio_id(audio_id: str) -> str:
    """Validate audioId format to prevent path traversal."""
    if not AUDIO_ID_RE.fullmatch(audio_id):
        raise AudioNotFoundError(f"Invalid audioId: {audio_id!r}")
    return audio_id.lower()


def _sanitize_extension(filename: str) -> str:
    ext = Path(filename).suffix.lower()
    if SAFE_EXT_RE.fullmatch(ext):
        return ext
    return ".bin"


def _guess_media_type(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in EXT_TO_MEDIA_TYPE:
        return EXT_TO_MEDIA_TYPE[ext]
    guessed, _ = mimetypes.guess_type(str(path))
    return guessed or "application/octet-stream"


def _require_binary(name: str) -> str:
    binary = shutil.which(name)
    if binary is None:
        raise AudioProcessingError(f"Required binary '{name}' is not installed or not in PATH.")
    return binary


def probe_audio(path: Path) -> AudioProbeInfo:
    """Inspect media file metadata using ffprobe."""
    ffprobe = _require_binary("ffprobe")
    cmd = [
        ffprobe,
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        detail = proc.stderr.strip() or f"exit code {proc.returncode}"
        raise AudioProcessingError(f"ffprobe failed for {path.name}: {detail}")

    try:
        payload = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise AudioProcessingError(f"ffprobe returned invalid JSON: {exc}") from exc

    streams = payload.get("streams") or []
    fmt = payload.get("format") or {}

    audio_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if audio_stream is None:
        raise AudioProcessingError("Uploaded media contains no audio stream.")

    has_video = any(
        s.get("codec_type") == "video"
        and not bool((s.get("disposition") or {}).get("attached_pic"))
        for s in streams
    )

    try:
        sample_rate = int(audio_stream.get("sample_rate") or 0)
    except (TypeError, ValueError):
        sample_rate = 0
    if sample_rate <= 0:
        raise AudioProcessingError("Unable to determine audio sample rate.")

    try:
        channels = int(audio_stream.get("channels") or 0)
    except (TypeError, ValueError):
        channels = 0
    if channels <= 0:
        channels = 1

    raw_duration = audio_stream.get("duration") or fmt.get("duration")
    duration_ms = 0
    if raw_duration is not None:
        try:
            duration_ms = max(0, round(float(raw_duration) * 1000))
        except (TypeError, ValueError):
            duration_ms = 0

    codec_name = str(audio_stream.get("codec_name") or "").lower()
    format_name = str(fmt.get("format_name") or "").lower()

    return AudioProbeInfo(
        duration_ms=duration_ms,
        sample_rate=sample_rate,
        channels=channels,
        codec_name=codec_name,
        format_name=format_name,
        has_video=has_video,
    )


def needs_web_transcode(extension: str, probe: AudioProbeInfo) -> bool:
    """Return True if the media must be transcoded for reliable browser audio playback."""
    if probe.has_video:
        return True
    if extension.lower() not in WEB_PLAYABLE_EXTENSIONS:
        return True
    if probe.codec_name not in WEB_PLAYABLE_CODECS:
        return True
    return False


def transcode_to_web_audio(input_path: Path, output_path: Path) -> None:
    """Transcode video or non-standard audio to web-playable AAC (.m4a) with faststart."""
    ffmpeg = _require_binary("ffmpeg")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_name(f".{output_path.stem}.{os.getpid()}.tmp.m4a")
    cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(input_path),
        "-vn",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        str(tmp_path),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            detail = proc.stderr.strip() or f"exit code {proc.returncode}"
            raise AudioProcessingError(f"FFmpeg transcode failed: {detail}")
        os.replace(tmp_path, output_path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


def cleanup_orphan_tmp_files(directory: Path) -> int:
    """Safely remove orphaned atomic-write temporary files (`.*.tmp.*`) under `directory`.

    Traverses `directory` recursively so it can clean both a single audio cache entry
    directory and the top-level cache root on startup. Returns the number of removed files.
    """
    root = Path(directory)
    if not root.is_dir():
        return 0
    removed = 0
    for candidate in root.rglob(".*.tmp.*"):
        try:
            if candidate.is_file() and not candidate.is_symlink():
                candidate.unlink(missing_ok=True)
                removed += 1
        except OSError:
            continue
    return removed


def build_normalized_wav_command(
    input_path: Path,
    output_tmp_path: Path,
    *,
    sample_rate: int = 44100,
    channels: int = 2,
) -> list[str]:
    """Build the FFmpeg command that converts media into 16-bit PCM WAV at `output_tmp_path`."""
    ffmpeg = _require_binary("ffmpeg")
    return [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(input_path),
        "-vn",
        "-ac",
        str(channels),
        "-ar",
        str(sample_rate),
        "-c:a",
        "pcm_s16le",
        str(output_tmp_path),
    ]


def convert_to_normalized_wav(
    input_path: Path,
    output_path: Path,
    *,
    sample_rate: int = 44100,
    channels: int = 2,
) -> None:
    """Convert any media file into a normalized 16-bit PCM WAV for Demucs / alignment."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_name(f".{output_path.stem}.{os.getpid()}.tmp.wav")
    cmd = build_normalized_wav_command(
        input_path,
        tmp_path,
        sample_rate=sample_rate,
        channels=channels,
    )
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            detail = proc.stderr.strip() or f"exit code {proc.returncode}"
            raise AudioProcessingError(f"FFmpeg WAV conversion failed: {detail}")
        os.replace(tmp_path, output_path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


def build_audio_file_response(
    path: Path,
    *,
    media_type: str | None = None,
    filename: str | None = None,
) -> FileResponse:
    """Return a Range-capable FileResponse for audio seeking."""
    if not path.is_file():
        raise AudioNotFoundError(f"Audio file not found: {path}")
    resolved_media_type = media_type or _guess_media_type(path)
    headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=3600",
    }
    return FileResponse(
        path=path,
        media_type=resolved_media_type,
        filename=filename,
        headers=headers,
        content_disposition_type="inline",
    )


class AudioStore:
    """SHA-256 content-addressed audio cache backed by the local filesystem."""

    def __init__(self, cache_dir: Path) -> None:
        self.cache_dir = Path(cache_dir)
        self.audio_root = self.cache_dir / "audio"
        self.tmp_root = self.cache_dir / "tmp"

    def _entry_dir(self, audio_id: str) -> Path:
        return self.audio_root / validate_audio_id(audio_id)

    def _meta_path(self, audio_id: str) -> Path:
        return self._entry_dir(audio_id) / "meta.json"

    def _load_record(self, audio_id: str) -> AudioRecord | None:
        meta_path = self._meta_path(audio_id)
        if not meta_path.is_file():
            return None
        try:
            raw = json.loads(meta_path.read_text(encoding="utf-8"))
            record = AudioRecord(**raw)
        except (OSError, json.JSONDecodeError, TypeError):
            return None
        source_path = self._entry_dir(audio_id) / record.source_filename
        if not source_path.is_file():
            return None
        return record

    def _write_record(self, record: AudioRecord) -> None:
        entry_dir = self._entry_dir(record.audio_id)
        entry_dir.mkdir(parents=True, exist_ok=True)
        meta_path = self._meta_path(record.audio_id)
        tmp_path = entry_dir / f".meta.{os.getpid()}.tmp.json"
        try:
            tmp_path.write_text(
                json.dumps(asdict(record), ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            os.replace(tmp_path, meta_path)
        finally:
            tmp_path.unlink(missing_ok=True)

    async def save_upload(self, upload_file: UploadFile) -> AudioUploadResponse:
        """Stream an uploaded file to disk, hash with SHA-256, and deduplicate."""
        self.tmp_root.mkdir(parents=True, exist_ok=True)
        filename = Path(upload_file.filename or "audio.bin").name
        ext = _sanitize_extension(filename)

        fd, tmp_name = tempfile.mkstemp(prefix="upload_", suffix=ext, dir=self.tmp_root)
        tmp_path = Path(tmp_name)
        hasher = hashlib.sha256()
        total_bytes = 0

        try:
            with os.fdopen(fd, "wb") as out_fp:
                while True:
                    chunk = await upload_file.read(UPLOAD_CHUNK_SIZE)
                    if not chunk:
                        break
                    total_bytes += len(chunk)
                    hasher.update(chunk)
                    out_fp.write(chunk)

            if total_bytes == 0:
                raise AudioProcessingError("Uploaded file is empty.")

            audio_id = hasher.hexdigest()
            return await anyio.to_thread.run_sync(
                lambda: self._ingest_temp_file(
                    tmp_path, audio_id=audio_id, filename=filename
                )
            )
        finally:
            tmp_path.unlink(missing_ok=True)

    def ingest_stream(self, stream: BinaryIO, filename: str) -> AudioUploadResponse:
        """Synchronous helper to ingest a binary stream into the SHA-256 cache."""
        self.tmp_root.mkdir(parents=True, exist_ok=True)
        clean_name = Path(filename or "audio.bin").name
        ext = _sanitize_extension(clean_name)

        fd, tmp_name = tempfile.mkstemp(prefix="upload_", suffix=ext, dir=self.tmp_root)
        tmp_path = Path(tmp_name)
        hasher = hashlib.sha256()
        total_bytes = 0

        try:
            with os.fdopen(fd, "wb") as out_fp:
                while True:
                    chunk = stream.read(UPLOAD_CHUNK_SIZE)
                    if not chunk:
                        break
                    total_bytes += len(chunk)
                    hasher.update(chunk)
                    out_fp.write(chunk)

            if total_bytes == 0:
                raise AudioProcessingError("Uploaded file is empty.")

            audio_id = hasher.hexdigest()
            return self._ingest_temp_file(tmp_path, audio_id=audio_id, filename=clean_name)
        finally:
            tmp_path.unlink(missing_ok=True)

    def _ingest_temp_file(
        self, tmp_path: Path, *, audio_id: str, filename: str
    ) -> AudioUploadResponse:
        existing = self._load_record(audio_id)
        if existing is not None:
            return existing.to_upload_response()

        entry_dir = self._entry_dir(audio_id)
        entry_dir.mkdir(parents=True, exist_ok=True)

        ext = _sanitize_extension(filename)
        original_filename = f"original{ext}"
        original_path = entry_dir / original_filename

        # Probe before committing into cache so invalid files never pollute the store.
        probe = probe_audio(tmp_path)
        shutil.move(str(tmp_path), str(original_path))

        do_transcode = needs_web_transcode(ext, probe)
        if do_transcode:
            source_filename = "source.m4a"
            source_path = entry_dir / source_filename
            transcode_to_web_audio(original_path, source_path)
            source_probe = probe_audio(source_path)
            duration_ms = source_probe.duration_ms or probe.duration_ms
            sample_rate = source_probe.sample_rate
            channels = source_probe.channels
            source_media_type = "audio/mp4"
        else:
            source_filename = original_filename
            source_path = original_path
            duration_ms = probe.duration_ms
            sample_rate = probe.sample_rate
            channels = probe.channels
            source_media_type = _guess_media_type(source_path)

        record = AudioRecord(
            audio_id=audio_id,
            filename=filename,
            original_filename=original_filename,
            source_filename=source_filename,
            source_media_type=source_media_type,
            duration_ms=duration_ms,
            sample_rate=sample_rate,
            channels=channels,
            format_name=probe.format_name,
            needs_transcode=do_transcode,
        )
        self._write_record(record)
        return record.to_upload_response()

    def get_record(self, audio_id: str) -> AudioRecord:
        record = self._load_record(audio_id)
        if record is None:
            raise AudioNotFoundError(f"Audio not found: {audio_id}")
        return record

    def get_source_path(self, audio_id: str) -> tuple[Path, str]:
        record = self.get_record(audio_id)
        path = self._entry_dir(audio_id) / record.source_filename
        if not path.is_file():
            raise AudioNotFoundError(f"Source audio missing for audioId={audio_id}")
        return path, record.source_media_type

    def get_entry_dir(self, audio_id: str) -> Path:
        """Return the cache directory for a validated `audio_id`."""
        return self._entry_dir(audio_id)

    def cleanup_audio_tmp_files(self, audio_id: str) -> int:
        """Remove orphaned `.*.tmp.*` files in the cache directory for `audio_id`."""
        try:
            entry_dir = self._entry_dir(audio_id)
        except AudioNotFoundError:
            return 0
        return cleanup_orphan_tmp_files(entry_dir)

    def normalized_wav_path(self, audio_id: str) -> Path:
        """Return the canonical cache path for the normalized 44.1kHz stereo PCM_16 WAV."""
        self.get_record(audio_id)
        return self._entry_dir(audio_id) / "normalized.wav"

    def get_normalized_wav_path(self, audio_id: str) -> Path | None:
        """Return cached normalized WAV path if already created and non-empty, else None."""
        wav_path = self.normalized_wav_path(audio_id)
        if wav_path.is_file() and wav_path.stat().st_size > 0:
            return wav_path
        return None

    def get_normalization_input_path(self, audio_id: str) -> Path:
        """Return the preferred input media path to feed into FFmpeg normalization."""
        record = self.get_record(audio_id)
        entry_dir = self._entry_dir(audio_id)
        original_path = entry_dir / record.original_filename
        source_path = entry_dir / record.source_filename
        return original_path if original_path.is_file() else source_path

    def ensure_normalized_wav(self, audio_id: str) -> Path:
        """Return (creating if needed) a cached 44.1kHz stereo PCM_16 WAV."""
        cached = self.get_normalized_wav_path(audio_id)
        if cached is not None:
            return cached
        wav_path = self.normalized_wav_path(audio_id)
        input_path = self.get_normalization_input_path(audio_id)
        convert_to_normalized_wav(input_path, wav_path)
        return wav_path

    def vocals_cache_path(self, audio_id: str) -> Path:
        """Return the canonical cache path where Demucs vocals WAV is stored."""
        self.get_record(audio_id)
        return self._entry_dir(audio_id) / "vocals.wav"

    def get_vocals_path(self, audio_id: str) -> Path | None:
        """Return cached vocals WAV path if already separated and non-empty, else None."""
        path = self.vocals_cache_path(audio_id)
        if path.is_file() and path.stat().st_size > 0:
            return path
        return None
