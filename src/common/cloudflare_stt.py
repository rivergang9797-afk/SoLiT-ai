"""Korean transcription through Cloudflare Workers AI."""
import base64
import csv
import os
from pathlib import Path
import subprocess
import tempfile

import httpx

from .media import video_duration_seconds

from .segmented_stt import SegmentedSTT, format_result


class SegmentLimitError(RuntimeError):
    pass


class CloudflareSTT(SegmentedSTT):
    provider = "Cloudflare"
    # One second of headroom for MP3 frame padding at exactly 40 minutes.
    segment_seconds = 2401
    timeout = httpx.Timeout(360, connect=15, write=90)

    def __init__(self):
        account = os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip()
        self.token = os.getenv("CLOUDFLARE_API_TOKEN", "").strip()
        if not account or not self.token:
            raise ValueError("CLOUDFLARE_ACCOUNT_ID와 CLOUDFLARE_API_TOKEN을 설정해 주세요.")
        self.url = (f"https://api.cloudflare.com/client/v4/accounts/{account}"
                    "/ai/run/@cf/openai/whisper-large-v3-turbo")

    def request_segment(self, client, path, index):
        response = client.post(
            self.url, headers={"Authorization": f"Bearer {self.token}"},
            json={"audio": base64.b64encode(path.read_bytes()).decode("ascii"),
                  "language": "ko", "task": "transcribe"},
        )
        if response.status_code in (408, 413, 504, 524):
            raise SegmentLimitError(f"Cloudflare {index}번째 구간 HTTP {response.status_code}")
        if not response.is_success:
            raise RuntimeError(f"Cloudflare 전사 실패 ({index}번째 구간, HTTP {response.status_code})")
        payload = response.json()
        if not payload.get("success") or not isinstance(payload.get("result"), dict):
            raise RuntimeError(f"Cloudflare 응답 오류 ({index}번째 구간)")
        return payload["result"]

    def transcribe_part(self, client, path, index, offset, timestamps):
        try:
            return super().transcribe_part(client, path, index, offset, timestamps)
        except (SegmentLimitError, httpx.ReadTimeout, httpx.WriteTimeout) as error:
            duration = video_duration_seconds(path)
            if duration <= 120:
                raise
            # Retry only the failed part. Copy MP3 packets to avoid lossy re-encoding.
            seconds = min(660, duration / 2)
            print(f"Cloudflare {index} 구간 재분할 · {error} · {seconds:.0f}초 단위", flush=True)
        lines = []
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            subprocess.run([
                "ffmpeg", "-nostdin", "-v", "error", "-i", str(path.resolve()),
                "-map", "0:a:0", "-c:a", "copy", "-f", "segment",
                "-segment_time", str(seconds), "-segment_list", "parts.csv",
                "-segment_list_type", "csv", "%04d.mp3",
            ], cwd=root, check=True)
            with (root / "parts.csv").open() as manifest:
                parts = list(csv.reader(manifest))
            if len(parts) < 2:
                raise RuntimeError("Cloudflare 전사 구간 재분할 실패")
            for n, (name, start, _) in enumerate(parts, 1):
                lines.extend(self.transcribe_part(client, root / name, f"{index}.{n}",
                                                  offset + float(start), timestamps))
        return lines
