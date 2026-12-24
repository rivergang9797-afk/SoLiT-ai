import json
import os
import unittest
from unittest.mock import patch

import httpx
from experiments.answer_review import worker


class Review(unittest.TestCase):
    draft = "### 조건\n원문\n\n### 계산\n2+2=5"

    def run_review(self, reply, follow=False, reason="STOP", image=True):
        calls = []
        def handle(req):
            if req.url.host == "storage.invalid":
                calls.append("image")
                return httpx.Response(200, content=b"image")
            body = json.loads(req.content)
            system = body["systemInstruction"]["parts"][0]["text"]
            calls.append(system)
            check = system == "review"
            if check:
                self.assertNotIn("PROFILE", str(body))
                parts = body["contents"][0]["parts"]
                context = json.loads(parts[0]["text"])
                self.assertEqual(context["question"], "original")
                self.assertEqual(context.get("followUp"), "help" if follow else None)
                self.assertEqual([s["step"] for s in context["steps"]], list(range(1, self.draft.count("###")+1)))
                self.assertEqual(len(parts), 2 if image else 1)
                self.assertIn("responseSchema", body["generationConfig"])
                self.assertIn("gemini-3.6-flash", req.url.path)
            return httpx.Response(200, json={"candidates": [{
                "finishReason": reason if check else "STOP",
                "content": {"parts": [{"text": reply if check else self.draft}]}}]})
        job = dict(model="test", system="generate", reviewSystem="review", questionText="original",
                   generationConfig={"maxOutputTokens": 32768}, parts=[{"text":"PROFILE"}])
        if follow:
            job.update(stepIndex=0)
            job["parts"].append({"text":"help"})
        if image:
            job.update(imageUrl="https://storage.invalid/input", mimeType="image/png")
        with patch.dict(os.environ, GEMINI_API_KEY="test"), httpx.Client(transport=httpx.MockTransport(handle)) as client:
            output = worker.generate(client, job)
        self.assertEqual(calls, (["image"] if image else []) + ["generate", "review"])
        return output

    def test_pass_exact(self):
        self.draft = "### 정상\n2+2=4"
        self.assertEqual(self.run_review('{"status":"PASS","reason":"","replacements":[]}', image=False), self.draft)

    def test_follow_repair(self):
        reply = json.dumps(dict(status="REPAIR", reason="계산", replacements=[dict(step=2, content="### 계산\n2+2=4")]))
        self.assertEqual(self.run_review(reply, follow=True), self.draft[:-1]+"4")

    def test_invalid(self):
        self.assertIsNone(self.run_review('{"status":"INVALID","reason":"오독","replacements":[]}'))

    def test_broken(self):
        with self.assertRaises(ValueError):
            self.run_review("bad JSON")
        with self.assertRaises(ValueError):
            self.run_review("{}", reason="MAX_TOKENS")
        for ids in ([], [1,1], [0], [3], [True]):
            with self.assertRaises(ValueError):
                self.run_review(json.dumps(dict(status="REPAIR", reason="error",
                    replacements=[dict(step=i, content="### changed") for i in ids])))
