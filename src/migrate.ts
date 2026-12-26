import { readFileSync } from "node:fs";
import { db, redis } from "./db";
redis.disconnect();
db.query(readFileSync("schema.sql", "utf8"))
  .finally(() => db.end())
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
