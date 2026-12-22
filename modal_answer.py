"""Immediate question dispatch. Deployment and recovery: supabase/functions/answer-worker/README.md."""
import base64
import os
import time
import uuid

import modal

app = modal.App("solit-answers")
image = modal.Image.debian_slim(python_version="3.12").pip_install("httpx==0.28.1", "fastapi[standard]")
broker_secret = modal.Secret.from_name("solit-answer-broker")
model_secret = modal.Secret.from_name("solit-answer-gemini")
MAX_BYTES = 10 * 1024 * 1024


def broker(client, action, **fields):
    response = client.post(
        os.environ["SUPABASE_URL"].rstrip("/") + "/functions/v1/answer-worker",
        headers={"X-Answer-Token": os.environ["SOLIT_ANSWER_WORKER_TOKEN"]},
        json={"action": action, **fields}, timeout=15,
    )
    response.raise_for_status()
    return response.json()


def generate(client, job):
    parts = list(job["parts"])
    if job.get("imageUrl"):
        raw = bytearray()
        with client.stream("GET", job["imageUrl"], timeout=25) as r:
            r.raise_for_status()
            for chunk in r.iter_bytes():
                if len(raw) + len(chunk) > MAX_BYTES:
                    raise ValueError("image too large")
                raw.extend(chunk)
        if not raw:
            raise ValueError("empty image")
        parts.insert(1, {"inline_data": {"mime_type": job["mimeType"],
                                         "data": base64.b64encode(raw).decode("ascii")}})
    result = client.post(
        f"https://generativelanguage.googleapis.com/v1beta/models/{job['model']}:generateContent",
        headers={"x-goog-api-key": os.environ["GEMINI_API_KEY"]},
        json={"systemInstruction": {"parts": [{"text": job["system"]}]},
              "contents": [{"role": "user", "parts": parts}],
              "generationConfig": job["generationConfig"]}, timeout=480,
    )
    result.raise_for_status()
    data = result.json()
    candidate = data["candidates"][0]
    print("Gemini", job["model"], candidate.get("finishReason"),
          data.get("usageMetadata", {}).get("totalTokenCount"), flush=True)
    if candidate.get("finishReason") != "STOP":
        raise ValueError("incomplete answer")
    text = "\n".join(p["text"] for p in candidate["content"]["parts"]
                     if p.get("text") and not p.get("thought")).strip()
    if not text:
        raise ValueError("empty answer")
    return text


def process(client, job_id):
    job = broker(client, "claim", job_id=job_id)["job"]
    if not job:
        return
    try:
        answer = generate(client, job)
    except Exception as exc:
        # Provider errors may contain signed file URLs. Log only the type/status.
        print("Answer failed", job_id, type(exc).__name__, getattr(getattr(exc, "response", None), "status_code", None))
        answer = None
    for delay in (0, 1, 3):
        time.sleep(delay)
        try:
            broker(client, "finish", job_id=job_id, answer=answer)
            return
        except Exception:
            print("Answer save failed", job_id, flush=True)
    raise RuntimeError("Could not persist answer")


@app.function(image=image, secrets=[broker_secret, model_secret], cpu=0.25, memory=512,
              max_containers=10, timeout=600, retries=0)
def answer(job_id: str):
    import httpx
    with httpx.Client() as client:
        process(client, job_id)


@app.function(image=image, timeout=30)
@modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
def dispatch(payload: dict):
    job_id = str(uuid.UUID(payload["job_id"]))
    answer.spawn(job_id)
    return {"accepted": True}


@app.function(image=image, secrets=[broker_secret], schedule=modal.Period(minutes=1),
              timeout=55, max_containers=1, scaledown_window=5)
def recover():
    import httpx
    with httpx.Client() as client:
        for job_id in broker(client, "recover")["ids"]:
            answer.spawn(job_id)
