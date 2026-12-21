"""Prepare video, audio, image, or PDF evidence for lecture analysis."""
from concurrent.futures import ThreadPoolExecutor
import os
import shutil
import time

from src.common.media import extract_board_frames, video_duration_seconds

VIDEO_EXTENSIONS = {"video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm"}
AUDIO_EXTENSIONS = {
    "audio/mpeg": ".mp3",
    "audio/mp4": ".m4a",
    "audio/wav": ".wav",
    "audio/ogg": ".ogg",
    "audio/flac": ".flac",
    "audio/webm": ".webm",
    "audio/aac": ".aac",
}
VISUAL_EXTENSIONS = {
    "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp",
    "application/pdf": ".pdf",
}
MAX_MEDIA_SECONDS = 120 * 60
MAX_IMAGE_BYTES = 10 * 1024**2
MAX_PDF_BYTES = 100 * 1024**2


def prepare_lecture_source(root, lecture, download, transcribe):
    mime = lecture.get("mime_type") or "video/mp4"
    extension = VIDEO_EXTENSIONS.get(mime) or AUDIO_EXTENSIONS.get(mime) or VISUAL_EXTENSIONS.get(mime)
    if extension is None:
        raise ValueError(f"지원하지 않는 강의 자료 형식입니다: {mime}")

    size = int(lecture.get("size_bytes") or 0)
    limit = MAX_PDF_BYTES if mime == "application/pdf" else MAX_IMAGE_BYTES
    limit_message = f"강의 자료는 파일당 {limit // 1024**2} MiB까지 분석할 수 있습니다."
    if mime in VISUAL_EXTENSIONS and size > limit:
        raise ValueError(limit_message)
    if size and shutil.disk_usage(root).free < size + 2 * 1024**3:
        raise RuntimeError("임시 저장 공간이 부족합니다. 자료 크기와 여유 공간을 확인해 주세요.")

    title = lecture.get("title") or lecture["lecture_id"]
    transcript_path = root / "transcript.txt"
    frames_dir = root / "frames"
    frames_dir.mkdir()
    source = root / f"source{extension}"

    print(f"강의 자료 다운로드 시작: {title}", flush=True)
    started = time.monotonic()
    download(source)
    print(f"강의 자료 다운로드 완료 ({time.monotonic()-started:.1f}초): {title}", flush=True)

    if mime in VISUAL_EXTENSIONS:
        if source.stat().st_size > limit:
            raise ValueError(limit_message)
        source.rename(frames_dir / source.name)
        transcript = ""
    else:
        duration = video_duration_seconds(source)
        if duration > MAX_MEDIA_SECONDS:
            raise ValueError("영상과 음성은 최대 120분까지 분석할 수 있습니다.")
        started = time.monotonic()
        if mime in VIDEO_EXTENSIONS:
            with ThreadPoolExecutor(max_workers=1) as pool:
                frames = pool.submit(_extract_frames, source, frames_dir)
                transcript = _transcribe(source, title, transcribe)
                frames.result()
            print(f"전사·판서 병렬 처리 완료 ({time.monotonic()-started:.1f}초)", flush=True)
        else:
            transcript = _transcribe(source, title, transcribe)

    transcript_path.write_text(transcript, encoding="utf-8")
    return transcript_path, frames_dir

def _transcribe(source, title, transcribe):
    print(f"음성 전사 시작: {title}", flush=True)
    started = time.monotonic()
    transcript = transcribe(source)
    if not transcript.strip():
        raise ValueError("자료에서 음성을 전사하지 못했습니다.")
    print(f"음성 전사 완료 ({time.monotonic()-started:.1f}초): {title}", flush=True)
    return transcript


def _extract_frames(source, frames_dir):
    started = time.monotonic()
    mode = os.getenv("BOARD_FRAME_MODE", "seek")
    frames = extract_board_frames(
        source, frames_dir, mode=mode,
        max_frames=int(os.getenv("MAX_BOARD_FRAMES", "60")),
        interval_seconds=int(os.getenv("BOARD_FRAME_INTERVAL_SECONDS", "120")),
    )
    print(f"판서 프레임 추출 완료 ({time.monotonic()-started:.1f}초): {len(frames)}장", flush=True)
