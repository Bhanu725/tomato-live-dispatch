import { setTimeout as wait } from "node:timers/promises";
import {
  batch,
  checkout,
  move,
  take,
  payment,
  gps,
  inbox,
  Actor,
} from "./client";
import { z } from "zod";
const evalMode = process.argv.includes("--eval");
const count = z.coerce.number().int().min(1).max(5000);
const n = evalMode ? 300 : count.parse(process.env.ORDERS || 200);
async function simulate() {
  const { riders, restaurants, customers } = await batch(
    evalMode ? 100 : count.parse(process.env.RIDERS || 100),
    count.parse(process.env.RESTAURANTS || 10),
    count.parse(process.env.CUSTOMERS || 200),
    count.max(100).parse(process.env.CAPACITY || 2),
  );
  const started = Date.now(),
    ready = new Map<string, number>(),
    assigned = new Set<string>(),
    latencies: number[] = [];
  let delivered = 0,
    errors = 0,
    violations = 0,
    ignored = 0;
  function failed(e: unknown) {
    errors++;
    console.error(String(e).slice(0, 150));
  }
  async function create(i: number) {
    const k = restaurants[i % restaurants.length];
    const { id } = await checkout(customers[i % customers.length], k);
    await payment(id);
    await move(id, k, "ACCEPTED");
    ready.set(id, Date.now());
    await move(id, k, "READY");
  }
  async function produce() {
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < n; i++) {
      if (evalMode) await wait(Math.max(0, started + i * 400 - Date.now()));
      jobs.push(create(i).catch(failed));
      if (!evalMode && jobs.length % 15 === 0) await Promise.all(jobs);
    }
    await Promise.all(jobs);
  }
  async function poll(r: Actor, i: number) {
    const offers = await inbox(r);
    if (offers.length > r.capacity!) violations++;
    if ((i + 1) % 20 === 0 && Date.now() - started < 35000) {
      ignored += offers.length;
      return;
    }
    await Promise.all(
      offers
        .filter((o) => ready.has(o.order_id))
        .map(async (o) => {
          const id = o.order_id;
          const order = await take(r, o);
          if (assigned.has(id) || order.rider_id !== r.id) violations++;
          assigned.add(id);
          latencies.push(Date.now() - ready.get(id)!);
          await wait(600);
          await move(id, r, "PICKED_UP");
          await wait(1400);
          await move(id, r, "DELIVERED");
          delivered++;
        }),
    );
  }
  let tick = 0;
  async function pingAll() {
    const phase = tick++ / 10;
    await Promise.all(
      riders.map(async (r, i) => {
        if ((i + 1) % 25 === 0 && tick > 1) return;
        await gps(r, {
          lat: 28.61 + 0.005 * Math.sin(i + phase),
          lng: 77.21 + 0.005 * Math.cos(i + phase),
        });
      }),
    );
  }
  await pingAll();
  const timer = setInterval(() => void pingAll().catch(failed), 5000);
  try {
    const producer = produce();
    while (
      delivered < n &&
      Date.now() - started < (evalMode ? 250000 : 150000)
    ) {
      await Promise.all(riders.map((r, i) => poll(r, i).catch(failed)));
      await wait(400);
    }
    await producer;
  } finally {
    clearInterval(timer);
  }
  latencies.sort((a, b) => a - b);
  const seconds = (Date.now() - started) / 1000;
  console.log({
    orders: n,
    assigned: assigned.size,
    delivered,
    seconds,
    deliveriesPerSecond: delivered / seconds,
    p95ReadyToAcceptMs: latencies[Math.ceil(latencies.length * 0.95) - 1],
    ignoredObservations: ignored,
    errors,
    violations,
  });
  if (errors || violations || delivered !== n) process.exitCode = 1;
}
void simulate();
