"""Loopback-only inference for the frozen SafeCircle staging MiniLM head."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import hmac
import json
import os
import re
import sys
from threading import Lock

PILOT = Path(os.environ["SAFECIRCLE_STAGING_PILOT"])
sys.path.insert(0, str(PILOT))
from pilot_encoder import Encoder, F, LABELS, digest, normalize, torch
from train_context import load_head

SECRET = os.environ["NLP_SECRET"]
REVISION = os.environ["NLP_STAGING_HEAD_SHA256"]
PORT = 8126
MODEL = "minilm-context-v2"
if not re.fullmatch(r"[a-f0-9]{64}", SECRET) or not re.fullmatch(r"[a-f0-9]{64}", REVISION):
    raise SystemExit("Set the staging inference key and head revision.")

checkpoint = PILOT / "minilm-context-head.json"
if digest(checkpoint) != REVISION:
    raise SystemExit("The staging head checksum does not match its deployment revision.")
encoder = Encoder("minilm")
head = load_head(checkpoint, encoder)
weight = torch.tensor(head["weight"])
bias = torch.tensor(head["bias"])
center = torch.tensor(head["center"])
lock = Lock()


class InferenceHandler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(3)

    def log_message(self, *_):
        pass

    def send_json(self, status, content):
        encoded = json.dumps(content, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        try:
            self.wfile.write(encoded)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def authenticated(self):
        supplied = self.headers.get("x-nlp-secret", "")
        return hmac.compare_digest(supplied.encode("utf-8"), SECRET.encode("ascii"))

    def do_GET(self):
        if not self.authenticated():
            return self.send_json(401, {"error": "Unauthorized"})
        if self.path != "/health":
            return self.send_json(404, {"error": "Not found"})
        self.send_json(200, {"status": "ready", "model": MODEL, "model_revision": REVISION})

    def do_POST(self):
        if not self.authenticated():
            return self.send_json(401, {"error": "Unauthorized"})
        if self.path != "/classify":
            return self.send_json(404, {"error": "Not found"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 16000:
                raise ValueError("Invalid body length")
            payload = json.loads(self.rfile.read(size))
            text = payload["text"]
            if not isinstance(text, str) or not 0 < len(text.strip()) <= 2000:
                raise ValueError("Invalid text")
        except (ValueError, KeyError, TypeError, TimeoutError):
            return self.send_json(400, {"error": "Invalid transcript"})

        with lock:
            embedding, _ = encoder.features([text])
            probabilities = F.linear(normalize(embedding, center), weight, bias).softmax(1)[0]
        severity = LABELS[int(probabilities.argmax())]
        score = sum(value * index / 3 for index, value in enumerate(probabilities.tolist()))
        self.send_json(200, {
            "model": MODEL, "model_revision": REVISION,
            "severity": severity, "severity_score": min(1.0, max(0.0, score)),
        })


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", PORT), InferenceHandler) as server:
        print("Staging MiniLM is ready on loopback.", flush=True)
        server.serve_forever()

