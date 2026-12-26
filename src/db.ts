import { Pool, PoolClient } from "pg";
import Redis from "ioredis";
import { env } from "./config";
export const db = new Pool({
  connectionString: env.DATABASE_URL,
  connectionTimeoutMillis: 3000,
  statement_timeout: 8000,
});
export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 1,
  connectTimeout: 3000,
});
export function log(event: string, error?: unknown) {
  console.log(
    JSON.stringify({
      event,
      time: new Date(),
      error: error instanceof Error ? error.name : undefined,
    }),
  );
}
db.on("error", (e) => log("postgres", e));
redis.on("error", (e) => log("redis", e));
export class Problem extends Error {
  constructor(
    public status: number,
    public code: string,
    msg = code,
  ) {
    super(msg);
  }
}
export function check(
  ok: unknown,
  status = 409,
  code = "CONFLICT",
  msg?: string,
): asserts ok {
  if (!ok) throw new Problem(status, code, msg);
}
export async function tx<T>(fn: (c: PoolClient) => Promise<T>) {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const value = await fn(c);
    await c.query("COMMIT");
    return value;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export type Point = { lat: number; lng: number };
export type Order = {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  total: number;
  status: string;
  paid: boolean;
  delivery_location: Point;
  updated_at: Date;
  hash: string;
};
export async function lock(c: PoolClient, id: string) {
  const o = (
    await c.query<Order>("select * from orders where id=$1 for update", [id])
  ).rows[0];
  check(o, 404, "ORDER_NOT_FOUND");
  return o;
}
export async function schedule(c: PoolClient, id: string, due?: Date) {
  await c.query(
    "insert into outbox(order_id,due) values($1,coalesce($2,clock_timestamp())) on conflict(order_id) do update set event_id=excluded.event_id,due=excluded.due,publish_at=now(),no_candidate=false",
    [id, due],
  );
}
export function signal(topic: string) {
  void redis.publish("changes", topic).catch((e) => log("publish", e));
}
