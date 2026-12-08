import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const page = await readFile(new URL("./index.html", import.meta.url), "utf8");
const [, script] = page.match(/<script type="module">([\s\S]+?)<\/script>/);
const ready = { status: "ready", topic: "delivery", draft: "Черновик ответа" };
const fallback = { status: "manual_review", topic: null, draft: null };
const manualMessage = "Автоматический разбор недоступен. Определите тему и подготовьте ответ вручную.";

function loadForm(fetch) {
  const events = {};
  const attributes = new Map();
  const message = {
    value: "",
    focused: false,
    addEventListener(type, listener) { events[type] = listener; },
    setAttribute(name, value) { attributes.set(name, value); },
    removeAttribute(name) { attributes.delete(name); },
    focus() { this.focused = true; },
  };
  const result = { hidden: true };
  const status = { textContent: "" };
  const topic = { textContent: "" };
  const draft = { textContent: "" };
  const elements = {
    form: { addEventListener(type, listener) { events[type] = listener; } },
    "#message": message,
    "#result": result,
    "#triage-status": status,
    "#topic": topic,
    "#draft": draft,
  };
  runInNewContext(script, {
    document: { querySelector: (selector) => elements[selector] },
    fetch,
    AbortController,
    setTimeout,
    clearTimeout,
  });

  return {
    message, attributes, result, status, topic, draft,
    edit(text) {
      message.value = text;
      events.input();
    },
    submit() {
      return events.submit({ preventDefault() {} });
    },
  };
}

function assertManualReview(form, originalText) {
  assert.equal(form.status.textContent, manualMessage);
  assert.equal(form.result.hidden, true);
  assert.equal(form.topic.textContent, "");
  assert.equal(form.draft.textContent, "");
  assert.equal(form.message.value, originalText);
}

test("the page refuses whitespace locally and focuses the field", async () => {
  let requests = 0;
  const form = loadForm(() => { requests += 1; });
  form.edit(" \t\n ");
  await form.submit();

  assert.equal(requests, 0);
  assert.equal(form.status.textContent, "Введите текст заявки.");
  assert.equal(form.attributes.get("aria-invalid"), "true");
  assert.equal(form.message.focused, true);
});

test("manual review clears the old draft, preserves the input, and allows recovery", async () => {
  const replies = [ready, fallback, ready];
  const form = loadForm(async () => Response.json(replies.shift()));
  form.edit("Когда будет доставка?");
  await form.submit();
  assert.equal(form.result.hidden, false);
  assert.equal(form.topic.textContent, "Доставка");
  assert.equal(form.draft.textContent, ready.draft);

  const failedText = "Доставка [bad-topic]";
  form.edit(failedText);
  const request = form.submit();
  assert.equal(form.draft.textContent, "");
  await request;
  assertManualReview(form, failedText);

  form.edit("Доставка заказа");
  await form.submit();
  assert.equal(form.result.hidden, false);
  assert.equal(form.draft.textContent, ready.draft);
});

test("a late success cannot restore a draft after newer manual review", async () => {
  const pending = [];
  const form = loadForm((_url, { signal }) => new Promise((resolve) => {
    pending.push({ resolve, signal });
  }));
  form.edit("Когда будет доставка?");
  const older = form.submit();
  const failedText = "Доставка [empty-draft]";
  form.edit(failedText);
  const newer = form.submit();

  assert.equal(pending[0].signal.aborted, true);
  pending[1].resolve(Response.json(fallback));
  await newer;
  pending[0].resolve(Response.json(ready));
  await older;
  assertManualReview(form, failedText);
});

test("a late network rejection cannot erase a newer ready draft", async () => {
  const pending = [];
  const form = loadForm(() => new Promise((resolve, reject) => {
    pending.push({ resolve, reject });
  }));
  form.edit("Предыдущая заявка");
  const older = form.submit();
  form.edit("Когда будет доставка?");
  const newer = form.submit();

  pending[1].resolve(Response.json(ready));
  await newer;
  pending[0].reject(new TypeError("Network error"));
  await older;
  assert.equal(form.result.hidden, false);
  assert.equal(form.draft.textContent, ready.draft);
});

test("an HTTP error with a non-JSON body opens manual review", async () => {
  const form = loadForm(async () => new Response("Bad Gateway", { status: 502 }));
  form.edit("Доставка");
  await form.submit();
  assertManualReview(form, "Доставка");
});

test("the browser deadline aborts a hanging request and opens manual review", async () => {
  const form = loadForm((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  form.edit("Доставка");
  await form.submit();
  assertManualReview(form, "Доставка");
});
