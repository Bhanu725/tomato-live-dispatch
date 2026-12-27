# Tomato Live

Order dispatch and tracking API for India AI Open Round 2. A restaurant marks paid food ready. A worker offers it to a nearby rider with space, and the customer can follow pickup and delivery.

[Architecture](ARCHITECTURE.md) · [Walkthrough and interview questions](docs/WALKTHROUGH.md) · [API examples](docs/API_EXAMPLES.md) · [Measured results](docs/TEST_RESULTS.md) · [Status](IMPLEMENTATION_STATUS.md)

| Area | Implementation | Evidence |
|---|---|---|
| Identity and orders | Express 5, TypeScript, Zod, JWT, PostgreSQL | Integration tests cover four roles and concurrent checkout |
| Dispatch | Redis GEO, BullMQ, PostgreSQL reservations and outbox | Real timeout, retries, restart and last-slot races |
| Payments | Raw-body HMAC and event ledger | Negative and duplicate tests |
| Tracking | Redis Pub/Sub, SSE and distance ETA | Local lifecycle smoke test |
| Support | OpenAI tool selection with deterministic rendering | Fixture calls and local fallback. Live key pending |
| Deployment | Dockerfile, Compose and CI | Public service pending |

## Start locally

Use Node 24 or 26, npm, Docker with Compose and a fresh checkout. Commands below use Bash. Windows users can use Git Bash and replace `curl` with `curl.exe` if needed.

```sh
npm ci --ignore-scripts
cp .env.example .env
node -e "const fs=require('fs'),key=()=>require('crypto').randomBytes(32).toString('hex');fs.writeFileSync('.env',fs.readFileSync('.env','utf8').replace('JWT_SECRET=', 'JWT_SECRET='+key()).replace('PAYMENT_WEBHOOK_SECRET=', 'PAYMENT_WEBHOOK_SECRET='+key()).replace('HOOKS=false','HOOKS=true'))"
docker compose up -d --build
curl -fsS http://localhost:3000/ready
npm run smoke
```

Compose starts PostgreSQL, Redis, API and worker. Both app containers apply the same idempotent schema under a transaction advisory lock. Compose binds database ports to loopback and uses disposable local database credentials. Keep this configuration local. `docker compose down` preserves the named volumes.

For native development run `docker compose up -d postgres redis` only, or point the two URLs in .env at dedicated PostgreSQL and Redis services. Run `npm run build` then `npm run migrate`. Use separate terminals for `npm run dev` and `npm run dev:worker`. Built entrypoints are `npm start` and `npm run start:worker`.

`npm run seed` writes fresh test accounts including ADMIN to the configured database and prints bearer tokens. Keep them private. Tokens expire in 24 hours. Rerun to get new accounts. With hooks enabled, POST /api/eval/actors creates fresh riders, restaurants and customers without a login. Never expose evaluation hooks in a commercial environment.

## API

