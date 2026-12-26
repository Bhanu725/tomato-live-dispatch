import { Response } from "express";
import { redis, log } from "./db";
import { User } from "./auth";
import { snapshot } from "./orders";
const sub = redis.duplicate();
sub.on("error", (e) => log("subscribe", e));
type Listener = (topic: string) => void;
const streams = new Map<string, Set<Listener>>();
function listen(topic: string, fn: Listener) {
  if (!streams.has(topic)) streams.set(topic, new Set());
  streams.get(topic)!.add(fn);
}
function remove(topic: string, fn: Listener) {
  const group = streams.get(topic);
  group?.delete(fn);
  if (!group?.size) streams.delete(topic);
}
sub.on("message", (_, topic) => {
  for (const send of streams.get(topic) ?? []) send(topic);
});
void sub.subscribe("changes").catch((e) => log("subscribe", e));
export function closeStreams() {
  sub.disconnect();
  for (const send of new Set(
    [...streams.values()].flatMap((group) => [...group]),
  ))
    send("shutdown");
}
export async function track(res: Response, u: User, id: string) {
  let state = await snapshot(u, id);
  if (res.destroyed) return;
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });
  let busy = false,
    dirty = false;
  function write(name: string) {
    if (
      !res.write("event: " + name + "\ndata: " + JSON.stringify(state) + "\n\n")
    )
      res.end();
  }
  async function refresh(topic: string) {
    if (topic === "shutdown" || Date.now() >= u.exp * 1000) {
      res.end();
      return;
    }
    if (topic && topic !== id && topic !== state.rider_id) return;
    if (busy) {
      dirty = true;
      return;
    }
    busy = true;
    try {
      do {
        dirty = false;
        const next = await snapshot(u, id);
        if (res.destroyed || res.writableEnded) return;
        const event =
          next.status !== state.status ||
          next.rider_id !== state.rider_id ||
          next.dispatch_status !== state.dispatch_status ||
          next.paid !== state.paid
            ? "status"
            : topic
              ? "location"
              : "snapshot";
        if (next.rider_id !== state.rider_id) {
          if (state.rider_id) remove(state.rider_id, refresh);
          if (next.rider_id) listen(next.rider_id, refresh);
        }
        if (["CANCELLED", "DELIVERED"].includes(next.status) && next.rider_id)
          remove(next.rider_id, refresh);
        state = next;
        write(event);
      } while (dirty);
    } catch {
      res.end();
    } finally {
      busy = false;
    }
  }
  listen(id, refresh);
  if (state.rider_id) listen(state.rider_id, refresh);
  const timer = setInterval(() => {
    res.write(": keepalive\n\n");
    void refresh("");
  }, 10000);
  res.on("close", () => {
    clearInterval(timer);
    remove(id, refresh);
    if (state.rider_id) remove(state.rider_id, refresh);
  });
  write("snapshot");
  void refresh("");
}
