import { db, redis, tx, lock, schedule, check, signal, Point } from "./db";
import { env } from "./config";
export async function ping(id: string, p: Point) {
  const result = await redis
    .multi()
    .geoadd("geo", p.lng, p.lat, id)
    .set("gps:" + id, JSON.stringify(p), "EX", env.RIDER_OFFLINE_SECONDS)
    .publish("changes", id)
    .exec();
  check(
    result?.every(([err]) => !err),
    503,
    "GPS_WRITE_FAILED",
  );
}
async function nearby(p: Point) {
  const ids = (await redis.geosearch(
    "geo",
    "FROMLONLAT",
    p.lng,
    p.lat,
    "BYRADIUS",
    env.DISPATCH_RADIUS_KM,
    "km",
    "ASC",
  )) as string[];
  if (!ids.length) return [];
  const beats = await redis.mget(...ids.map((id) => "gps:" + id));
  return ids.filter((_, i) => beats[i]);
}
// One wake-up handles dispatch or timeout. The order lock serializes all writes to its offers.
export async function processOrder(id: string) {
  const place = (
    await db.query(
      "select location from actors join orders on actors.id=restaurant_id where orders.id=$1 and status='READY' and rider_id is null",
      [id],
    )
  ).rows[0];
  if (!place) return;
  const candidates = await nearby(place.location);
  await tx(async (c) => {
    const o = await lock(c, id);
    if (o.status !== "READY" || o.rider_id) return;
    const pending = (
      await c.query(
        "select *, expires_at<=clock_timestamp() as late from offers where order_id=$1 and state='PENDING' for update",
        [id],
      )
    ).rows[0];
    if (pending) {
      if (!pending.late) return;
      await c.query("update offers set state='EXPIRED' where id=$1", [
        pending.id,
      ]);
      await c.query(
        "update actors set reserved_count=reserved_count-1 where id=$1",
        [pending.rider_id],
      );
      // Commit the release before competing for a different rider to avoid cross-rider deadlocks.
      return schedule(c, id);
    }
    // Prefer untried riders, then the least recently tried. Ordinality preserves distance ties.
    const rider = (
      await c.query(
        `with candidate as (
 select a.id from unnest($1::uuid[]) with ordinality as geo(id,rank) join actors a on a.id=geo.id
 where a.active_count+a.reserved_count<a.capacity
 order by (select max(expires_at) from offers where order_id=$2 and rider_id=a.id) nulls first,geo.rank
 limit 1 for update of a skip locked)
 update actors set reserved_count=reserved_count+1 from candidate where actors.id=candidate.id returning actors.id`,
        [candidates, id],
      )
    ).rows[0];
    if (!rider) {
      await schedule(c, id, new Date(Date.now() + 2000));
      await c.query("update outbox set no_candidate=true where order_id=$1", [
        id,
      ]);
      return;
    }
    const offer = await c.query(
      "insert into offers(order_id,rider_id,expires_at) values($1,$2,clock_timestamp()+$3*interval '1 second') returning expires_at",
      [id, rider.id, env.OFFER_TIMEOUT_SECONDS],
    );
    await schedule(c, id, offer.rows[0].expires_at);
  });
  signal(id);
}
export async function accept(rider: string, offer: string) {
  const row = (await db.query("select * from offers where id=$1", [offer]))
    .rows[0];
  check(row, 404, "OFFER_NOT_FOUND");
  check(row.rider_id === rider, 403, "FORBIDDEN");
  const id = row.order_id;
  await tx(async (c) => {
    const o = await lock(c, id);
    await c.query("select id from actors where id=$1 for update", [rider]);
    const current = (
      await c.query("select state from offers where id=$1 for update", [offer])
    ).rows[0];
    if (
      current.state === "ACCEPTED" &&
      o.rider_id === rider &&
      o.status !== "CANCELLED"
    )
      return;
    check(o.status === "READY" && !o.rider_id);
    check(
      (
        await c.query(
          "update offers set state='ACCEPTED' where id=$1 and state='PENDING' and expires_at>clock_timestamp()",
          [offer],
        )
      ).rowCount,
      409,
      "OFFER_CLOSED",
    );
    await c.query(
      "update actors set reserved_count=reserved_count-1,active_count=active_count+1 where id=$1",
      [rider],
    );
    await c.query(
      "update orders set rider_id=$2,updated_at=clock_timestamp() where id=$1",
      [id, rider],
    );
    await c.query("delete from outbox where order_id=$1", [id]);
  });
  signal(id);
  return id;
}
