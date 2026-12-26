import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  base,
  batch,
  api,
  checkout,
  payment,
  gps,
  move,
  take,
  inbox,
  until,
  Actor,
} from "../scripts/client";
import { db, redis } from "../src/db";
import { env } from "../src/config";
import { processOrder } from "../src/dispatch";
import { token, authenticate } from "../src/auth";
import { support } from "../src/support";
assert.equal(base, "http://127.0.0.1:" + env.PORT);
assert.equal(env.OFFER_TIMEOUT_SECONDS, 30);
const start = (name: string) =>
  spawn(process.execPath, ["dist/src/" + name + ".js"], {
    stdio: "inherit",
    windowsHide: true,
  });
const server = start("api");
let worker: ReturnType<typeof start> | undefined;
async function stop() {
  if (worker && worker.exitCode === null) {
    const done = once(worker, "exit");
    worker.kill();
    await done;
  }
  worker = undefined;
}
async function run() {
  await until(() =>
    fetch(base + "/ready")
      .then((r) => r.ok)
      .catch(() => false),
  );
  const near = { lat: 10 + Math.random() * 5, lng: 70 };
  const {
    customers: [c, other],
    restaurants: [k],
    riders: [r, s, offline],
  } = await batch(3, 1, 2, 1, near);
  const counters = async (a: Actor, active: number, reserved: number) =>
    assert.deepEqual(
      (
        await db.query(
          "select active_count,reserved_count from actors where id=$1",
          [a.id],
        )
      ).rows[0],
      { active_count: active, reserved_count: reserved },
    );
  const key = randomUUID();
  const orders = await Promise.all(
    Array.from({ length: 12 }, () => checkout(c, k, key)),
  );
  const id = orders[0].id;
  assert(orders.every((o) => o.id === id));
  const originalFetch = global.fetch,
    originalKey = env.OPENAI_API_KEY;
  try {
    env.OPENAI_API_KEY = "fixture";
    for (const requested of [id, randomUUID()]) {
      global.fetch = async () =>
        Response.json({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      name: "classify_delay",
                      arguments: JSON.stringify({ order_id: requested }),
                    },
                  },
                ],
              },
            },
          ],
        });
      const reply = await support(authenticate("Bearer " + c.token), {
        order_id: id,
        question: "Why late?",
      });
      assert.equal(reply.delay_reason, "PAYMENT_PENDING");
      assert.equal(
        reply.mode,
        requested === id ? "llm_tool_call" : "deterministic_fallback",
      );
    }
  } finally {
    global.fetch = originalFetch;
    env.OPENAI_API_KEY = originalKey;
  }
  await checkout(c, k, key, 501, 409);
  await api("orders/" + id + "/track", other, undefined, 403);
  await api("support/ask", other, { order_id: id, question: "ETA?" }, 403);
  await move(id, k, "READY", 409);
  await move(id, k, "ACCEPTED", 409);
  await payment(id, 500, undefined, -301, 401);
  await payment(id, 500, undefined, 600, 401);
  await payment(id, 500, undefined, 0, 401, "wrong");
  await payment(id, 499, undefined, 0, 409);
  const event = randomUUID();
  await Promise.all([payment(id, 500, event), payment(id, 500, event)]);
  assert.equal(
    (await db.query("select * from payments where order_id=$1", [id])).rowCount,
    1,
  );
  const admin = (
    await db.query("insert into actors(role) values('ADMIN') returning id")
  ).rows[0].id;
  assert(
    (await api("orders/" + id, { id: admin, token: token(admin, "ADMIN") }))
      .paid,
  );
  async function ready(order: string) {
    await move(order, k, "ACCEPTED");
    await move(order, k, "READY");
  }
  async function another() {
    const o = await checkout(c, k);
    await payment(o.id);
    await ready(o.id);
    return o.id;
  }
  await gps(offline, near);
  await gps(r, { ...near, lat: near.lat + 0.012 });
  await gps(s, { ...near, lat: near.lat + 0.023 });
  await redis.del("gps:" + offline.id);
  await ready(id);
  assert.equal((await inbox(r)).length, 0);
  worker = start("worker");
  const first = await until(async () => (await inbox(r))[0]);
  await stop();
  await Promise.all([processOrder(id), processOrder(id)]);
  await counters(r, 0, 1);
  await take(s, first, 403);
  console.log("Stopped worker. Waiting for real offer deadline");
  await wait(30200);
  await take(r, first, 409);
  assert.equal((await inbox(r)).length, 0);
  await Promise.all([processOrder(id), processOrder(id), take(r, first, 409)]);
  worker = start("worker");
  const next = await until(async () => (await inbox(s))[0]);
  await stop();
  await counters(r, 0, 0);
  await Promise.all(Array.from({ length: 8 }, () => take(s, next)));
  await counters(s, 1, 0);
  await move(id, c, "CANCELLED");
  await counters(s, 0, 0);
  await redis.del("gps:" + s.id);
  await gps(r, near);
  const ids = await Promise.all([another(), another()]);
  await Promise.all([...ids, ...ids].map(processOrder));
  await counters(r, 0, 1);
  const [pending] = await inbox(r);
  assert(pending);
  await move(pending.order_id, c, "CANCELLED");
  await counters(r, 0, 0);
  await take(r, pending, 409);
  const remaining = ids.find((x) => x !== pending.order_id)!;
  await db.query("delete from outbox where order_id=$1", [remaining]);
  worker = start("worker");
  const final = await until(async () => (await inbox(r))[0]);
  await take(r, final);
  await move(remaining, r, "PICKED_UP");
  await move(remaining, c, "CANCELLED", 409);
  await move(remaining, r, "DELIVERED");
  await counters(r, 0, 0);
  assert.equal(
    (
      await db.query(
        `select id from actors a where reserved_count<>(select count(*) from offers where rider_id=a.id and state='PENDING') or active_count<>(select count(*) from orders where rider_id=a.id and status in ('READY','PICKED_UP'))`,
      )
    ).rowCount,
    0,
  );
  console.log("Integration races and recovery passed");
}
run().finally(async () => {
  await stop();
  server.kill();
  redis.disconnect();
  await db.end();
});
