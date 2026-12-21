import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

import httpx

from src.lecture_worker.download import download_lecture


class DownloadTests(unittest.TestCase):
    def run_download(self, reply, configured=True):
        calls = []
        def handler(request):
            calls.append(request.method)
            if request.method == "GET":
                self.assertEqual(request.url.host, "www.googleapis.com")
                self.assertEqual(request.headers["Authorization"], "Bearer reader-token")
                self.assertNotIn("X-Analysis-Worker-Token", request.headers)
                return reply
            self.assertEqual(request.url.host, "broker.test")
            self.assertNotIn("Authorization", request.headers)
            return httpx.Response(206, content=b"via")

        broker = Mock(endpoint="https://broker.test", token="broker-token")
        broker.request.return_value = {"direct": True, "fileId": "file"}
        with TemporaryDirectory() as folder, httpx.Client(transport=httpx.MockTransport(handler)) as client:
            broker.client = client
            dest = Path(folder) / "lecture"
            with patch.dict(os.environ, SOLIT_DRIVE_READER_KEY_FILE="key" if configured else ""), \
                    patch("src.lecture_worker.download._credentials",
                          return_value=Mock(token="reader-token", service_account_email="reader")):
                download_lecture(broker, {"size_bytes":3, "job_id":"job"}, "worker", dest)
            actions = [call.args[0]["action"] for call in broker.request.call_args_list]
            self.assertEqual(actions, ["drive_access", "drive_release"] if configured else [])
            return calls, dest.read_bytes()

    def test_direct(self):
        self.assertEqual(self.run_download(httpx.Response(200, content=b"raw")), (["GET"], b"raw"))

    def test_missing_key(self):
        self.assertEqual(self.run_download(None, False), (["POST"], b"via"))

    def test_redirect_and_partial_files(self):
        for r in [httpx.Response(302, headers={"Location":"https://example.org"}),
                  httpx.Response(200, content=b"x"), httpx.Response(200, content=b"too large")]:
            self.assertEqual(self.run_download(r), (["GET","POST"], b"via"))
