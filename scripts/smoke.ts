import {
  base,
  api,
  batch,
  checkout,
  payment,
  move,
  gps,
  inbox,
  take,
  until,
} from "./client";
import assert from "node:assert/strict";
async function smoke() {
  if (process.env.REQUIRE_LLM === "true") {
    assert.equal(new URL(base).protocol, "https:", "Live checks require HTTPS");
  }
  const near = { lat: 20 + Math.random() * 5, lng: 78 + Math.random() * 3 };
  for (const path of ["/ready", "/docs", "/openapi.json"])
    assert((await fetch(base + path)).ok);
  const {
    riders: [r],
    restaurants: [k],
    customers: [c, d],
  } = await batch(1, 1, 2, 1, near);
  const { id } = await checkout(c, k);
  await api("orders/" + id, d, undefined, 403);
  await api("orders/" + id, { ...c, token: "bad" }, undefined, 401);
  await move(id, k, "READY", 409);
  await move(id, k, "ACCEPTED", 409);
  await payment(id, 500, undefined, 0, 401, "forged");
  await payment(id);
  await move(id, k, "ACCEPTED");
  await gps(r, near);
  await move(id, k, "READY");
  const offer = await until(async () =>
    (await inbox(r)).find((o) => o.order_id === id),
  );
  await take(r, offer);
  const feed = await fetch(base + "/api/orders/" + id + "/track", {
    headers: { Authorization: "Bearer " + c.token },
    signal: AbortSignal.timeout(20000),
  });
  assert(feed.headers.get("content-type")?.includes("text/event-stream"));
  const reader = feed.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function event(match: (v: Record<string, unknown>) => boolean) {
    while (true) {
      const split = buffer.indexOf("\n\n");
      if (split < 0) {
        const chunk = await reader.read();
        assert(!chunk.done);
        buffer += chunk.value;
        continue;
      }
      const raw = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const data = raw.split("data: ")[1];
      if (data && match(JSON.parse(data))) return;
    }
  }
  try {
    await event(
      (v) => v.status === "READY" && typeof v.eta_minutes === "number",
    );
    await gps(r, { ...near, lat: 28.62 });
    await event((v) => v.lat === 28.62);
    await move(id, r, "PICKED_UP");
    await event((v) => v.status === "PICKED_UP");
    await move(id, r, "DELIVERED");
    await event((v) => v.status === "DELIVERED" && v.eta_minutes === 0);
  } finally {
    await reader.cancel();
  }
  const answer = await api("support/ask", c, {
    question: "Where is it?",
    order_id: id,
  });
  assert.equal(answer.status, "DELIVERED");
  assert.equal(answer.eta_minutes, 0);
  if (process.env.REQUIRE_LLM === "true") {
    assert.equal(answer.mode, "llm_tool_call", "Live provider verification failed");
  }
  console.log("Smoke passed", id, answer.mode);
}
void smoke();
