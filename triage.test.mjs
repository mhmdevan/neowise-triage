import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { createTriageServer } from "./server.mjs";

const server = createTriageServer();
const draft = "Спасибо за обращение. Уточним детали заявки.";
const manualReview = { status: "manual_review", topic: null, draft: null };
let origin;

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  const closed = once(server, "close");
  server.close();
  await closed;
});

async function post(body, timeoutMs = 2_000) {
  const response = await fetch(`${origin}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });

  assert.match(response.headers.get("content-type"), /^application\/json\b/);
  return { status: response.status, body: await response.json() };
}

test("the server serves the triage form at GET /", async () => {
  const response = await fetch(origin, { signal: AbortSignal.timeout(2_000) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/html\b/);
  assert.match(await response.text(), /<textarea id="message"/);
});

test("returns HTTP 400 for invalid input", async (t) => {
  const cases = [
    ["empty request body", ""],
    ["malformed JSON", '{"text":'],
    ["missing text", "{}"],
    ["null payload", "null"],
    ["array payload", '["доставка"]'],
    ["null text", '{"text":null}'],
    ["numeric text", '{"text":42}'],
    ["object text", '{"text":{}}'],
    ["empty text", '{"text":""}'],
    ["whitespace only", JSON.stringify({ text: " \t\n\u00a0 " })],
  ];

  for (const [name, body] of cases) {
    await t.test(name, async () => {
      assert.deepEqual(await post(body), {
        status: 400,
        body: { status: "invalid_input" },
      });
    });
  }
});

test("returns a ready result for all supported topics", async (t) => {
  const cases = [
    ["  Когда будет доставка?  ", "delivery"],
    ["Какова стоимость заказа?", "pricing"],
    ["Как с вами связаться?", "other"],
  ];

  for (const [text, topic] of cases) {
    await t.test(topic, async () => {
      assert.deepEqual(await post(JSON.stringify({ text })), {
        status: 200,
        body: { status: "ready", topic, draft },
      });
    });
  }
});

test("returns HTTP 200 and empty fields when the model fails", async (t) => {
  const cases = [
    ["provider exception", "[error]"],
    ["malformed model JSON", "[bad-json]"],
    ["unknown topic in valid JSON", "[bad-topic]"],
    ["whitespace draft in valid JSON", "[empty-draft]"],
    ["unknown topic and whitespace draft together", "[bad-topic] [empty-draft]"],
  ];

  for (const [name, marker] of cases) {
    await t.test(name, async () => {
      assert.deepEqual(await post(JSON.stringify({ text: `Доставка ${marker}` })), {
        status: 200,
        body: manualReview,
      });
    });
  }
});

test("cuts off the 1.2 s mock delay and handles a concurrent request", async () => {
  const [delayed, immediate] = await Promise.all([
    post(JSON.stringify({ text: "Доставка [timeout]" }), 1_000),
    post(JSON.stringify({ text: "Какая цена?" })),
  ]);
  assert.deepEqual(delayed, { status: 200, body: manualReview });
  assert.deepEqual(immediate, {
    status: 200,
    body: { status: "ready", topic: "pricing", draft },
  });
});
