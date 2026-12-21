"""Shared MP3 segmentation and timestamp handling for remote Whisper models."""
import csv
from pathlib import Path
import subprocess
import tempfile

import httpx


class SegmentedSTT:
    segment_seconds = 660
    timeout = 180

    def request_segment(self, client, path, index):
        raise NotImplementedError

    def transcribe_file(self, video_path, include_timestamps=False, show_progress=False):
        lines = []
        with tempfile.TemporaryDirectory() as folder, httpx.Client(timeout=self.timeout) as client:
            root = Path(folder)
            # Match the Groq experiment's audio encoding.
            subprocess.run([
                "ffmpeg", "-nostdin", "-v", "error", "-i", str(Path(video_path).resolve()),
                "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame",
                "-b:a", "64k", "-f", "segment", "-segment_time", str(self.segment_seconds),
                "-segment_list", "parts.csv", "-segment_list_type", "csv", "%04d.mp3",
            ], cwd=root, check=True)
            with (root / "parts.csv").open() as manifest:
                parts = list(csv.reader(manifest))
            for index, (name, start, _) in enumerate(parts, 1):
                if show_progress:
                    print(f"{self.provider} Whisper Turbo · {index}/{len(parts)}", flush=True)
                lines.extend(self.transcribe_part(client, root / name, index, float(start),
                                                  include_timestamps))
        return "\n".join(lines)

    def transcribe_part(self, client, path, index, offset, timestamps):
        return format_result(self.request_segment(client, path, index), offset, timestamps)


def format_result(result, offset, timestamps):
    if not timestamps and result.get("text"):
        return [result["text"].strip()]
    segments = result.get("segments")
    if not isinstance(segments, list) or (not segments and result.get("text")):
        raise RuntimeError("STT 응답에 전사 구간 정보가 없습니다.")
    lines = []
    for segment in segments:
        text = segment["text"].strip()
        if not text:
            continue
        if timestamps:
            hours, rest = divmod(int(offset + max(0, float(segment["start"]))), 3600)
            text = f"[{hours:02}:{rest//60:02}:{rest%60:02}] {text}"
        lines.append(text)
    return lines
