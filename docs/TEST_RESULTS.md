# Verification record

Local Windows testing on 27 December 2026 IST used Node 26.7, PostgreSQL from the embedded Windows distribution and Redis 8.12.2 on loopback. Services were real processes.

| Check | Observed result |
|---|---|
| TypeScript compilation | Passed |
| npm test | 4 passed covering transitions, cancellation boundary, Haversine and exact signed bytes |
| Integration | Passed before and after changes to dispatch evidence and SSE routing |
| Smoke | Passed twice. Latest local order b622af77-7bd7-4491-ba85-13ef1495b373 |
| Linux CI | [Run 51991055393](https://github.com/Bhanu725/tomato-live-dispatch/actions/runs/51991055393) passed on b08d210 including migration, unit, integration, smoke and Docker image build |
| Evaluation simulation | 300 orders assigned and delivered, 100 riders, 125.725 s total, 2.386 deliveries/s, 2816 ms p95 READY request to acceptance, 22 ignored-offer observations, zero client errors or observed violations |
| Default burst on b08d210 | 200 orders assigned and delivered, 100 riders, 38.149 s total, 5.243 deliveries/s, 4260 ms p95 READY request to acceptance, 431 ignored-offer observations, zero client errors or observed violations |

The paced simulation ran before the tracking and classification refinements. The first burst launch hit a closed API port before creating actors. Waiting for /ready resolved startup timing. Observations can count the same ignored offer repeatedly. Latency includes the simulated client's polling interval. These are local arrival patterns, not live throughput guarantees.

The integration suite exercised 12 concurrent identical checkouts, key conflicts, illegal status, unpaid acceptance, duplicate payment, incorrect amount, forged, stale and future signatures, admin read, unauthorized tracking, support and offer access. It removed a heartbeat while retaining GEO membership, checked nearest eligible selection, stopped the worker across 30.2 seconds, rejected late acceptance, raced duplicate timeout processing with acceptance, restarted dispatch and retried successful acceptance eight ways. It tested pending and assigned cancellation, competition for one slot, missing outbox repair, pickup cancellation rejection, delivery and final counter reconciliation. Provider responses were fixtures for allowed and mismatched tool IDs.

Smoke checked readiness, docs and specification availability, invalid JWT, wrong customer, signing, readiness transition, worker offer, acceptance, initial ETA, SSE position change, pickup, delivery, zero ETA and grounded support in deterministic_fallback mode.

Unverified areas include public HTTPS, real provider calls, continuous uptime, Compose orchestration, multi-host load, true network partitions, and full 5000-rider ingestion. No public benchmark is claimed.
