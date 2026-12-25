"""Deploy with .venv/bin/modal deploy modal_worker.py. No public endpoint."""
import os
from pathlib import Path
import uuid

import modal

app = modal.App("solit-lecture")
root = Path(__file__).resolve().parent
scheduler_id = str(uuid.uuid5(uuid.NAMESPACE_URL, "solit:modal:lecture:v1"))
secret = modal.Secret.from_name("solit-lecture")
base = modal.Image.debian_slim(python_version="3.12").pip_install("httpx==0.28.1")
# Explicit file list: never mount the repository, .env, credentials or recordings.
sources = [
    "__init__", "common/__init__", "common/llm", "common/media", "common/stt",
    "common/segmented_stt", "common/cloudflare_stt", "lecture_profile/__init__",
    "lecture_profile/schemas", "lecture_tutor/__init__", "lecture_tutor/schemas",
    "lecture_tutor/analyze_lecture", "lecture_tutor/validate_lecture", "lecture_tutor/source_parts",
    "lecture_worker/__init__", "lecture_worker/worker", "lecture_worker/download",
    "lecture_worker/lecture_source", "lecture_worker/profile_analysis", "lecture_worker/health",
]
image = (base.apt_install("ffmpeg").pip_install(
    "google-genai==2.19.0", "google-auth[requests]>=2.29,<3", "pypdf>=5,<7", "python-dotenv>=1,<2"
).env({"STT_PROVIDER":"cloudflare", "ANALYSIS_TMP_DIR":"/tmp/solit"}))
for name in sources:
    image = image.add_local_file(root / f"src/{name}.py", f"/root/src/{name}.py")
light = base


@app.function(image=image, secrets=[secret], cpu=1, memory=4096, timeout=3600,
              max_containers=2, scaledown_window=5)
def analyze():
    from src.lecture_worker.worker import AnalysisBroker, process_one

    class ModalBroker(AnalysisBroker):
        def claim(self, worker_id):
            job = self.request({"action":"claim", "workerType":"modal", "workerId":worker_id}).get("job")
            if job:
                job["title"] = "Modal"
            return job

        def heartbeat(self, job_id, worker_id):
            return self.request({"action":"heartbeat", "jobId":job_id, "workerId":worker_id})

    broker = ModalBroker()
    try:
        return process_one(broker, str(uuid.uuid4()))
    finally:
        broker.client.close()


@app.function(image=image, secrets=[secret], timeout=720, max_containers=1,
              scaledown_window=5)
def probe(components):
    import threading
    from src.lecture_worker.health import run_health_checks
    from src.lecture_worker.worker import AnalysisBroker, transcribe_lecture_media
    run_health_checks(threading.Event(), AnalysisBroker, scheduler_id, "modal",
                      transcribe_lecture_media, once=components)


@app.function(image=light, secrets=[modal.Secret.from_name("solit-dispatch")],
              schedule=modal.Period(minutes=1), timeout=55, max_containers=1, scaledown_window=5)
def dispatch():
    import httpx
    response = httpx.post(
        os.environ["SUPABASE_URL"].rstrip("/") + "/functions/v1/lecture-analysis-worker",
        headers={"X-Analysis-Worker-Token":os.environ["SOLIT_ANALYSIS_WORKER_TOKEN"]},
        json={"action":"modal_tick", "workerId":scheduler_id}, timeout=25,
    )
    response.raise_for_status()
    tick = response.json()
    slots = min(2, tick["slots"])
    if slots:
        slots -= analyze.get_current_stats().backlog
    for _ in range(slots):
        analyze.spawn()
    if tick["probes"] and not probe.get_current_stats().backlog:
        probe.spawn(tick["probes"])
    return tick
