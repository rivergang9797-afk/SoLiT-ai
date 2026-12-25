"""Probe the preferred worker using synthetic data only."""
import os
from pathlib import Path
import tempfile
import time
import uuid
import wave


def probe_stt(transcribe):
    # Empty transcripts are expected. The provider must return a valid response.
    with tempfile.TemporaryDirectory() as folder:
        source = Path(folder) / "silence.wav"
        with wave.open(str(source), "wb") as audio:
            audio.setparams((1, 2, 16000, 0, "NONE", "NONE"))
            audio.writeframes(bytes(2 * 16000 * 2))
        if not isinstance(transcribe(source), str):
            raise ValueError("Invalid STT response")


def run_health_checks(stopping, broker_factory, worker_id, worker_type, transcribe, *, once=None):
    """Independent probe loop; never block the lecture queue or consume a user slot."""
    due = {}
    identity = {"workerId": worker_id, "workerType": worker_type}
    while not stopping.is_set():
        broker = None
        try:
            broker = broker_factory()
            active = broker.request({"action": "health_target", **identity}).get("active")
            if not active:
                due.clear()
            for component in ("worker_stt", "worker_gemini", "drive_roundtrip"):
                if once is not None and component not in once:
                    continue
                if not active or stopping.is_set() or time.monotonic() < due.get(component, 0):
                    continue
                ok = False
                try:
                    if component == "worker_stt":
                        probe_stt(transcribe)
                        ok = True
                    elif component == "drive_roundtrip":
                        payload = "solit-health-" + str(uuid.uuid4())
                        result = broker.request({"action": "health_drive_probe", "payload": payload}, timeout=115)
                        ok = result.get("payload") == payload
                    else:
                        from urllib.parse import quote
                        model = quote(os.getenv("GEMINI_MODEL", "gemini-3.6-flash"), safe="")
                        response = broker.client.post(
                            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                            headers={"x-goog-api-key": os.environ["GEMINI_API_KEY"]},
                            json={"contents": [{"parts": [{"text": "Reply only with OK."}]}],
                                  "generationConfig": {"maxOutputTokens": 256, "temperature": 0}},
                            timeout=20,
                        )
                        response.raise_for_status()
                        parts = response.json()["candidates"][0]["content"]["parts"]
                        ok = any(p.get("text", "").strip() and not p.get("thought") for p in parts)
                except Exception:
                    print(f"Health check failed: {component}", flush=True)
                due[component] = time.monotonic() + (3600 if component == "drive_roundtrip" else 1800)
                # Do not repeat an expensive probe every minute if only reporting fails.
                try:
                    broker.request({"action": "health_report", **identity, "component": component,
                                    "provider": os.getenv("STT_PROVIDER", "local"), "ok": ok})
                except Exception:
                    print(f"Health check reporting failed: {component}", flush=True)
        except Exception:
            print("Health check reporting failed", flush=True)
        finally:
            if broker is not None:
                broker.client.close()
        if once is not None:
            return
        stopping.wait(30)


def keep_lease(stop, broker, job_id, worker_id):
    """Count only renewals acknowledged by the broker, independently per job."""
    confirmed = 0
    while not stop.wait(60):
        try:
            reply = broker.heartbeat(job_id, worker_id)
            if not isinstance(reply, dict) or reply.get("ok") is not True:
                raise RuntimeError("임대 갱신 성공 응답 없음")
        except Exception as error:
            print(f"Heartbeat failed for {job_id}: {error}", flush=True)
            continue
        confirmed += 1
        print(f"[Heartbeat] 임대 갱신 성공 · {confirmed}회 · 작업 {job_id}", flush=True)
