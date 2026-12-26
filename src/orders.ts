import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { env } from "./config";
import { User, point } from "./auth";
import {
  check,
  lock,
  tx,
  schedule,
  signal,
  Order,
  db,
  Point,
  redis,
} from "./db";
const amount = z.int().positive().max(2147483647);
export const creation = z
  .object({ restaurant_id: z.uuid(), delivery_location: point, total: amount })
  .strict();
export const change = z
  .object({
    status: z.enum([
      "ACCEPTED",
      "READY",
      "PICKED_UP",
      "DELIVERED",
      "CANCELLED",
    ]),
  })
  .strict();
export const payment = z
  .object({
    id: z.string().trim().min(1).max(200),
    type: z.literal("payment.succeeded"),
    data: z.object({ order_id: z.uuid(), amount }).strict(),
  })
  .strict();
export async function create(
  u: User,
  key: string,
  b: z.infer<typeof creation>,
) {
  check(u.role === "CUSTOMER", 403, "FORBIDDEN");
  const hash = createHash("sha256").update(JSON.stringify(b)).digest("hex");
  const row = (
    await db.query(
      `insert into orders(customer_id,restaurant_id,delivery_location,total,idem,hash)
select $1,id,$3,$4,$5,$6 from actors where id=$2 and role='RESTAURANT'
on conflict(customer_id,idem) do update set idem=excluded.idem returning id,hash`,
      [u.sub, b.restaurant_id, b.delivery_location, b.total, key, hash],
    )
  ).rows[0];
  check(row, 404, "RESTAURANT_NOT_FOUND");
  check(row.hash === hash, 409, "KEY_REUSED");
  return row.id;
}
export function canMove(from: string, to: string) {
  return to === "CANCELLED"
    ? ["PLACED", "ACCEPTED", "READY"].includes(from)
    : (
        {
          PLACED: "ACCEPTED",
          ACCEPTED: "READY",
          READY: "PICKED_UP",
          PICKED_UP: "DELIVERED",
        } as Record<string, string>
      )[from] === to;
}
export async function transition(u: User, id: string, next: string) {
  await tx(async (c) => {
    const o = await lock(c, id);
    const cancel = next === "CANCELLED";
    const kitchen = u.role === "RESTAURANT" && u.sub === o.restaurant_id;
    check(
      cancel
        ? kitchen || u.role === "ADMIN" || u.sub === o.customer_id
        : ["READY", "ACCEPTED"].includes(next)
          ? kitchen
          : u.role === "RIDER" && u.sub === o.rider_id,
      403,
      "FORBIDDEN",
    );
    check(
      canMove(o.status, next),
      409,
      "INVALID_ORDER_TRANSITION",
      "Order cannot transition from " + o.status + " to " + next,
    );
    check(cancel || o.paid, 409, "PAYMENT_PENDING");
    if (next === "READY") await schedule(c, id);
    if (cancel) {
      await c.query("delete from outbox where order_id=$1", [id]);
      const pending = await c.query(
        "update offers set state='CANCELLED' where order_id=$1 and state='PENDING' returning rider_id",
        [id],
      );
      if (pending.rowCount)
        await c.query(
          "update actors set reserved_count=reserved_count-1 where id=$1",
          [pending.rows[0].rider_id],
        );
    }
    if ((cancel || next === "DELIVERED") && o.rider_id)
      await c.query(
        "update actors set active_count=active_count-1 where id=$1",
        [o.rider_id],
      );
    await c.query(
      "update orders set status=$2,updated_at=clock_timestamp() where id=$1",
      [id, next],
    );
  });
  signal(id);
}
export function verify(raw: Buffer, header: string) {
  const parts = /^t=(\d{10}),v1=([a-fA-F0-9]{64})$/.exec(header);
  check(
    parts && Math.abs(Math.floor(Date.now() / 1000) - Number(parts[1])) <= 300,
    401,
    "BAD_SIGNATURE",
  );
  const mac = createHmac("sha256", env.PAYMENT_WEBHOOK_SECRET)
    .update(parts[1] + ".")
    .update(raw)
    .digest();
  check(
    timingSafeEqual(mac, Buffer.from(parts[2], "hex")),
    401,
    "BAD_SIGNATURE",
  );
}
export async function pay(raw: Buffer, header: string) {
  verify(raw, header);
  const { id, data } = payment.parse(JSON.parse(raw.toString()));
  await tx(async (c) => {
    const o = await lock(c, data.order_id);
    check(o.total === data.amount, 409, "AMOUNT_MISMATCH");
    const inserted = await c.query(
      "insert into payments values($1,$2,$3) on conflict do nothing",
      [id, o.id, o.total],
    );
    if (!inserted.rowCount) {
      check(
        (
          await c.query("select id from payments where id=$1 and order_id=$2", [
            id,
            o.id,
          ])
        ).rowCount,
        409,
        "EVENT_REUSED",
      );
      return;
    }
    check(o.status !== "CANCELLED");
    if (!o.paid)
      await c.query(
        "update orders set paid=true,updated_at=clock_timestamp() where id=$1",
        [o.id],
      );
  });
  signal(data.order_id);
  return { received: true };
}
export function km(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}
export async function snapshot(u: User, id: string) {
  const o = (
    await db.query<
      Order & {
        location: Point;
        pending: boolean;
        timeout: boolean;
        no_candidate: boolean;
      }
    >(
      `select o.*,a.location,
exists(select from offers where order_id=o.id and state='PENDING' and expires_at>now()) pending,
exists(select from offers where order_id=o.id and state='EXPIRED') timeout,
exists(select from outbox where order_id=o.id and no_candidate) no_candidate
from orders o join actors a on restaurant_id=a.id where o.id=$1`,
      [id],
    )
  ).rows[0];
  check(o, 404, "ORDER_NOT_FOUND");
  check(
    u.role === "ADMIN" ||
      [o.customer_id, o.restaurant_id, o.rider_id].includes(u.sub),
    403,
    "FORBIDDEN",
  );
  const active = o.rider_id && ["READY", "PICKED_UP"].includes(o.status);
  const gps: Point | null =
    active && u.role !== "RESTAURANT"
      ? JSON.parse((await redis.get("gps:" + o.rider_id)) ?? "null")
      : null;
  const pickup = o.status === "READY";
  const distance = gps
    ? pickup
      ? km(gps, o.location) + km(o.location, o.delivery_location)
      : km(gps, o.delivery_location)
    : null;
  const eta_minutes =
    o.status === "DELIVERED"
      ? 0
      : distance === null
        ? null
        : Math.ceil(
            (distance * env.ROAD_DISTANCE_MULTIPLIER * 60) /
              env.AVERAGE_RIDER_SPEED_KMH +
              (pickup ? env.PICKUP_MINUTES : 0),
          );
  return {
    id: o.id,
    order_id: o.id,
    status: o.status,
    total: o.total,
    paid: o.paid,
    rider_id: o.rider_id,
    dispatch_status:
      o.status === "CANCELLED"
        ? "CANCELLED"
        : o.status === "DELIVERED"
          ? "COMPLETE"
          : active
            ? "ASSIGNED"
            : o.pending
              ? "OFFERED"
              : pickup
                ? "SEARCHING"
                : "WAITING",
    ...gps,
    eta_minutes,
    updated_at: o.updated_at.toISOString(),
    timestamp: new Date().toISOString(),
    offer_timeout: o.timeout,
    no_candidate: o.no_candidate,
  };
}
