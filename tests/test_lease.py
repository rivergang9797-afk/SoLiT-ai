import unittest
from unittest.mock import Mock, patch

from src.lecture_worker.health import keep_lease


class LeaseTests(unittest.TestCase):
    @patch("builtins.print")
    def test_only_confirmed_renewals_count(self, log):
        for job in ("first", "second"):
            stop, broker = Mock(), Mock()
            stop.wait.side_effect = [False] * 5 + [True]
            broker.heartbeat.side_effect = [{"ok": True}, TimeoutError(), None, {"ok": False}, {"ok": True}]
            keep_lease(stop, broker, job, "worker")
            self.assertEqual(broker.heartbeat.call_count, 5)
            stop.wait.assert_called_with(60)
            broker.heartbeat.assert_called_with(job, "worker")
            successes = [c.args[0] for c in log.call_args_list if c.args[0].startswith("[Heartbeat]")]
            self.assertEqual(successes, [f"[Heartbeat] 임대 갱신 성공 · {n}회 · 작업 {job}" for n in (1, 2)])
            log.reset_mock()
