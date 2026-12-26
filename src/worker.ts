import { Queue, Worker } from "bullmq";
import { env } from "./config";
import { db, redis, log } from "./db";
import { processOrder } from "./dispatch";
const connection = { url: env.REDIS_URL };
const queue = new Queue("dispatch", { connection });
const worker = new Worker("dispatch", (job) => processOrder(job.data.id), {
  connection,
  concurrency: 10,
});
worker.on("failed", (_, e) => log("job failed", e));
worker.on("error", (e) => log("worker", e));
queue.on("error", (e) => log("queue", e));
let stopping = false,
  round = 0;
async function pump() {
  try {
    if (round++ % 40 === 0)
      await db.query(
        `insert into outbox(order_id,due)
         select id,now() from orders o where status='READY' and rider_id is null
         and not exists(select from outbox where order_id=o.id)
         for update of o skip locked on conflict do nothing`,
      );
    // Retain the row until assignment/cancellation. A lost Redis job becomes publishable again.
    const { rows } = await db.query(
      "select *,extract(epoch from due-clock_timestamp())*1000 as delay from outbox where publish_at<=now() order by publish_at limit 200",
    );
    if (rows.length) {
      await queue.addBulk(
        rows.map((r) => ({
          name: "wake",
          data: { id: r.order_id },
          opts: {
            jobId: "wake-" + r.event_id,
            delay: Math.max(0, Number(r.delay)),
            attempts: 4,
            backoff: { type: "exponential", delay: 500 },
            removeOnComplete: true,
            removeOnFail: true,
          },
        })),
      );
      await db.query(
        "update outbox set publish_at=greatest(due,now())+interval '4 seconds' where event_id=any($1::uuid[])",
        [rows.map((r) => r.event_id)],
      );
    }
  } catch (e) {
    log("relay", e);
  }
  if (!stopping) setTimeout(pump, 250);
}
void pump();
for (const sig of ["SIGTERM", "SIGINT"])
  process.once(sig, async () => {
    stopping = true;
    await worker.close();
    await queue.close();
    redis.disconnect();
    await db.end();
  });
