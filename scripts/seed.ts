import { db, redis } from "../src/db";
import { actors, token } from "../src/auth";
async function seed() {
  const id = (
    await db.query("insert into actors(role) values('ADMIN') returning id")
  ).rows[0].id;
  console.log(
    JSON.stringify({
      ...(await actors({
        riders: 1,
        customers: 1,
        restaurants: 1,
        rider_capacity: 2,
        near: { lat: 28.61, lng: 77.21 },
      })),
      admin: { id, token: token(id, "ADMIN") },
    }),
  );
}
seed().finally(() => {
  redis.disconnect();
  void db.end();
});
