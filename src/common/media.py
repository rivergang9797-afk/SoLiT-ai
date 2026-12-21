"""Small local-media helpers shared by SoLiT pipelines."""
import argparse
import json
import shutil
import tempfile
import subprocess
from pathlib import Path


def video_duration_seconds(video_path: Path) -> float:
    if not shutil.which("ffprobe"):
        raise RuntimeError("ffprobe를 찾을 수 없습니다. ffmpeg를 설치해 주세요.")
    result = subprocess.run(
        [
            "ffprobe", "-v", "error", "-show_entries", "format=duration",
            "-of", "json", str(video_path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    return float(json.loads(result.stdout)["format"]["duration"])


def _seek_frames(video, output, times):
    # Publish only after every seek succeeds so fallback cannot mix two sets.
    with tempfile.TemporaryDirectory(dir=output) as scratch:
        files = []
        for i, seconds in enumerate(times, 1):
            target = output / f"frame_{i:03d}_t{int(seconds):05d}s.jpg"
            path = Path(scratch) / target.name
            # Decode a short window and keep the last frame preceding the midpoint.
            lead = min(1.0, seconds)
            filters = f"fps=1/{2*lead}," if lead else ""
            subprocess.run([
                "ffmpeg", "-nostdin", "-v", "error", "-ss", str(seconds - lead), "-i", str(video),
                "-vf", filters + "scale='min(1280,iw)':-2", "-frames:v", "1",
                "-q:v", "3", "-n", str(path),
            ], check=True)
            if not path.exists() or not path.stat().st_size:
                raise RuntimeError("지정 시점에서 판서를 추출하지 못했습니다.")
            files.append((path, target))
        return [path.rename(target) for path, target in files]


def extract_board_frames(video_path, output_dir, max_frames=60, interval_seconds=120, *, mode="fps"):
    """Extract JPEG frames at a fixed interval, up to a safety cap."""
    video_path = Path(video_path)
    output_dir = Path(output_dir)
    if not video_path.is_file():
        raise FileNotFoundError(f"영상 파일을 찾을 수 없습니다: {video_path}")
    if interval_seconds < 1:
        raise ValueError("interval_seconds는 1 이상이어야 합니다.")
    if max_frames < 1:
        raise ValueError("max_frames는 1 이상이어야 합니다.")
    if not shutil.which("ffmpeg"):
        raise RuntimeError("ffmpeg를 찾을 수 없습니다. ffmpeg를 설치해 주세요.")

    output_dir.mkdir(parents=True, exist_ok=True)
    pattern = output_dir / "raw_%03d.jpg"
    if any(output_dir.glob("frame_*.jpg")):
        raise FileExistsError(
            f"프레임 파일이 이미 있습니다. 비어 있는 폴더를 지정해 주세요: {output_dir}"
        )

    duration = video_duration_seconds(video_path)
    interval = float(interval_seconds)
    if mode not in ("seek", "fps"):
        raise ValueError("판서 추출 방식은 seek 또는 fps여야 합니다.")
    # FFmpeg's fps filter normally samples near the middle of each interval.
    times = [(i + 0.5) * interval for i in range(min(max_frames, int(duration / interval + 0.5)))]
    if mode == "seek" or not times:
        try:
            return _seek_frames(video_path, output_dir, times or [0])
        except (subprocess.CalledProcessError, RuntimeError):
            print("판서 탐색 실패 · 전체 디코딩으로 재시도", flush=True)
    subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(video_path),
            "-vf", f"fps=1/{interval:.4f},scale='min(1280,iw)':-2",
            "-frames:v", str(max_frames),
            "-q:v", "3", "-n", str(pattern),
        ],
        check=True,
    )
    raw_frames = sorted(output_dir.glob("raw_*.jpg"))
    if not raw_frames:
        raise RuntimeError("영상에서 프레임을 추출하지 못했습니다.")
    frames = []
    for index, raw_frame in enumerate(raw_frames):
        seconds = min(int((index + 0.5) * interval), max(0, int(duration)))
        target = output_dir / f"frame_{index + 1:03d}_t{seconds:05d}s.jpg"
        raw_frame.rename(target)
        frames.append(target)
    return frames


def main():
    parser = argparse.ArgumentParser(description="강의 영상에서 판서 프레임을 추출합니다.")
    parser.add_argument("video", help="처리할 로컬 영상 파일")
    parser.add_argument("--output-dir", required=True, help="프레임 저장 폴더")
    parser.add_argument("--max-frames", type=int, default=60, help="안전 상한")
    parser.add_argument("--interval-seconds", type=int, default=120)
    parser.add_argument("--mode", choices=["seek", "fps"], default="fps")
    args = parser.parse_args()
    frames = extract_board_frames(
        args.video, args.output_dir, args.max_frames, args.interval_seconds, mode=args.mode
    )
    print(f"프레임 {len(frames)}개 저장: {args.output_dir}")


if __name__ == "__main__":
    main()
