import { z } from "zod";
import { point, batch } from "./auth";
import { payment, creation, change } from "./orders";
import { ask } from "./support";
const s = z.string(),
  n = z.number(),
  id = z.uuid(),
  ok = z.object({ ok: z.boolean() }),
  actor = z.object({ id, token: s });
const order = z.object({
  id,
  order_id: id,
  status: s,
  total: n,
  rider_id: id.nullable(),
  paid: z.boolean(),
  dispatch_status: s,
  lat: n.optional(),
  lng: n.optional(),
  eta_minutes: n.nullable(),
  updated_at: s,
  timestamp: s,
  offer_timeout: z.boolean(),
  no_candidate: z.boolean(),
});
const paths: Record<string, unknown> = {};
const uuid = "00000000-0000-4000-8000-000000000001",
  near = { lat: 28.61, lng: 77.21 };
function schema(v: z.ZodType) {
  const { $schema, ...body } = z.toJSONSchema(v);
  return body;
}
function route(
  path: string,
  summary: string,
  response: z.ZodType,
  body?: z.ZodType,
  example?: unknown,
  header?: string,
  secure = true,
) {
  const stream = path.endsWith("/track");
  const responses: Record<string, unknown> = {
    "200": {
      description: stream
        ? "SSE snapshot, status and location events with JSON data"
        : "Success",
      content: {
        [stream ? "text/event-stream" : "application/json"]: {
          schema: stream
            ? {
                type: "string",
                example:
                  "event: snapshot\\ndata: " +
                  JSON.stringify({ id: uuid, status: "READY", total: 500 }),
              }
            : schema(response),
        },
      },
    },
  };
  for (const code of [400, 401, 403, 404, 409, 500, 503])
    responses[code] = {
      description: "Request failed",
      content: {
        "application/json": {
          schema: schema(
            z.object({ error: z.object({ code: s, message: s }) }),
          ),
        },
      },
    };
  paths[path] = {
    [body ? "post" : "get"]: {
      summary,
      security: secure ? [{ Bearer: [] }] : [],
      parameters: [
        ...Array.from(path.matchAll(/\{(\w+)\}/g), (m) => ({
          name: m[1],
          in: "path",
          required: true,
          schema: schema(id),
        })),
        ...(header
          ? [
              {
                name: header,
                in: "header",
                required: true,
                schema: { type: "string" },
                example:
                  header === "X-Signature"
                    ? "t=<unix seconds>,v1=<hex HMAC-SHA256>"
                    : "checkout-1",
              },
            ]
          : []),
      ],
      ...(body
        ? {
            requestBody: {
              required: true,
              content: {
                "application/json": { example, schema: schema(body) },
              },
            },
          }
        : {}),
      responses,
    },
  };
}
route(
  "/api/eval/actors",
  "Evaluation only",
  z.object({
    riders: actor.extend({ capacity: n }).array(),
    restaurants: actor.array(),
    customers: actor.array(),
  }),
  batch,
  { riders: 2, restaurants: 1, customers: 1, rider_capacity: 2, near },
  undefined,
  false,
);
route(
  "/api/payments/webhook",
  "HMAC over timestamp dot raw bytes",
  z.object({ received: z.boolean() }),
  payment,
  {
    id: "event-1",
    type: "payment.succeeded",
    data: { order_id: uuid, amount: 500 },
  },
  "X-Signature",
  false,
);
route(
  "/api/orders",
  "Customer checkout in paise",
  order,
  creation,
  { restaurant_id: uuid, total: 500, delivery_location: near },
  "Idempotency-Key",
);
route("/api/orders/{id}", "Participant or admin", order);
route(
  "/api/orders/{id}/status",
  "Kitchen accepts or marks ready, assigned rider picks up or delivers, customer/kitchen/admin cancels before pickup",
  order,
  change,
  { status: "READY" },
);
route("/api/orders/{id}/track", "Customer stream", order);
route("/api/riders/{id}/location", "Rider GPS", ok, point, near);
route(
  "/api/riders/{id}/offers",
  "Rider inbox",
  z.object({ offers: z.array(z.object({ offer_id: id, order_id: id })) }),
);
route(
  "/api/riders/{id}/offers/{offerId}/accept",
  "Rider acceptance",
  order,
  z.object({}).optional().unwrap(),
  {},
);
route(
  "/api/support/ask",
  "Customer support",
  z.object({
    answer: s,
    order_id: id,
    mode: s,
    tool: s,
    status: s,
    delay_reason: s,
    paid: z.boolean(),
    dispatch: s,
    lat: n.nullable(),
    lng: n.nullable(),
    eta_minutes: n.nullable(),
  }),
  ask,
  { order_id: uuid, question: "Where is my order?" },
);
for (const p of ["/health", "/ready"])
  route(p, p, ok, undefined, undefined, undefined, false);
export const spec = {
  openapi: "3.1.0",
  info: { title: "Tomato Live", version: "1.0.0" },
  components: {
    securitySchemes: {
      Bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
  },
  paths,
};