Open [Swagger UI](http://localhost:3000/docs) or [OpenAPI JSON](http://localhost:3000/openapi.json). Use an Authorization bearer token except on public evaluation, webhook, documentation and health routes. All amounts are integer paise. See [an executable sequence with checkout, payment signing, SSE and delivery](docs/API_EXAMPLES.md).

| Method and route | Purpose |
|---|---|
| POST /api/eval/actors | Public when enabled, 0–5000 per role and capacity 1–100 |
| POST /api/orders | Customer, Idempotency-Key required |
| GET /api/orders/:id | Customer, restaurant, assigned rider or admin |
| POST /api/orders/:id/status | Restaurant accepts and marks ready. Assigned rider picks up and delivers. Customer, restaurant or admin can cancel through READY |
| POST /api/payments/webhook | Signed payment event with X-Signature |
| POST /api/riders/:id/location | Own GPS ping every five seconds |
| GET /api/riders/:id/offers | Own pending, unexpired offers |
| POST /api/riders/:id/offers/:offerId/accept | Accept a reservation |
| GET /api/orders/:id/track | Customer SSE with fresh snapshot |
| POST /api/support/ask | Customer order question |
| GET /health and /ready | Process and dependency checks |

## Verification

Use disposable, isolated services with hooks enabled. Stop the API and worker before `npm run test:integration`. It starts its own processes and intentionally kills and restarts workers. It inserts records, expires test heartbeat keys and removes a test outbox row. Never point this suite at shared or production data.

```sh
npm run typecheck
npm test
npm run test:integration
# With the API and worker running again
npm run smoke
npm run simulate
npm run simulate -- --eval
```

The simulator uses 100 riders, 200 orders, 10 restaurants, 200 customers and capacity 2. Set RIDERS, ORDERS, RESTAURANTS, CUSTOMERS and CAPACITY to tune it. Evaluation mode fixes 100 riders and 300 orders over two minutes. Delivery releases capacity. Some riders ignore offers initially and some stop pinging. Use an isolated city or wait 60 seconds between runs to let previous simulated riders go offline. The client checks observed duplicate assignments and inbox bounds. The integration suite separately reconciles database counters.

## Configuration and public deployment

[Open the Render Blueprint](https://render.com/deploy?repo=https://github.com/Bhanu725/tomato-live-dispatch) for the competition environment. Review the paid resource estimates before applying. The template provisions a web service, background worker, private Postgres and private Key Value with no eviction in Singapore. It enables public evaluation hooks. Enter PAYMENT_WEBHOOK_SECRET from the challenge and OPENAI_API_KEY privately in the dashboard. The worker gets independent unused signing keys because only the API handles HTTP. Automatic deploys are disabled. Deploy both services manually on changes.

After both services start, set BASE_URL to the public HTTPS origin, export the same PAYMENT_WEBHOOK_SECRET in a private shell and run `REQUIRE_LLM=true npm run smoke`. This mode requires HTTPS and the live provider tool path. It creates test records and sends one support question. Check the final order and verify that fresh GPS events reach the browser through the proxy.

- DATABASE_URL and REDIS_URL must be reachable by both processes. Use dedicated private services, TLS where supported, Redis 7+ with noeviction and persistence, PostgreSQL 17+ with backups. Configure PORT on the web service.
- JWT_SECRET needs at least 32 characters. Generate a random secret. PAYMENT_WEBHOOK_SECRET must match the sender. For evaluation set the exact organizer-provided mock value privately on the host and smoke client. Anyone who knows this value can sign events.
- ENABLE_EVAL_HOOKS defaults to false. Set true only on the competition deployment. OFFER_TIMEOUT_SECONDS=30, RIDER_OFFLINE_SECONDS=60 and DISPATCH_RADIUS_KM=5.
- AVERAGE_RIDER_SPEED_KMH=20, ROAD_DISTANCE_MULTIPLIER=1.3 and PICKUP_MINUTES=3 tune approximate ETA.
- OPENAI_API_KEY enables provider calls. OPENAI_MODEL defaults to gpt-4o-mini. Choose an available tool-capable model. A call sends the question and order UUID. Limit provider spending before public access.
- BASE_URL selects the target for scripts, e.g. `BASE_URL=https://your-host npm run smoke`. Keep your local signing secret aligned with that target.

Deploy on an always-on container host such as Railway. Create a project with private PostgreSQL and Redis, then two services built from this repository's Dockerfile. Share the above environment across both. Keep the default API command and override the worker with `sh -c "node dist/src/migrate.js && exec node dist/src/worker.js"`. Enable restart on failure. Expose only API over HTTPS, route to PORT, set health path /ready, disable proxy buffering and allow long SSE connections. Check API and worker logs, run smoke against the public origin, require `llm_tool_call` and inspect /docs. Monitor both processes and ensure funding and uptime through 31 January 2027. A sleeping service can miss deadlines. Budget for continuous web and worker compute, two data stores, storage, network and model usage. Confirm the provider quote and spending limits before provisioning. No hosting has been purchased.

## Boundaries and next steps

The challenge omits a product catalog. Checkout trusts the supplied amount and verifies payment against it. A commercial service should price items server-side, integrate refunds, protect actor provisioning, add abuse controls, review data retention and rotate secrets. Improvements include routing-based ETA, stale GEO pruning, richer telemetry and load tests across hosts. Route batching, surge ranking and rate limits are outside this build.

AI assisted implementation, documentation and test execution. See [AI_USAGE.md](AI_USAGE.md) for scope and human review tasks.
