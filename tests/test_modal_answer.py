import json
import os
import unittest
from unittest.mock import patch

import httpx
import modal_answer as worker


class Answers(unittest.TestCase):
    def simulate(self, reason="completed", duplicate=False, fail_save=False, mime="image/png", refusal=False):
        calls = []
        job = {"parts": [{"text": "question"}, {"text": "step"}],
               "imageUrl": "https://storage.invalid/input" if mime else None, "mimeType": mime,
               "system": "system", "model": "test", "generationConfig": {"maxOutputTokens": 32768}}

        def handle(req):
            if req.url.host == "storage.invalid":
                self.assertNotIn("x-answer-token", req.headers)
                self.assertNotIn("authorization", req.headers)
                return httpx.Response(200, content=b"image")
            body = json.loads(req.content)
            if req.url.host == "api.openai.com":
                calls.append("generate")
                self.assertEqual(req.url.path, "/v1/responses")
                self.assertEqual(body["model"], "gpt-6.2-sol")
                self.assertEqual(body["instructions"], job["system"])
                self.assertEqual(body["max_output_tokens"], 32768)
                self.assertEqual(body["reasoning"], {"effort":"medium"})
                self.assertFalse(body["store"])
                self.assertEqual(req.headers["authorization"], "Bearer test")
                self.assertNotIn("x-answer-token", req.headers)
                self.assertEqual(req.extensions["timeout"]["read"], 480)
                parts = body["input"][0]["content"]
                self.assertEqual([p["text"] for p in parts if p["type"]=="input_text"], ["question","step"])
                if mime:
                    pdf = mime=="application/pdf"
                    self.assertEqual(parts[1]["type"], "input_file" if pdf else "input_image")
                    self.assertEqual(parts[1]["file_data" if pdf else "image_url"], f"data:{mime};base64,aW1hZ2U=")
                else:
                    self.assertEqual(len(parts), 2)
                return httpx.Response(200, json={"status": reason, "output":[
                    {"type":"reasoning","text":"private"},
                    {"type":"message","content":[{"type":"refusal" if refusal else "output_text","text":"answer"}]}]})
            self.assertNotIn("authorization", req.headers)
            self.assertEqual(req.headers["x-answer-token"], "worker")
            self.assertNotIn("x-goog-api-key", req.headers)
            calls.append(body["action"])
            if body["action"] == "claim":
                return httpx.Response(200, json={"job": None if duplicate else job})
            self.assertEqual(body["answer"], "answer" if reason == "completed" and not refusal else None)
            if fail_save and calls.count("finish") == 1:
                return httpx.Response(503)
            return httpx.Response(200, json={"saved": True})

        with patch.dict(os.environ, SUPABASE_URL="https://db.invalid",
                        SOLIT_ANSWER_WORKER_TOKEN="worker", OPENAI_API_KEY="test"), \
                patch("modal_answer.time.sleep"), httpx.Client(transport=httpx.MockTransport(handle)) as client:
            worker.process(client, "test-job")
        return calls

    def test_save_retry_does_not_regenerate(self):
        self.assertEqual(self.simulate(fail_save=True), ["claim", "generate", "finish", "finish"])

    def test_duplicate(self):
        self.assertEqual(self.simulate(duplicate=True), ["claim"])

    def test_incomplete_not_published(self):
        for reason in ("incomplete", "failed"):
            self.assertEqual(self.simulate(reason), ["claim", "generate", "finish"])

    def test_attachments_and_text(self):
        for mime in (None, "image/jpeg", "image/webp", "application/pdf"):
            self.assertEqual(self.simulate(mime=mime), ["claim", "generate", "finish"])

    def test_refusal(self):
        self.assertEqual(self.simulate(refusal=True), ["claim", "generate", "finish"])

class HealthChecks(unittest.TestCase):
    @patch.dict(os.environ, {"OPENAI_API_KEY":"test"})
    def test_live_model_probe_without_customer_data(self):
        for code, text, status in [(200,"OK","operational"),(200,"bad","degraded"),
                                   (401,"secret","offline"),(429,"secret","degraded")]:
            def handle(req):
                self.assertEqual(req.url.host,"api.openai.com")
                data=json.loads(req.content)
                self.assertEqual(data["model"],"gpt-6.2-sol")
                self.assertFalse(data["store"])
                self.assertEqual(data["max_output_tokens"],256)
                self.assertEqual(data["input"][0]["content"],[{"type":"input_text","text":"Reply only with OK."}])
                return httpx.Response(code,json={"status":"completed","output":[{"type":"message",
                    "content":[{"type":"output_text","text":text}]}]})
            with httpx.Client(transport=httpx.MockTransport(handle)) as client:
                result=worker.check_openai(client)
                self.assertEqual(result["status"],status)
                self.assertNotIn("secret",str(result))
                if code>=400:self.assertEqual(result["http"],code)
