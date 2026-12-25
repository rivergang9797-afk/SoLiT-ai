import unittest
from unittest.mock import Mock, patch

from scripts.setup_modal_secrets import build_secrets
try:
    import modal_worker as worker
except ModuleNotFoundError as exc:
    if exc.name != "modal":
        raise
    worker = None


class SecretTests(unittest.TestCase):
    def test_allowlist(self):
        config = dict.fromkeys(["SUPABASE_URL", "SOLIT_ANALYSIS_WORKER_TOKEN",
                                "GEMINI_API_KEY", "CLOUDFLARE_ACCOUNT_ID",
                                "CLOUDFLARE_API_TOKEN", "SUPABASE_SERVICE_ROLE_KEY"], "test")
        secrets = build_secrets(config, False)
        self.assertEqual(set(secrets["solit-dispatch"]), {"SUPABASE_URL","SOLIT_ANALYSIS_WORKER_TOKEN"})
        self.assertNotIn("SUPABASE_SERVICE_ROLE_KEY", secrets["solit-lecture"])


@unittest.skipUnless(worker, "install Modal SDK")
class ModalTest(unittest.TestCase):
    @patch.dict("os.environ", SUPABASE_URL="https://example.invalid", SOLIT_ANALYSIS_WORKER_TOKEN="test")
    def tick(self, slots, probes, backlog=0):
        with patch("httpx.post") as post, patch.object(worker, "analyze") as analyze, patch.object(worker, "probe") as probe:
            post.return_value.json.return_value = {"slots":slots,"probes":probes}
            analyze.get_current_stats.return_value.backlog = backlog
            probe.get_current_stats.return_value.backlog = 0
            worker.dispatch.local()
            return analyze.spawn.call_count, probe.spawn.call_count

    def test_idle(self):
        self.assertEqual(self.tick(0, []), (0,0))

    def test_limit(self):
        self.assertEqual(self.tick(4, ["worker_stt"]), (2,1))
        self.assertEqual(self.tick(1, [], 1), (0,0))

    def test_claim_and_renew(self):
        from src.lecture_worker import worker as local
        with patch.object(local.AnalysisBroker,"request") as request, patch.object(local,"run_analysis",return_value=({},{})):
            request.return_value = {"job":{"job_id":"test","title":"private"}}
            self.assertTrue(worker.analyze.local())
            actions = [call.args[0] for call in request.call_args_list]
            self.assertEqual(actions[0]["workerType"], "modal")
            self.assertEqual(actions[-1]["action"], "complete")
            self.assertEqual(actions[-1]["workerId"], actions[0]["workerId"])
