import io
import shutil
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import patch

from src.common.llm import generate_json
from src.common.media import extract_board_frames
from src.lecture_worker import lecture_source as source


class PipelineTest(unittest.TestCase):
    @patch.object(source, "video_duration_seconds", return_value=600)
    @patch.object(source, "extract_board_frames")
    def test_parallel(self, frames, duration):
        barrier = Barrier(2, timeout=3)

        def extract(*args, **kwargs):
            barrier.wait()
            return []

        def transcribe(path):
            barrier.wait()
            return "전사"

        frames.side_effect = extract
        with tempfile.TemporaryDirectory() as folder:
            transcript, _ = source.prepare_lecture_source(
                Path(folder), {"title":"test"}, Path.touch, transcribe)
            self.assertEqual(transcript.read_text(), "전사")

    @patch.object(source, "video_duration_seconds", return_value=5)
    @patch.object(source, "extract_board_frames", side_effect=RuntimeError("판서 실패"))
    def test_frame_error(self, frames, duration):
        with tempfile.TemporaryDirectory() as folder, self.assertRaisesRegex(RuntimeError, "판서 실패"):
            source.prepare_lecture_source(Path(folder), {"title":"test"}, Path.touch, lambda p: "전사")

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires FFmpeg")
    def test_seek_and_fallback(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            video = root / "test.mp4"
            subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","testsrc2=size=160x90:rate=25",
                            "-t","6","-c:v","mpeg4",str(video)], check=True)
            a = extract_board_frames(video, root/"seek", interval_seconds=2, mode="seek")
            with patch("src.common.media._seek_frames", side_effect=RuntimeError()):
                b = extract_board_frames(video, root/"fallback", interval_seconds=2, mode="seek")
            self.assertEqual(len(a), 3)
            self.assertEqual([f.read_bytes() for f in a], [f.read_bytes() for f in b])
            self.assertEqual(a[0].name, "frame_001_t00001s.jpg")
            self.assertEqual(len(extract_board_frames(video, root/"short", mode="seek")), 1)

    @patch("src.common.llm.get_client")
    def test_usage(self, client):
        client.return_value.models.generate_content.return_value = SimpleNamespace(
            text="{}", usage_metadata=SimpleNamespace(prompt_token_count=15, thoughts_token_count=0))
        with redirect_stdout(io.StringIO()) as output:
            self.assertEqual(generate_json(["secret"], {"type":"OBJECT"}, stage="수학 검증"), "{}")
        self.assertIn("입력=15 캐시=미제공 출력=미제공 사고=0", output.getvalue())
        self.assertNotIn("secret", output.getvalue())
