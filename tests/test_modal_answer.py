import json
import os
import unittest
from unittest.mock import patch

import httpx
import modal_answer as worker


class Answers(unittest.TestCase):
    def simulate(self, reason="STOP", duplicate=False, fail_save=False):
        calls = []
        job = {"parts": [{"text": "question"}, {"text": "step"}],
               "imageUrl": "https://storage.invalid/input", "mimeType": "image/png",
               "system": "system", "model": "test", "generationConfig": {"maxOutputTokens": 32768}}

        def handle(req):
            if req.url.host == "storage.invalid":
                self.assertNotIn("x-answer-token", req.headers)
                return httpx.Response(200, content=b"image")
            body = json.loads(req.content)
            if req.url.host == "generativelanguage.googleapis.com":
                calls.append("generate")
                self.assertEqual(body["generationConfig"]["maxOutputTokens"], 32768)
                self.assertEqual(req.headers["x-goog-api-key"], "test")
                self.assertNotIn("x-answer-token", req.headers)
                self.assertEqual(req.extensions["timeout"]["read"], 480)
                self.assertEqual(body["contents"][0]["parts"][1]["inline_data"]["mime_type"], "image/png")
                return httpx.Response(200, json={"candidates": [{"finishReason": reason, "content": {
                    "parts": [{"thought": True, "text": "private"}, {"text": "answer"}]}}]})
            self.assertEqual(req.headers["x-answer-token"], "worker")
            self.assertNotIn("x-goog-api-key", req.headers)
            calls.append(body["action"])
            if body["action"] == "claim":
                return httpx.Response(200, json={"job": None if duplicate else job})
            self.assertEqual(body["answer"], "answer" if reason == "STOP" else None)
            if fail_save and calls.count("finish") == 1:
                return httpx.Response(503)
            return httpx.Response(200, json={"saved": True})

        with patch.dict(os.environ, SUPABASE_URL="https://db.invalid",
                        SOLIT_ANSWER_WORKER_TOKEN="worker", GEMINI_API_KEY="test"), \
                patch("modal_answer.time.sleep"), httpx.Client(transport=httpx.MockTransport(handle)) as client:
            worker.process(client, "test-job")
        return calls

    def test_save_retry_does_not_regenerate(self):
        self.assertEqual(self.simulate(fail_save=True), ["claim", "generate", "finish", "finish"])

    def test_duplicate(self):
        self.assertEqual(self.simulate(duplicate=True), ["claim"])

    def test_incomplete_not_published(self):
        for reason in ("MAX_TOKENS", "SAFETY"):
            self.assertEqual(self.simulate(reason), ["claim", "generate", "finish"])
