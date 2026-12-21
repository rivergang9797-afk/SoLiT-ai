"""Groq transcription with optional local CLI checkpoints."""
import csv
import os
import subprocess
import tempfile
from pathlib import Path

import httpx


class GroqSTT:
    def __init__(self, checkpoint=None):
        self.key = os.getenv("GROQ_API_KEY")
        if not self.key:
            raise ValueError("GROQ_API_KEY가 필요합니다.")
        self.model = os.getenv("GROQ_STT_MODEL", "whisper-large-v3-turbo")
        self.prompt = os.getenv("GROQ_STT_PROMPT", "").strip()
        self.checkpoint = checkpoint

    def transcribe_file(self, video_path, include_timestamps=False, show_progress=False):
        source = Path(video_path).resolve()
        stat = source.stat()
        identity = (source, stat.st_size, stat.st_mtime_ns, self.model, include_timestamps)
        if self.prompt:
            identity += (self.prompt,)
        lines = []
        with tempfile.TemporaryDirectory() as folder, httpx.Client(timeout=180) as client:
            root = Path(folder)
            subprocess.run([
                "ffmpeg", "-nostdin", "-v", "error", "-i", str(source),
                "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame",
                "-b:a", "64k", "-f", "segment", "-segment_time", "1500",
                "-segment_list", "parts.csv", "-segment_list_type", "csv", "%04d.mp3",
            ], cwd=root, check=True)
            with (root / "parts.csv").open() as manifest:
                parts = list(csv.reader(manifest))
            for index, (name, start, _) in enumerate(parts):
                if show_progress:
                    print(f"Groq {self.model} · {index+1}/{len(parts)}", flush=True)
                cache = None
                if self.checkpoint:
                    import hashlib
                    tag = hashlib.sha256(repr(identity).encode()).hexdigest()
                    cache = self.checkpoint / f"{tag}-{index}.txt"
                    if cache.exists():
                        lines.extend(cache.read_text(encoding="utf-8").splitlines())
                        continue
                with (root / name).open("rb") as audio:
                    response = client.post(
                        "https://api.groq.com/openai/v1/audio/transcriptions",
                        headers={"Authorization": f"Bearer {self.key}"},
                        files={"file": (name, audio, "audio/mpeg")},
                        data={
                            "model": self.model, "language": "ko", "response_format": "verbose_json",
                            **({"prompt": self.prompt} if self.prompt else {}),
                        },
                    )
                if response.status_code == 429:
                    wait = response.headers.get("retry-after")
                    hint = f"{wait}초 후" if wait else "한도 회복 후"
                    raise RuntimeError(f"Groq 사용 한도 도달. {hint} 다시 실행해 주세요.")
                response.raise_for_status()
                chunk = []
                for segment in response.json()["segments"]:
                    text = segment["text"].strip()
                    if not text:
                        continue
                    if include_timestamps:
                        hours, rest = divmod(max(0, int(float(start) + segment["start"])), 3600)
                        text = f"[{hours:02}:{rest//60:02}:{rest%60:02}] {text}"
                    chunk.append(text)
                if cache:
                    cache.parent.mkdir(mode=0o700, exist_ok=True)
                    tmp = cache.with_suffix(".tmp")
                    tmp.write_text("\n".join(chunk), encoding="utf-8")
                    tmp.replace(cache)
                lines.extend(chunk)
        return "\n".join(lines)
