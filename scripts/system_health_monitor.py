"""External monitor. No privileged Supabase key or customer credentials required."""
import json
import os
import sys
from urllib.request import Request, urlopen

EXPECTED = {"netlify", "database", "auth", "edge", "worker", "worker_stt", "queue", "drive", "drive_cleanup",
            "openai", "original_cleanup", "sheets", "drive_roundtrip", "worker_gemini"}


def request_json(url, method="GET", headers=None, data=None, timeout=90):
    body = json.dumps(data).encode() if data is not None else None
    req = Request(url, data=body, method=method,
                  headers={"Accept": "application/json", **(headers or {})})
    with urlopen(req, timeout=timeout) as response:
        return json.load(response)


def evaluate(payload):
    rows = {row["component"]: row for row in payload["checks"]}
    missing = EXPECTED - rows.keys()
    problems = []
    for key in sorted(EXPECTED & rows.keys()):
        status = rows[key].get("status")
        if status != "operational":
            if status not in ("offline", "degraded", "unknown"):
                status = "invalid"
            problems.append(f"{key}: {status}")
    return problems + [f"{key}: missing" for key in sorted(missing)]


def prior_failed():
    repo = os.getenv("GITHUB_REPOSITORY")
    token = os.getenv("GH_TOKEN")
    if not repo or not token:
        return None
    try:
        data = request_json(
            f"https://api.github.com/repos/{repo}/actions/workflows/system-health.yml/runs?status=completed&per_page=1",
            headers={"Authorization": f"Bearer {token}", "User-Agent": "SoLiT-health-monitor"},
            timeout=15)
        runs = data.get("workflow_runs", [])
        return runs[0]["conclusion"] == "failure" if runs else False
    except Exception:
        return None


def notify(message):
    token = os.getenv("TELEGRAM_BOT_TOKEN")
    chat = os.getenv("TELEGRAM_CHAT_ID")
    if not token or not chat:
        return
    try:
        request_json(
            f"https://api.telegram.org/bot{token}/sendMessage",
            method="POST", headers={"Content-Type": "application/json"},
            data={"chat_id": chat, "text": message}, timeout=15)
    except Exception:
        # Do not print exception URLs (Telegram URLs contain credentials).
        print("Health notification delivery failed.", file=sys.stderr)


def main():
    try:
        url = os.environ["SOLIT_HEALTH_URL"]
        token = os.environ["SOLIT_HEALTH_TOKEN"]
        if not url.startswith("https://") or not token:
            raise ValueError()
        payload = request_json(url, method="POST",
                               headers={"Content-Type": "application/json", "X-Health-Token": token},
                               data={}, timeout=100)
        problems = evaluate(payload)
    except Exception:
        problems = ["Supabase health endpoint: unreachable or unconfigured"]
    # Independently check the public page even when Supabase is down.
    try:
        with urlopen("https://solve-like-my-teacher.netlify.app/", timeout=15) as page:
            if page.status != 200 or b"SoLiT" not in page.read(256_000):
                raise ValueError()
    except Exception:
        if not any(p.startswith("netlify:") for p in problems):
            problems.append("netlify: external check failed")
    previous = prior_failed()
    if problems:
        if previous is not True:
            notify("SoLiT 장애 감지\n" + "\n".join(problems))
        # Only emit known component/status labels, never raw response data.
        for problem in problems:
            print(f"Health check failed · {problem}")
        return 1
    if previous is True:
        notify("SoLiT 장애 복구: 모든 Health Check 정상")
    print("All health checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
