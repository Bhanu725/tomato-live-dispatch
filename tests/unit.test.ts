import { describe, it, expect, afterAll } from "vitest";
import { canMove, km, verify } from "../src/orders";
import { db, redis } from "../src/db";
import { env } from "../src/config";
import { createHmac } from "node:crypto";
afterAll(async () => {
  redis.disconnect();
  await db.end();
});
describe("rules", () => {
  it("requires ordered stages", () => {
    expect(canMove("READY", "PICKED_UP")).toBe(true);
    expect(canMove("READY", "DELIVERED")).toBe(false);
  });
  it("closes cancellation at pickup", () => {
    expect(canMove("READY", "CANCELLED")).toBe(true);
    expect(canMove("PICKED_UP", "CANCELLED")).toBe(false);
  });
  it("handles a degree at the equator", () =>
    expect(km({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111.195, 2));
  it("signs exact bytes", () => {
    const t = Math.floor(Date.now() / 1000);
    const body = Buffer.from('{ "n":1}');
    const header =
      "t=" +
      t +
      ",v1=" +
      createHmac("sha256", env.PAYMENT_WEBHOOK_SECRET)
        .update(t + ".")
        .update(body)
        .digest("hex");
    verify(body, header);
    expect(() => verify(Buffer.from('{"n":1}'), header)).toThrow();
  });
});
