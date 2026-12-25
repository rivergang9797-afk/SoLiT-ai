"""Immediate question dispatch. Deployment and recovery: supabase/functions/answer-worker/README.md."""
import base64
import os
import time
import uuid

import modal

app = modal.App("solit-answers")
image = modal.Image.debian_slim(python_version="3.12").pip_install("httpx==0.28.1", "fastapi[standard]")
broker_secret = modal.Secret.from_name("solit-answer-broker")
model_secret = modal.Secret.from_name("solit-answer-gpt")
MAX_BYTES = 10 * 1024 * 1024


def broker(client, action, **fields):
    response = client.post(
        os.environ["SUPABASE_URL"].rstrip("/") + "/functions/v1/answer-worker",
        headers={"X-Answer-Token": os.environ["SOLIT_ANSWER_WORKER_TOKEN"]},
        json={"action": action, **fields}, timeout=15,
    )
    response.raise_for_status()
    return response.json()


def generate(client, job, *, health=False):
    """One Responses request for both initial answers and step explanations."""
    content = [{"type": "input_text", "text": part["text"]} for part in job["parts"]]
    if job.get("imageUrl"):
        mime = job["mimeType"]
        if mime not in {"image/jpeg", "image/png", "image/webp", "application/pdf"}:
            raise ValueError("unsupported attachment")
        raw = bytearray()
        with client.stream("GET", job["imageUrl"], timeout=25) as r:
            r.raise_for_status()
            for chunk in r.iter_bytes():
                if len(raw) + len(chunk) > MAX_BYTES:
                    raise ValueError("attachment too large")
                raw.extend(chunk)
        if not raw:
            raise ValueError("empty attachment")
        url = f"data:{mime};base64," + base64.b64encode(raw).decode("ascii")
        if mime == "application/pdf":
            content.insert(1, {"type": "input_file", "filename": "question.pdf", "file_data": url})
        else:
            content.insert(1, {"type": "input_image", "image_url": url})

    # Old queued jobs can still contain Gemini settings during rollout.
    model = "gpt-6.2-sol"
    start = time.monotonic()
    response = client.post(
        "https://api.openai.com/v1/responses",
        headers={"Authorization": "Bearer " + os.environ["OPENAI_API_KEY"]},
        json={"model": model, "store": False, "instructions": job["system"],
              "reasoning": {"effort": "medium"}, "max_output_tokens": 256 if health else 32768,
              "input": [{"role": "user", "content": content}]},
        timeout=18 if health else 480,
    )
    response.raise_for_status()
    data = response.json()
    usage = data.get("usage") or {}
    print("OpenAI", model, data.get("status"), round(time.monotonic() - start, 2),
          {key: usage.get(key) for key in ("input_tokens", "output_tokens", "total_tokens")},
          "reasoning", (usage.get("output_tokens_details") or {}).get("reasoning_tokens"),
          "cached", (usage.get("input_tokens_details") or {}).get("cached_tokens"), flush=True)
    if data.get("status") != "completed":
        raise ValueError("incomplete answer")
    chunks = []
    for item in data["output"]:
        if item["type"] != "message":
            continue
        if item.get("status", "completed") != "completed":
            raise ValueError("incomplete message")
        for part in item["content"]:
            if part["type"] != "output_text":
                raise ValueError("unexpected answer or refusal")
            chunks.append(part["text"])
    answer = "".join(chunks).strip()
    if not answer or len(answer.encode("utf-16-le")) > 400000:
        raise ValueError("empty or oversized answer")
    return answer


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


def check_openai(client):
    import httpx
    try:
        reply = generate(client, {"parts": [{"text": "Reply only with OK."}],
                                  "system": "Health check."}, health=True)
        return {"status": "operational" if reply.strip() == "OK" else "degraded"}
    except httpx.HTTPStatusError as exc:
        code = exc.response.status_code
        return {"status": "offline" if code in (401, 403, 404) else "degraded", "http": code}
    except Exception:
        return {"status": "degraded"}


@app.function(image=image, secrets=[broker_secret, model_secret], cpu=0.25, memory=512,
              max_containers=10, timeout=600, retries=0)
def answer(job_id: str | None):
    import httpx
    with httpx.Client() as client:
        if job_id is None:
            return check_openai(client)
        process(client, job_id)


@app.function(image=image, timeout=30)
@modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
def dispatch(payload: dict):
    if payload == {"action": "health"}:
        return answer.remote(None)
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
