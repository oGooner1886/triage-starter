import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));

export const AI_TIMEOUT_MS = 300;
const ALLOWED_TOPICS = new Set(["delivery", "pricing", "other"]);
const INVALID_INPUT_RESPONSE = Object.freeze({ status: "invalid_input" });
const MANUAL_REVIEW_RESPONSE = Object.freeze({
  status: "manual_review",
  topic: null,
  draft: null,
});

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

export function parseRequestText(rawBody) {
  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  if (typeof payload.text !== "string" || payload.text.trim().length === 0) {
    return null;
  }
  return payload.text;
}

export function parseAiResult(rawResult) {
  if (typeof rawResult !== "string") {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(rawResult);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const { topic, draft } = parsed;
  if (typeof topic !== "string" || !ALLOWED_TOPICS.has(topic)) {
    return null;
  }
  if (typeof draft !== "string" || draft.trim().length === 0) {
    return null;
  }
  return { topic, draft };
}

async function classifyWithTimeout(classifier, text, timeoutMs) {
  const controller = new AbortController();
  let timer;
  try {
    const classification = Promise.resolve().then(() =>
      classifier(text, { signal: controller.signal }),
    );
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("AI_TIMEOUT"));
      }, timeoutMs);
    });
    // Avoid unhandled rejection if the classifier rejects after timeout wins.
    classification.catch(() => {});
    return await Promise.race([classification, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createAppServer({
  classifier = classify,
  timeoutMs = AI_TIMEOUT_MS,
} = {}) {
  async function handleTriage(request, response) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString("utf8");

    const text = parseRequestText(rawBody);
    if (text === null) {
      return json(response, 400, INVALID_INPUT_RESPONSE);
    }

    let rawAiOutput;
    try {
      rawAiOutput = await classifyWithTimeout(classifier, text, timeoutMs);
    } catch {
      return json(response, 200, MANUAL_REVIEW_RESPONSE);
    }

    const aiResult = parseAiResult(rawAiOutput);
    if (aiResult === null) {
      return json(response, 200, MANUAL_REVIEW_RESPONSE);
    }

    return json(response, 200, {
      status: "ready",
      topic: aiResult.topic,
      draft: aiResult.draft,
    });
  }

  return createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");

    if (request.method === "GET" && pathname === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || pathname !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}

function isEntryPoint() {
  if (!process.argv[1]) return false;
  const entry = resolve(process.argv[1]);
  const self = fileURLToPath(import.meta.url);
  return process.platform === "win32"
    ? entry.toLowerCase() === self.toLowerCase()
    : entry === self;
}

if (isEntryPoint()) {
  const port = Number(process.env.PORT || 3000);
  createAppServer().listen(port, "127.0.0.1", () => {
    console.log(`Server listening on http://127.0.0.1:${port}`);
  });
}
