const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createServer } = require("node:http");
const { test } = require("node:test");
const { Server } = require("socket.io");
const { io: connect } = require("socket.io-client");
const { configureNlpRelay } = require("../services/nlp-relay");
const { classifyTranscript } = require("../services/nlp-client");

test("only the authenticated worker receives bounded inference requests", async (t) => {
  process.env.NLP_MODE = "relay";
  process.env.NLP_RELAY_SECRET = "a".repeat(64);
  const http = createServer();
  const io = new Server(http);
  const relay = configureNlpRelay(io);
  const sockets = [];
  t.after(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await io.close();
    delete process.env.NLP_MODE;
    delete process.env.NLP_RELAY_SECRET;
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = "http://127.0.0.1:" + http.address().port + "/nlp-worker";
  function socket(token) {
    const client = connect(address, {
      auth: { token }, transports: ["websocket"], autoConnect: false, reconnection: false,
    });
    sockets.push(client);
    client.connect();
    return client;
  }

  assert.equal(await classifyTranscript("Test", relay), null);
  const unauthorized = socket("b".repeat(64));
  assert.equal((await once(unauthorized, "connect_error"))[0].message, "Authentication required");
  const worker = socket(process.env.NLP_RELAY_SECRET);
  await once(worker, "connect");

  const response = { emotion: "joy", severity: "low", intensity: 0.199, severity_score: 0 };
  const onInference = (text, reply) => {
    assert.equal(text, "Help please");
    reply(response);
  };
  worker.on("nlp-infer", onInference);
  const predictions = await Promise.all(Array.from({ length: 5 }, () => classifyTranscript("Help please", relay)));
  assert.deepEqual(predictions, Array(5).fill(response));
  worker.off("nlp-infer", onInference);
  worker.on("nlp-infer", (_text, answer) => answer({ severity: "low" }));
  assert.equal(await classifyTranscript("Test", relay), null);
  worker.off("nlp-infer");
  worker.on("nlp-infer", () => {});
  assert.equal(await classifyTranscript("Test", relay), null);
  worker.disconnect();
  assert.equal(await classifyTranscript("Test", relay), null);
});
