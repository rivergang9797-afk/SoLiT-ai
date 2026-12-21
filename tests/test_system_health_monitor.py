import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("system_health_monitor", Path(__file__).resolve().parents[1] / "scripts/system_health_monitor.py")
monitor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(monitor)


class HealthEvaluationTests(unittest.TestCase):
    def test_all_healthy(self):
        self.assertEqual(monitor.evaluate({"checks": [
            {"component": key, "status": "operational"} for key in monitor.EXPECTED
        ]}), [])

    def test_missing_and_unhealthy(self):
        rows = [{"component": key, "status": "offline" if key == "drive" else "operational"}
                for key in monitor.EXPECTED if key != "worker"]
        self.assertEqual(monitor.evaluate({"checks": rows}), ["drive: offline", "worker: missing"])

    def test_standby_offline(self):
        rows = [{"component": k, "status": "operational"} for k in monitor.EXPECTED]
        rows.append({"component": "vessl", "status": "offline"})
        self.assertEqual(monitor.evaluate({"checks": rows}), [])

    def test_untrusted_status_is_redacted(self):
        rows = [{"component": key, "status": "operational"} for key in monitor.EXPECTED]
        rows.append({"component": "worker", "status": "secret", "detail": "sensitive"})
        self.assertEqual(monitor.evaluate({"checks": rows}), ["worker: invalid"])

    def test_unknown_is_not_healthy(self):
        rows = [{"component": key, "status": "unknown" if key == "sheets" else "operational"}
                for key in monitor.EXPECTED]
        self.assertEqual(monitor.evaluate({"checks": rows}), ["sheets: unknown"])

    @patch.object(monitor, "notify")
    @patch.object(monitor, "prior_failed", return_value=True)
    @patch.object(monitor, "urlopen", side_effect=OSError("unreachable"))
    @patch.object(monitor, "request_json", side_effect=OSError("unreachable"))
    def test_no_repeat_alert(self, *_mocks):
        with patch.dict(monitor.os.environ, {"SOLIT_HEALTH_URL": "https://example.invalid", "SOLIT_HEALTH_TOKEN": "test"}):
            self.assertEqual(monitor.main(), 1)
        _mocks[-1].assert_not_called()


if __name__ == "__main__":
    unittest.main()
