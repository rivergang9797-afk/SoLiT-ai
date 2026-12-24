"""Experimental replay only. No production dispatch."""
import base64
import json
import os
import re
import time

MAX_BYTES = 10 * 1024 * 1024

STEP = re.compile(r"\n(?=#{2,4}\s)")
REVIEW_SCHEMA = {
    "type": "OBJECT", "required": ["status", "reason", "replacements"],
    "properties": {
        "status": {"type": "STRING", "enum": ["PASS", "REPAIR", "INVALID"]},
        "reason": {"type": "STRING"},
        "replacements": {"type": "ARRAY", "items": {
            "type": "OBJECT", "required": ["step", "content"],
            "properties": {"step": {"type": "INTEGER"}, "content": {"type": "STRING"}},
        }},
    },
}


def apply_review(answer, steps, review):
    status = review["status"]
    changes = review["replacements"]
    reason = review["reason"]
    if not isinstance(changes, list) or not isinstance(reason, str):
        raise ValueError("invalid review")
    if status == "PASS" and not changes and not reason.strip():
        return answer
    if status == "INVALID":
        return None
    if status != "REPAIR" or not changes or not reason.strip():
        raise ValueError("missing repair")
    result = steps.copy()
    seen = set()
    for change in changes:
        i = change["step"]
        if type(i) is not int or not 1 <= i <= len(steps) or i in seen:
            raise ValueError("bad step")
        seen.add(i)
        content = change["content"].replace("\r\n", "\n").strip()
        if STEP.search(content) or (content and steps[i-1].startswith("##") and
                                    not re.match(r"#{2,4}\s", content)):
            raise ValueError("bad step boundary")
        result[i-1] = content
    fixed = "\n\n".join(s for s in result if s)
    if (not fixed or result == steps or len(fixed.encode("utf-16-le")) > 400000 or
            fixed.startswith("[문제 판독 불가]") != answer.startswith("[문제 판독 불가]")):
        raise ValueError("invalid repair")
    return fixed


def generate(client, job):
    deadline = time.monotonic() + 530
    parts = list(job["parts"])
    media = []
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
        media = [{"inline_data": {"mime_type": job["mimeType"],
                                  "data": base64.b64encode(raw).decode("ascii")}}]
        parts[1:1] = media
    answer = complete(client, job["model"], job["system"], parts, job["generationConfig"], 480, "generate")
    # Old queued jobs during the rollout retain their original contract.
    if "reviewSystem" not in job:
        return answer
    steps = [s.strip() for s in STEP.split(answer.replace("\r\n", "\n")) if s.strip()]
    context = {"question": job["questionText"], "steps": [
        {"step": i, "content": s} for i, s in enumerate(steps, 1)]}
    if job.get("stepIndex") is not None:
        context["followUp"] = job["parts"][-1]["text"]
    inputs = [{"text": json.dumps(context, ensure_ascii=False)}, *media]
    config = {**job["generationConfig"], "temperature": 0,
              "responseMimeType": "application/json", "responseSchema": REVIEW_SCHEMA}
    remaining = min(480, deadline - time.monotonic())
    if remaining <= 0:
        raise TimeoutError("review deadline")
    review = json.loads(complete(client, "gemini-3.6-flash", job["reviewSystem"],
                                 inputs, config, remaining, "review"))
    fixed = apply_review(answer, steps, review)
    print("Review", review["status"], "steps changed", len(review["replacements"]), flush=True)
    return fixed


def complete(client, model, system, parts, config, timeout, phase):
    start = time.monotonic()
    result = client.post(
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
        headers={"x-goog-api-key": os.environ["GEMINI_API_KEY"]},
        json={"systemInstruction": {"parts": [{"text": system}]},
              "contents": [{"role": "user", "parts": parts}],
              "generationConfig": config}, timeout=timeout,
    )
    result.raise_for_status()
    data = result.json()
    candidate = data["candidates"][0]
    usage = data.get("usageMetadata", {})
    print("Gemini", phase, model, candidate.get("finishReason"), round(time.monotonic()-start, 2),
          {key: usage.get(key) for key in ("promptTokenCount", "candidatesTokenCount",
                                           "thoughtsTokenCount", "totalTokenCount")}, flush=True)
    if candidate.get("finishReason") != "STOP":
        raise ValueError("incomplete answer")
    text = "\n".join(p["text"] for p in candidate["content"]["parts"]
                     if p.get("text") and not p.get("thought")).strip()
    if not text:
        raise ValueError("empty answer")
    return text
