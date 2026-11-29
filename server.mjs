import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { classify } from "./mock-ai.mjs";

const MAX_BODY_BYTES = 64 * 1024;
const html = await readFile(new URL("./index.html", import.meta.url));

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function handleTriage(request, response) {
  const started = performance.now();
  const requestId = randomUUID();
  response.setHeader("X-Request-Id", requestId);
  function finish(code, body, reason) {
    console.info(JSON.stringify({
      event: "triage", requestId, status: body.status, reason,
      durationMs: Math.round(performance.now() - started),
    }));
    return json(response, code, body);
  }

  const chunks = [];
  let size = 0;
  // Keep the socket open long enough to send the 413 before closing it.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      response.setHeader("Connection", "close");
      return finish(413, { status: "payload_too_large" }, "body_limit");
    }
    chunks.push(chunk);
  }
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return finish(400, { status: "invalid_input" }, "invalid_json");
  }
  if (typeof input?.text !== "string" || !input.text.trim()) {
    return finish(400, { status: "invalid_input" }, "invalid_text");
  }

  const manual = { status: "manual_review", topic: null, draft: null };
  const signal = AbortSignal.timeout(300);
  let raw;
  try {
    raw = await classify(input.text.trim(), { signal });
  } catch {
    return finish(200, manual, signal.aborted ? "timeout" : "provider_error");
  }
  try {
    const { topic, draft } = JSON.parse(raw);
    if (!["delivery", "pricing", "other"].includes(topic) ||
        typeof draft !== "string" || !draft.trim()) {
      return finish(200, manual, "invalid_model_fields");
    }
    return finish(200, { status: "ready", topic, draft: draft.trim() });
  } catch {
    return finish(200, manual, "invalid_model_output");
  }
}

const server = createServer(async (request, response) => {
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
server.listen(Number(process.env.PORT || 3000), "127.0.0.1", () => {
  console.log(`http://127.0.0.1:${server.address().port}`);
});
