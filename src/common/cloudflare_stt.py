"""Korean transcription through Cloudflare Workers AI."""
import base64
import os

from .segmented_stt import SegmentedSTT, format_result


class CloudflareSTT(SegmentedSTT):
    provider = "Cloudflare"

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
        if not response.is_success:
            raise RuntimeError(f"Cloudflare 전사 실패 ({index}번째 구간, HTTP {response.status_code})")
        payload = response.json()
        if not payload.get("success") or not isinstance(payload.get("result"), dict):
            raise RuntimeError(f"Cloudflare 응답 오류 ({index}번째 구간)")
        return payload["result"]
