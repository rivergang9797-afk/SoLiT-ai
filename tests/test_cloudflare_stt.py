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
