import dotenv from "dotenv";
import { z } from "zod";
dotenv.config({ quiet: true });
const positive = z.coerce.number().positive();
export const env = z
  .object({
    DATABASE_URL: z
      .string()
      .url()
      .regex(/^postgres(ql)?:/),
    REDIS_URL: z
      .string()
      .url()
      .regex(/^rediss?:/),
    PORT: positive.int().max(65535).default(3000),
    JWT_SECRET: z.string().min(32),
    PAYMENT_WEBHOOK_SECRET: z.string().min(12),
    ENABLE_EVAL_HOOKS: z.enum(["true", "false"]).default("false"),
    DISPATCH_RADIUS_KM: positive.default(5),
    RIDER_OFFLINE_SECONDS: positive.int().default(60),
    OFFER_TIMEOUT_SECONDS: positive.int().default(30),
    AVERAGE_RIDER_SPEED_KMH: positive.default(20),
    ROAD_DISTANCE_MULTIPLIER: positive.default(1.3),
    PICKUP_MINUTES: positive.default(3),
    OPENAI_API_KEY: z.string().optional(),
    OPENAI_MODEL: z.string().optional(),
  })
  .parse(process.env);
