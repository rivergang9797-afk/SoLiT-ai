import threading
import unittest
from unittest.mock import Mock, patch

from src.lecture_worker.health import run_health_checks


class ProbeTests(unittest.TestCase):
    @patch.dict("os.environ", {"STT_PROVIDER":"cloudflare", "GEMINI_API_KEY":"test"})
    def run_once(self, active):
        stop = threading.Event()
        stop.wait = lambda seconds: stop.set()
        broker = Mock()
        broker.request.side_effect = lambda body, **kw: dict(body, active=active)
        broker.client.post.return_value.json.return_value = {
            "candidates":[{"content":{"parts":[{"text":"OK"}]}}]}
        transcribe = Mock(side_effect=RuntimeError("unreachable"))
        run_health_checks(stop, lambda: broker, "id", "local", transcribe)
        return [c.args[0] for c in broker.request.call_args_list], transcribe

    def test_standby_skips_probes(self):
        calls, transcribe = self.run_once(False)
        self.assertEqual(len(calls), 1)
        transcribe.assert_not_called()

    def test_stt_failure_does_not_skip_other_probes(self):
        calls, transcribe = self.run_once(True)
        reports = {c["component"]:c for c in calls if c["action"] == "health_report"}
        self.assertFalse(reports["worker_stt"]["ok"])
        self.assertEqual(reports["worker_stt"]["provider"], "cloudflare")
        self.assertTrue(reports["worker_gemini"]["ok"])
        self.assertTrue(reports["drive_roundtrip"]["ok"])
        self.assertFalse(transcribe.call_args.args[0].exists())
