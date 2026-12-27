# Tomato Live status · 27 December 2026 IST

[Public repository](https://github.com/Bhanu725/tomato-live-dispatch) · [Test evidence](docs/TEST_RESULTS.md) · [Deployment instructions](README.md#configuration-and-public-deployment)

## Implemented

- Four JWT roles, validation, ownership, idempotent checkout and legal transitions.
- Verified payment, event deduplication, actor provisioning and actionable offers.
- Redis GEO and 60-second GPS expiry, PostgreSQL reservations, BullMQ dispatch, delayed timeouts and reconciliation.
- Customer SSE, ETA, support tools, delay classification and clearly marked fallback.
- Swagger, OpenAPI, seed, payment client, simulator, unit, integration, smoke, Docker and CI files.
- Render Blueprint validated against the provider JSON schema. Strict live smoke mode requires HTTPS and a successful provider tool call. No resources provisioned.
- Public GitHub repository created after the competition opening date. GitHub reported Bhanu725 as sole contributor and collaborator.

## Submission blockers

1. Connect an always-on hosting account and authorize its quoted cost. Provision web, worker, PostgreSQL and Redis. Enable evaluation hooks and supply the exact competition webhook value via private settings.
2. Configure a tool-capable model and API key. Only simulated tool selection and real deterministic fallback have run.
3. Verify public HTTPS including /docs, signed payments, worker dispatch, streaming and provider mode. Keep the service active through 31 January 2027.
4. Review the code personally before confirming understanding. No competition form has been submitted.

Rate limiting, route-aware batching, surge-aware assignment and a frontend are deferred. The deployment is incomplete.

## Three-line submission draft

Tomato Live offers paid orders to nearby riders and streams delivery status, position and ETA.<br>
TypeScript, PostgreSQL, Redis and BullMQ handle reservations, signed payments and retryable dispatch.<br>
Next I would add traffic-aware ETA and route-compatible batching.
