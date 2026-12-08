import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));
const AI_TIMEOUT_MS = 300;
const TOPICS = new Set(["delivery", "pricing", "other"]);
const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function readTriageText(body) {
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return "";
  }
  return typeof payload?.text === "string" ? payload.text.trim() : "";
}

async function classifyWithDeadline(text) {
  const controller = new AbortController();
  let timer;
  try {
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => {
        resolve(null);
        controller.abort();
      }, AI_TIMEOUT_MS);
    });

    const raw = await Promise.race([
      classify(text, { signal: controller.signal }),
      deadline,
    ]);
    if (typeof raw !== "string") return null;

    const result = JSON.parse(raw);
    if (!TOPICS.has(result?.topic) || typeof result.draft !== "string") return null;

    const draft = result.draft.trim();
    return draft ? { status: "ready", topic: result.topic, draft } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function handleTriage(request, response) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const text = readTriageText(Buffer.concat(chunks).toString("utf8"));
  if (!text) {
    return json(response, 400, { status: "invalid_input" });
  }

  const result = await classifyWithDeadline(text);
  return json(response, 200, result ?? MANUAL_REVIEW);
}

export function createTriageServer() {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createTriageServer().listen(Number(process.env.PORT || 3000), "127.0.0.1");
}
