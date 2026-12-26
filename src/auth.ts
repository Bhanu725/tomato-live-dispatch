import { z } from "zod";
import jwt from "jsonwebtoken";
import { env } from "./config";
import { tx, check, Point } from "./db";
import { ping } from "./dispatch";
const identity = z.object({
  sub: z.uuid(),
  role: z.enum(["CUSTOMER", "RIDER", "RESTAURANT", "ADMIN"]),
  exp: z.number(),
});
export type User = z.infer<typeof identity>;
export function authenticate(header?: string) {
  try {
    return identity.parse(
      jwt.verify(header?.match(/^Bearer (.+)$/i)?.[1] ?? "", env.JWT_SECRET, {
        algorithms: ["HS256"],
      }),
    );
  } catch {
    check(false, 401, "INVALID_TOKEN");
  }
}
export function token(id: string, role: string) {
  return jwt.sign({ sub: id, role }, env.JWT_SECRET, { expiresIn: "24h" });
}
export const point = z
  .object({
    lat: z.number().min(-85.05).max(85.05),
    lng: z.number().min(-180).max(180),
  })
  .strict();
const count = z.int().min(0).max(5000);
export const batch = z
  .object({
    riders: count,
    restaurants: count,
    customers: count,
    near: point,
    rider_capacity: z.int().min(1).max(100),
  })
  .strict();
function offset(p: Point) {
  return {
    lat: Math.max(
      -85.05,
      Math.min(85.05, p.lat + (Math.random() - 0.5) * 0.01),
    ),
    lng: Math.max(-180, Math.min(180, p.lng + (Math.random() - 0.5) * 0.01)),
  };
}
export async function actors(b: z.infer<typeof batch>) {
  const result = await tx(async (c) => {
    async function make(role: string, n: number) {
      const spots = Array.from({ length: n }, () =>
        role === "RESTAURANT" ? offset(b.near) : null,
      );
      const { rows } = await c.query<{ id: string }>(
        "insert into actors(role,location,capacity) select $1,value,$2 from jsonb_array_elements($3::jsonb) returning id",
        [role, role === "RIDER" ? b.rider_capacity : 0, JSON.stringify(spots)],
      );
      return rows.map(({ id }) => ({
        id,
        token: token(id, role),
        ...(role === "RIDER" ? { capacity: b.rider_capacity } : {}),
      }));
    }
    return {
      riders: await make("RIDER", b.riders),
      restaurants: await make("RESTAURANT", b.restaurants),
      customers: await make("CUSTOMER", b.customers),
    };
  });
  await Promise.all(result.riders.map((r) => ping(r.id, offset(b.near))));
  return result;
}
