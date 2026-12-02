const assert = require("node:assert/strict");
const { test } = require("node:test");
const { classifyTranscript } = require("../services/nlp-client");

test("Render NLP calls use only an approved, authenticated HTTPS endpoint", async (t) => {
  const settings = ["RENDER", "SAFECIRCLE_STAGING", "NLP_ENABLED", "NLP_SERVICE_URL", "NLP_ALLOWED_HOST", "NLP_SECRET"];
  const original = Object.fromEntries(settings.map((key) => [key, process.env[key]]));
  const originalFetch = global.fetch;
  t.after(() => {
    for (const key of settings) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
    global.fetch = originalFetch;
  });

  for (const key of settings) delete process.env[key];
  process.env.RENDER = "true";
  process.env.NLP_SECRET = "a".repeat(64);
  process.env.NLP_ALLOWED_HOST = "ml.example.test";
  const prediction = { emotion: "fear", intensity: 0.8, severity_score: 0.8, severity: "critical" };
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push([url, options]);
    return new Response(JSON.stringify(prediction), { status: 200 });
  };

  for (const endpoint of [undefined, "http://ml.example.test/classify", "https://other.example.test/classify",
    "https://ml.example.test/forward", "https://ml.example.test:8143/classify", "https://ml.example.test/classify?key=value",
    "https://user@ml.example.test/classify", "http://127.0.0.1:8000/classify"]) {
    if (endpoint === undefined) delete process.env.NLP_SERVICE_URL;
    else process.env.NLP_SERVICE_URL = endpoint;
    assert.equal(await classifyTranscript("Synthetic SOS"), null);
  }
  process.env.NLP_ALLOWED_HOST = "temporary.trycloudflare.com";
  process.env.NLP_SERVICE_URL = "https://temporary.trycloudflare.com/classify";
  assert.equal(await classifyTranscript("Synthetic SOS"), null);
  process.env.NLP_SERVICE_URL = "https://ml.example.test/classify";
  process.env.NLP_ALLOWED_HOST = "ml.example.test";
  process.env.NLP_ENABLED = "false";
  assert.equal(await classifyTranscript("Synthetic SOS"), null);
  delete process.env.NLP_ENABLED;
  delete process.env.NLP_SECRET;
  assert.equal(await classifyTranscript("Synthetic SOS"), null);
  assert.equal(calls.length, 0);

  process.env.NLP_SECRET = "a".repeat(64);
  assert.deepEqual(await classifyTranscript("Synthetic SOS"), prediction);
  assert.equal(calls[0][0].hostname, "ml.example.test");
  assert.equal(calls[0][1].headers["x-nlp-secret"], process.env.NLP_SECRET);
  assert.equal(calls[0][1].redirect, "error");
  assert.ok(calls[0][1].signal instanceof AbortSignal);

  global.fetch = async () => new Response(JSON.stringify({ ...prediction, severity_score: 4 }), { status: 200 });
  assert.equal(await classifyTranscript("Synthetic SOS"), null);
  global.fetch = async () => { throw new Error("Classifier disconnected"); };
  assert.equal(await classifyTranscript("Synthetic SOS"), null);
});
