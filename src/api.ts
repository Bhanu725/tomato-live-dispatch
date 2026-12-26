import express, { ErrorRequestHandler, Request } from "express";
import swagger from "swagger-ui-express";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { env } from "./config";
import { actors, authenticate, batch, point, User } from "./auth";
import { db, redis, check, Problem, log } from "./db";
import { accept, ping } from "./dispatch";
import { creation, change, create, transition, snapshot, pay } from "./orders";
import { ask, support } from "./support";
import { track, closeStreams } from "./tracking";
import { spec } from "./spec";
const app = express();
app.disable("x-powered-by");
app.use("/docs", swagger.serve, swagger.setup(spec));
app.get("/openapi.json", (_, r) => r.json(spec));
app.get("/health", (_, r) => r.json({ ok: true }));
app.get("/ready", async (_, r) => {
  try {
    await Promise.all([
      db.query("select id from orders limit 0"),
      redis.ping(),
    ]);
    r.json({ ok: true });
  } catch {
    throw new Problem(503, "NOT_READY");
  }
});
app.post(
  "/api/payments/webhook",
  express.raw({ type: "application/json", inflate: false }),
  async (q, r) => {
    check(Buffer.isBuffer(q.body), 400, "JSON_REQUIRED");
    r.json(await pay(q.body, q.get("X-Signature") ?? ""));
  },
);
app.use(express.json({ limit: "64kb" }));
if (env.ENABLE_EVAL_HOOKS === "true")
  app.post("/api/eval/actors", async (q, r) => {
    r.json(await actors(batch.parse(q.body)));
  });
function normalize(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const aliases = new Map(
    Object.entries({
      restaurantId: "restaurant_id",
      orderId: "order_id",
      deliveryLocation: "delivery_location",
      latitude: "lat",
      longitude: "lng",
    }),
  );
  const out: Record<string, unknown> = Object.create(null);
  for (const [key, value] of Object.entries(body)) {
    const k = aliases.get(key) ?? key;
    const v =
      key === "delivery_location" || key === "deliveryLocation"
        ? normalize(value)
        : value;
    check(!(k in out) || isDeepStrictEqual(out[k], v), 400, "ALIAS_CONFLICT");
    out[k] = v;
  }
  return out;
}
app.use("/api", (q, r, next) => {
  r.locals.user = authenticate(q.get("Authorization"));
  q.body = normalize(q.body);
  next();
});
function user(q: Request, role?: string): User {
  const u: User = q.res!.locals.user;
  check(!role || role === u.role, 403, "FORBIDDEN");
  if (role === "RIDER")
    check(z.uuid().parse(q.params.id) === u.sub, 403, "FORBIDDEN");
  return u;
}
app.post("/api/orders", async (q, r) => {
  const u = user(q),
    key = z.string().trim().min(1).max(200).parse(q.get("Idempotency-Key"));
  r.json(await snapshot(u, await create(u, key, creation.parse(q.body))));
});
app.get("/api/orders/:id", async (q, r) => {
  r.json(await snapshot(user(q), z.uuid().parse(q.params.id)));
});
app.post("/api/orders/:id/status", async (q, r) => {
  const u = user(q),
    id = z.uuid().parse(q.params.id);
  await transition(u, id, change.parse(q.body).status);
  r.json(await snapshot(u, id));
});
app.get("/api/orders/:id/track", async (q, r) =>
  track(r, user(q, "CUSTOMER"), z.uuid().parse(q.params.id)),
);
app.post("/api/riders/:id/location", async (q, r) => {
  await ping(user(q, "RIDER").sub, point.parse(q.body));
  r.json({ ok: true });
});
app.get("/api/riders/:id/offers", async (q, r) => {
  r.json({
    offers: (
      await db.query(
        "select id offer_id,order_id from offers where rider_id=$1 and state='PENDING' and expires_at>clock_timestamp()",
        [user(q, "RIDER").sub],
      )
    ).rows,
  });
});
app.post("/api/riders/:id/offers/:offerId/accept", async (q, r) => {
  const u = user(q, "RIDER");
  r.json(
    await snapshot(u, await accept(u.sub, z.uuid().parse(q.params.offerId))),
  );
});
app.post("/api/support/ask", async (q, r) => {
  r.json(await support(user(q, "CUSTOMER"), ask.parse(q.body)));
});
app.use(() => {
  throw new Problem(404, "NOT_FOUND");
});
const errors: ErrorRequestHandler = (e, _q, r, _n) => {
  if (r.headersSent) {
    r.end();
    return;
  }
  const err =
    e instanceof Problem
      ? e
      : e instanceof z.ZodError ||
          e instanceof SyntaxError ||
          (e.status >= 400 && e.status < 500)
        ? new Problem(400, "INVALID_REQUEST")
        : new Problem(500, "INTERNAL_ERROR");
  if (err.status >= 500) log("request failed", e);
  r.status(err.status).json({
    error: { code: err.code, message: err.message },
  });
};
app.use(errors);
const server = app.listen(env.PORT, "0.0.0.0", () => log("listening"));
for (const s of ["SIGINT", "SIGTERM"])
  process.once(s, () => {
    closeStreams();
    server.close(() => {
      redis.disconnect();
      void db.end();
    });
  });
