from pathlib import Path
import os
import time


def create_stt(*, provider=None, checkpoint=None, **kwargs):
    provider = provider or os.getenv("STT_PROVIDER", "local")
    if provider == "deepinfra":
        from src.common.deepinfra_stt import DeepInfraSTT
        return DeepInfraSTT()
    if provider == "cloudflare":
        from src.common.cloudflare_stt import CloudflareSTT
        return CloudflareSTT()
    if provider == "groq":
        from src.common.groq_stt import GroqSTT
        return GroqSTT(checkpoint)
    if provider != "local":
        raise ValueError("STT_PROVIDER는 local, groq, cloudflare 또는 deepinfra만 가능합니다.")
    return STT(**kwargs)


class STT:

    def __init__(self,
                 model_name="medium",
                 device="cpu",
                 compute_type="int8"):

        from faster_whisper import WhisperModel
        print("Loading Whisper model...")
        self.model = WhisperModel(
            model_name,
            device=device,
            compute_type=compute_type
        )

    def transcribe_file(self, video_path, include_timestamps=False, show_progress=False):
        """Return a Korean transcript, optionally showing Whisper's progress bar."""
        if show_progress:
            print("Whisper 전사 시작 · 음성 데이터를 읽고 있습니다…", flush=True)
        segments, _info = self.model.transcribe(
            str(video_path),
            language="ko",
            log_progress=show_progress,
        )
        lines = []
        for segment in segments:
            text = segment.text.strip()
            if not text:
                continue
            if include_timestamps:
                total_seconds = max(0, int(segment.start))
                hours, remainder = divmod(total_seconds, 3600)
                minutes, seconds = divmod(remainder, 60)
                text = f"[{hours:02d}:{minutes:02d}:{seconds:02d}] {text}"
            lines.append(text)
        return "\n".join(lines)

    def transcribe_folder(self,
                          video_dir,
                          output_dir):

        from tqdm import tqdm
        video_dir = Path(video_dir)
        output_dir = Path(output_dir)

        output_dir.mkdir(parents=True, exist_ok=True)

        videos = sorted(
            [
                f for f in video_dir.iterdir()
                if f.suffix.lower() in [".mp4", ".mov"]
            ]
        )   

        for video in tqdm(videos):

            output_path = output_dir / (video.stem + ".txt")

            if output_path.exists():
                continue

            text = self.transcribe_file(video)

            output_path.write_text(
                text,
                encoding="utf-8"
            )

        print("Done.")


def main():
    """CLI for transcribing one lecture video using the shared STT utility."""
    import argparse

    parser = argparse.ArgumentParser(description="강의 영상의 음성을 전사합니다.")
    parser.add_argument("video", help="전사할 로컬 영상/오디오 파일")
    parser.add_argument("--output", required=True, help="저장할 .txt 경로")
    parser.add_argument("--model", default="medium", help="faster-whisper 모델")
    parser.add_argument("--provider", choices=["local", "groq", "cloudflare", "deepinfra"])
    parser.add_argument("--timestamps", action="store_true")
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parents[2] / ".env")
    args = parser.parse_args()

    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    if output_path.exists():
        parser.error(f"출력 파일이 이미 있습니다: {output_path}")

    start = time.monotonic()
    checkpoint = output_path.with_name(output_path.name + ".parts")
    model = create_stt(provider=args.provider, checkpoint=checkpoint, model_name=args.model)
    transcript = model.transcribe_file(args.video, include_timestamps=args.timestamps, show_progress=True)
    if not transcript.strip():
        parser.error("전사 결과가 비어 있습니다.")
    print(f"이번 실행 소요 시간 {time.monotonic()-start:.1f}초")
    output_path.write_text(transcript + "\n", encoding="utf-8")
    print(f"전사 저장 완료: {output_path}")


if __name__ == "__main__":
    main()
