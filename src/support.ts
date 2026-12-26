import { z } from "zod";
import { User } from "./auth";
import { snapshot } from "./orders";
import { env } from "./config";
import { log } from "./db";
export const ask = z
  .object({ question: z.string().trim().min(1).max(1000), order_id: z.uuid() })
  .strict();
type Facts = Awaited<ReturnType<typeof snapshot>>;
export function classify(o: Facts) {
  const minutes = (Date.now() - Date.parse(o.updated_at)) / 60000;
  if (["DELIVERED", "CANCELLED"].includes(o.status)) return "NO_DELAY";
  if (!o.paid) return "PAYMENT_PENDING";
  if (!o.rider_id && o.status === "READY")
    return o.offer_timeout
      ? "OFFER_TIMEOUT"
      : o.dispatch_status === "SEARCHING" && o.no_candidate
        ? "RIDER_UNAVAILABLE"
        : "UNKNOWN";
  if (o.rider_id && o.lat === undefined) return "RIDER_OFFLINE";
  if (o.status === "READY" && minutes > 10) return "PICKUP_DELAY";
  if (o.status === "PICKED_UP" && minutes > 30) return "DELIVERY_DELAY";
  if (["ACCEPTED", "PLACED"].includes(o.status) && minutes > 20)
    return "RESTAURANT_DELAY";
  return "NO_DELAY";
}
const tools = {
  get_order_details: (o: Facts) => ({
    status: o.status,
    paid: o.paid,
    dispatch: o.dispatch_status,
  }),
  get_rider_location: (o: Facts) => ({
    lat: o.lat ?? null,
    lng: o.lng ?? null,
  }),
  get_delivery_eta: (o: Facts) => ({ eta_minutes: o.eta_minutes }),
  classify_delay: (o: Facts) => ({ delay_reason: classify(o) }),
};
const names = Object.keys(tools) as (keyof typeof tools)[];
const callSchema = z.object({ name: z.enum(names), arguments: z.string() });
export async function support(u: User, b: z.infer<typeof ask>) {
  let o = await snapshot(u, b.order_id);
  let mode = "deterministic_fallback",
    chosen: keyof typeof tools = "get_order_details";
  if (env.OPENAI_API_KEY)
    try {
      const response = await fetch(
        "https://api.openai.com/v1/chat/completions",
        {
          method: "POST",
          signal: AbortSignal.timeout(6000),
          headers: {
            Authorization: "Bearer " + env.OPENAI_API_KEY,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: env.OPENAI_MODEL || "gpt-4o-mini",
            messages: [
              {
                role: "system",
                content:
                  "Select the most relevant read-only tool for order " +
                  o.id +
                  ". Use only this ID.",
              },
              { role: "user", content: b.question },
            ],
            tools: names.map((name) => ({
              type: "function",
              function: {
                name,
                parameters: {
                  type: "object",
                  properties: { order_id: { type: "string" } },
                  required: ["order_id"],
                  additionalProperties: false,
                },
              },
            })),
            tool_choice: "required",
            parallel_tool_calls: false,
          }),
        },
      );
      if (!response.ok) throw Error();
      const call = callSchema.parse(
        (await response.json()).choices[0].message.tool_calls[0].function,
      );
      z.object({ order_id: z.literal(o.id) })
        .strict()
        .parse(JSON.parse(call.arguments));
      o = await snapshot(u, b.order_id);
      chosen = call.name;
      mode = "llm_tool_call";
    } catch (e) {
      log("support fallback", e);
    }
  // Render only server-owned facts, even if the provider returns untrusted prose.
  const results = {
    ...tools[chosen](o),
    ...tools.get_order_details(o),
    ...tools.get_rider_location(o),
    ...tools.get_delivery_eta(o),
    ...tools.classify_delay(o),
  };
  const sentences = {
    get_order_details:
      "Order " +
      o.status +
      ". Payment " +
      (o.paid ? "verified" : "pending") +
      ". Dispatch " +
      o.dispatch_status +
      ".",
    get_rider_location:
      o.lat === undefined
        ? "No fresh rider position available."
        : "Rider at " + o.lat + ", " + o.lng + ".",
    get_delivery_eta:
      o.eta_minutes === null
        ? "ETA unavailable."
        : "Estimated arrival in " + o.eta_minutes + " minutes.",
    classify_delay:
      "Delay assessment " +
      results.delay_reason.replaceAll("_", " ").trim() +
      ".",
  };
  return {
    ...results,
    mode,
    tool: chosen,
    order_id: o.id,
    answer: [chosen, ...names.filter((n) => n !== chosen)]
      .map((n) => sentences[n])
      .join(" "),
  };
}
