"""Korean transcription via DeepInfra's native Whisper API."""
import os

from .segmented_stt import SegmentedSTT


class DeepInfraSTT(SegmentedSTT):
    provider = "DeepInfra"
    url = "https://api.deepinfra.com/v1/inference/openai/whisper-large-v3-turbo"

    def __init__(self):
        self.token = os.getenv("DEEPINFRA_API_KEY", "").strip()
        if not self.token:
            raise ValueError("DEEPINFRA_API_KEY를 설정해 주세요.")

    def request_segment(self, client, path, index):
        with path.open("rb") as audio:
            response = client.post(
                self.url, headers={"Authorization": f"Bearer {self.token}"},
                files={"audio": (path.name, audio, "audio/mpeg")},
                data={"language": "ko", "task": "transcribe"},
            )
        if not response.is_success:
            raise RuntimeError(f"DeepInfra 전사 실패 ({index}번째 구간, HTTP {response.status_code})")
        result = response.json()
        if not isinstance(result, dict) or "segments" not in result:
            raise RuntimeError(f"DeepInfra 응답 오류 ({index}번째 구간)")
        return result
