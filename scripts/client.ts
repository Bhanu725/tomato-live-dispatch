import dotenv from "dotenv";
import { randomUUID, createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
dotenv.config({ quiet: true });
export const base =
  process.env.BASE_URL || "http://127.0.0.1:" + (process.env.PORT || 3000);
export type Actor = { id: string; token: string; capacity?: number };
export type Offer = { order_id: string; offer_id: string };
export const near = { lat: 28.61, lng: 77.21 };
export async function api(
  path: string,
  a?: Actor,
  body?: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  const r = await fetch(base + "/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + a?.token,
      ...headers,
    },
    signal: AbortSignal.timeout(20000),
  });
  if (r.status !== status)
    throw Error(
      path +
        " expected " +
        status +
        " received " +
        r.status +
        " " +
        (await r.text()).slice(0, 120),
    );
  return r.json();
}
export function batch(
  riders = 2,
  restaurants = 1,
  customers = 2,
  rider_capacity = 1,
  location = near,
): Promise<{ riders: Actor[]; restaurants: Actor[]; customers: Actor[] }> {
  return api("eval/actors", undefined, {
    riders,
    restaurants,
    customers,
    rider_capacity,
    near: location,
  });
}
export function checkout(
  c: Actor,
  k: Actor,
  key: string = randomUUID(),
  total = 500,
  status = 200,
) {
  return api(
    "orders",
    c,
    { restaurant_id: k.id, total, delivery_location: near },
    status,
    { "Idempotency-Key": key },
  );
}
export function payment(
  order_id: string,
  amount = 500,
  id: string = randomUUID(),
  offset = 0,
  status = 200,
  secret = process.env.PAYMENT_WEBHOOK_SECRET,
) {
  assert(secret, "Set PAYMENT_WEBHOOK_SECRET");
  const b = { id, type: "payment.succeeded", data: { order_id, amount } };
  const t = Math.floor(Date.now() / 1000) + offset;
  const mac = createHmac("sha256", secret)
    .update(t + "." + JSON.stringify(b))
    .digest("hex");
  return api("payments/webhook", undefined, b, status, {
    "X-Signature": "t=" + t + ",v1=" + mac,
  });
}
export const move = (id: string, a: Actor, status: string, code = 200) =>
  api("orders/" + id + "/status", a, { status }, code);
export const gps = (r: Actor, p = near) =>
  api("riders/" + r.id + "/location", r, p);
export const inbox = async (r: Actor): Promise<Offer[]> =>
  (await api("riders/" + r.id + "/offers", r)).offers;
export const take = (r: Actor, o: Offer, code = 200) =>
  api("riders/" + r.id + "/offers/" + o.offer_id + "/accept", r, {}, code);
export async function until<T>(read: () => Promise<T>, ms = 10000) {
  const deadline = Date.now() + ms;
  do {
    const value = await read();
    if (value) return value;
    await wait(150);
  } while (Date.now() < deadline);
  throw Error("Timed out waiting for " + read.toString().slice(0, 90));
}
