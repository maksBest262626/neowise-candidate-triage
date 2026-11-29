import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

// Exercise the page's actual submit handler with controlled response ordering.
test("a late success cannot restore a previous draft after manual review", async () => {
  const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
  const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
  const result = { textContent: "" };
  const handlers = {};
  const input = { value: "Доставка", addEventListener(type, fn) { handlers[type] = fn; } };
  const elements = { "#result": result, "#message": input, form: input };
  const requests = [];
  runInNewContext(script, {
    document: { querySelector: selector => elements[selector] },
    fetch: () => new Promise(resolve => requests.push(resolve)),
  });
  const submit = () => handlers.submit({ preventDefault() {} });
  const reply = data => ({ ok: true, json: async () => data });
  const ready = reply({ status: "ready", topic: "delivery", draft: "Первый черновик" });
  const first = submit();
  requests.shift()(ready);
  await first;
  assert.match(result.textContent, /Первый черновик/);

  const slow = submit();
  assert.doesNotMatch(result.textContent, /Первый черновик/);
  input.value = "[error]";
  handlers.input();
  const latest = submit();
  requests.pop()(reply({ status: "manual_review", topic: null, draft: null }));
  await latest;
  const manual = result.textContent;
  assert.match(manual, /ручной разбор/);
  assert.doesNotMatch(manual, /Первый черновик/);
  requests.shift()(ready);
  await slow;
  assert.equal(result.textContent, manual);
});
