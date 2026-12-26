import { Response } from "express";
import { redis, log } from "./db";
import { User } from "./auth";
import { snapshot } from "./orders";
const sub = redis.duplicate();
sub.on("error", (e) => log("subscribe", e));
const streams = new Set<(topic: string) => void>();
sub.on("message", (_, topic) => {
  for (const send of streams) send(topic);
});
void sub.subscribe("changes").catch((e) => log("subscribe", e));
export function closeStreams() {
  sub.disconnect();
  for (const send of streams) send("shutdown");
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
          next.status !== state.status || next.rider_id !== state.rider_id
            ? "status"
            : topic
              ? "location"
              : "snapshot";
        state = next;
        write(event);
      } while (dirty);
    } catch {
      res.end();
    } finally {
      busy = false;
    }
  }
  streams.add(refresh);
  const timer = setInterval(() => {
    res.write(": keepalive\n\n");
    void refresh("");
  }, 10000);
  res.on("close", () => {
    clearInterval(timer);
    streams.delete(refresh);
  });
  write("snapshot");
  void refresh("");
}
