import unittest
from unittest.mock import patch

from src.common.cloudflare_stt import format_result
from src.common.stt import create_stt


class CloudflareTest(unittest.TestCase):
    def test_offset(self):
        result = {"segments": [{"text": " 변곡점 ", "start": 3.25}]}
        self.assertEqual(format_result(result, 3960, True), ["[01:06:03] 변곡점"])

    def test_missing_segments(self):
        with self.assertRaises(RuntimeError):
            format_result({"text": "접선"}, 0, True)

    @patch.dict("os.environ", {"CLOUDFLARE_API_TOKEN": ""})
    def test_missing_credentials(self):
        with self.assertRaises(ValueError):
            create_stt(provider="cloudflare")

    @patch.dict("os.environ", {"CLOUDFLARE_ACCOUNT_ID":"test","CLOUDFLARE_API_TOKEN":"mock"})
    def test_limit_fallback(self):
        import httpx
        import subprocess
        import tempfile
        from pathlib import Path
        stt = create_stt(provider="cloudflare")
        with tempfile.TemporaryDirectory() as folder:
            audio = Path(folder) / "test.mp3"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                            "anullsrc=r=16000:cl=mono", "-t", "2400", "-b:a", "64k", str(audio)],
                           check=True)
            ok = httpx.Response(200, json={"success": True, "result": {
                "segments":[{"start":1,"text":"테스트"}]}})
            with patch("httpx.Client.post", return_value=ok) as post:
                self.assertEqual(stt.transcribe_file(audio, True), "[00:00:01] 테스트")
                self.assertEqual(post.call_count, 1)
            with patch("httpx.Client.post", side_effect=[httpx.Response(413),ok,ok,ok,ok]):
                lines = stt.transcribe_file(audio, True).splitlines()
                self.assertEqual(len(lines),4)
                self.assertEqual(lines[-1],"[00:33:01] 테스트")
            with patch("httpx.Client.post", return_value=httpx.Response(429)) as post:
                with self.assertRaisesRegex(RuntimeError, "429"):
                    stt.transcribe_part(httpx.Client(),audio,1,0,True)
                self.assertEqual(post.call_count,1)
