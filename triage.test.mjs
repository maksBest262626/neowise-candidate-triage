import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";

let server;
let url;
before(async () => {
  server = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines = createInterface({ input: server.stdout });
  for await (const line of lines) {
    url = new URL("/api/triage", line);
    break;
  }
  assert.ok(url, "Server must announce its listening address");
});
after(async () => {
  if (server?.exitCode === null) {
    const stopped = once(server, "exit");
    server.kill();
    await stopped;
  }
});

async function post(body, status) {
  const response = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body,
  });
  assert.equal(response.status, status);
  return response.json();
}

test("invalid JSON and missing, non-string or blank text", async () => {
  for (const body of ["{", "null", "{}", '{"text":42}', '{"text":""}', '{"text":"  "}']) {
    assert.deepEqual(await post(body, 400), { status: "invalid_input" });
  }
});

test("rejects a streamed body over 64 KiB and accepts the next request", async () => {
  async function* largeBody() {
    yield '{"text":"';
    yield "я".repeat(32 * 1024);
    yield '"}';
  }

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: largeBody(),
    duplex: "half",
  });
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { status: "payload_too_large" });
  assert.equal((await post('{"text":"Доставка"}', 200)).status, "ready");
});

for (const [text, topic] of [["Доставка", "delivery"], ["Цена", "pricing"], ["Привет", "other"]]) {
  test(text, async () => {
    const data = await post(JSON.stringify({ text }), 200);
    assert.equal(data.status, "ready");
    assert.equal(data.topic, topic);
    assert.ok(typeof data.draft === "string" && data.draft.trim());
  });
}

for (const marker of ["error", "bad-json", "bad-topic", "empty-draft", "timeout"]) {
  test(marker, async () => {
    const start = performance.now();
    const data = await post(JSON.stringify({ text: `[${marker}]` }), 200);
    assert.deepEqual(data, { status: "manual_review", topic: null, draft: null });
    // Allow HTTP and scheduler overhead, well below the simulator's 1200 ms delay.
    if (marker === "timeout") assert.ok(performance.now() - start < 900);
  });
}
