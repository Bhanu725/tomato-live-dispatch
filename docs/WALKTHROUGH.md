# Twenty-minute technical walkthrough

Keep [the architecture diagrams](../ARCHITECTURE.md) and [shell example](API_EXAMPLES.md) open. Run `npm run smoke` first. Use its order UUID when inspecting the database. Never share the seed output on screen.

## Three questions to rehearse first

**How do you prevent double assignment?** Open src/dispatch.ts and schema.sql. Two workers may see the same Redis result. Both call lock on the order. Only one proceeds. It reserves a rider under a row lock and inserts a pending offer in the same transaction. The next worker sees the pending offer. The one_live index adds a second safeguard. The order has one rider_id. For different orders racing for the same last slot, SKIP LOCKED and the capacity check protect the rider.

**What happens when a rider accepts after the timeout?** In accept, locate the UPDATE with expires_at > clock_timestamp(). A request may start early and wait for a lock until too late. Checking the clock after acquiring the locks closes that gap. At equality the predicate fails and the API returns 409. The worker later expires the offer, frees one slot and schedules another attempt. An already successful acceptance can be retried safely.

**How do location writes scale?** Open ping. GEOADD updates a sorted spatial index. SET EX stores a 60-second position. PUBLISH wakes tracking subscribers. Five thousand riders divided by five seconds gives a mean of 1000 pings per second. A separate expiring key is essential because GEO members persist. Show the MGET filter in nearby. Discuss stale index cleanup, Redis memory, snapshot read load and per-city partitioning. The estimate needs a dedicated benchmark.

## Guided demo

### Minutes 0–4 · Identity and checkout

In src/api.ts trace POST orders through authenticate, normalize and creation.parse. A valid signature identifies an actor. Ownership checks restrict which records they may access. A customer cannot turn themselves into an admin by sending another role in JSON. Try a different customer's token on the order.

In src/orders.ts follow create. A client times out and retries. A SELECT before INSERT would allow two transactions to see no order. The unique customer/key pair decides the winner. ON CONFLICT returns its row. The hash detects changed input. Retry after a lost response and show the identical ID. In src/db.ts tx pins BEGIN, all queries and COMMIT to one connection. Throwing triggers ROLLBACK. finally releases that connection.

### Minutes 4–7 · Payment and kitchen

Show `npm run pay -- ORDER_ID 500` and scripts/client.ts. The mock provider signs the timestamp, a dot and the exact JSON bytes. Whitespace matters. Raw middleware runs before express.json. The server checks freshness and signature before parsing. The ledger event key deduplicates delivery. A crash between event insert and payment update rolls back both. Change the amount to see 409. An unpaid order cannot reach ACCEPTED.

Walk through PLACED, ACCEPTED and READY. Each state change first locks the row and checks role and transition. Show why a rider cannot mark somebody else's order delivered. The READY transaction also writes the outbox. Stop the worker and observe that the HTTP request still completes.

### Minutes 7–13 · Dispatch and failure recovery

Restart the worker. Find pump in src/worker.ts. It reads due publications and submits BullMQ jobs. A crash after publication can duplicate a job. The processor checks current business state on each attempt. Redis GEO ranks candidates near the restaurant. UNNEST expands the UUID array, WITH ORDINALITY numbers it, and the query ranks untouched riders ahead of previously tried riders. SKIP LOCKED lets other tasks use a different free rider.

A rider with capacity two, active one and reserved one is full. Accept converts one reserved slot into one active slot. It leaves the sum unchanged. Timeout decrements reserved. Delivery decrements active. Cancellation before pickup can release either kind. Run `npm run test:integration` with services isolated as described in README. Point out the test that stops the worker for 30 seconds and the test that removes an outbox row. Inspect these queries on the test database.

```sql
SELECT id,status,paid,rider_id FROM orders ORDER BY created_at DESC LIMIT 5;
SELECT order_id,rider_id,state,expires_at,clock_timestamp() FROM offers ORDER BY expires_at DESC LIMIT 5;
SELECT id,active_count,reserved_count,capacity FROM actors
 WHERE active_count+reserved_count>capacity OR active_count<0 OR reserved_count<0;
SELECT order_id,due,publish_at,no_candidate FROM outbox ORDER BY due LIMIT 5;
```

The third query must return zero rows. It checks bounds. The integration test also compares counters to actual offers and assignments, catching a leaked slot that is still within capacity.

### Minutes 13–17 · Tracking and ETA

Open the SSE curl command and send two rider pings. Show the customer snapshot and subsequent JSON events. Redis Pub/Sub broadcasts IDs to API processes. src/tracking.ts indexes connected listeners and refreshes only relevant orders. Lost messages heal on a periodic snapshot or reconnect. A disconnected stream loses its event history. Authentication uses a bearer header, so a browser client can use streaming fetch.

In snapshot, trace one kilometre remaining after pickup. At multiplier 1.3 and 20 km/h the calculation gives 3.9 minutes rounded to four. Before pickup include both legs and handling time. Stop sending pings for a minute to observe null ETA on an active delivery. Delivery forces zero and stops exposing coordinates.

### Minutes 17–20 · Support and trade-offs

Ask about payment before and after signing. Show src/support.ts and response mode. The model may select a tool only for the authorized ID. The backend reads facts and constructs the answer. If the provider fails, the same facts are available without model selection. Point out that an expired offer proves a timeout, while nothing in this dataset proves traffic or weather. End with measured results and deployment gaps. Do not describe fixtures as live calls.

## Thirty additional interview questions

1. **Why PostgreSQL?** Transactions cover the order, offer, rider and outbox together.
2. **Why direct SQL?** It makes partial uniqueness and row locking visible in the critical path.
3. **What is atomicity?** All changes in a transaction commit together or roll back.
4. **Why use one pool client?** Transaction state belongs to a database connection.
5. **Why hash after parsing?** Zod rebuilds the known fields in stable order after alias normalization.
6. **Can two customers use the same key?** Yes. Uniqueness includes customer_id.
7. **What does an idempotent retry return?** The same order ID with its current state.
8. **Why integer paise?** Exact comparisons avoid floating point rounding.
9. **Does a valid JWT grant order access?** Ownership or authorized admin access is also required.
10. **What if a JWT expires midstream?** The next refresh closes the stream.
11. **Why use timingSafeEqual?** To avoid early exit while comparing equal-length MACs.
12. **Can an attacker replay a fresh event?** The event ID is unique and paid changes once.
13. **What if a valid signature has a different total?** The order lock protects an exact amount comparison and the event is rejected.
14. **Why separate paid and status?** A paid order may still wait for restaurant acceptance.
15. **What is the outbox solving?** A crash between committing READY and adding a job.
16. **Why change event IDs on rescheduling?** A late relay update must not postpone a new event.
17. **What if no rider is available?** Schedule another attempt after two seconds.
18. **What if Redis restarts empty?** Outbox rows regenerate jobs. Riders repopulate GPS by pinging.
19. **Why release before another reservation?** Holding two rider locks can cause circular waits.
20. **Does nearest always mean physically closest?** Offline, full, recently tried and locked riders can be bypassed.
21. **Can a rider be assigned two orders?** Yes if capacity permits. Route compatibility is not evaluated.
22. **What if cancellation races with acceptance?** The order lock serializes them. Cancellation releases the slot in its current form.
23. **Can a customer cancel after pickup?** No. A separate returns policy would be needed.
24. **Why not a JavaScript timeout?** Restart loses timers. The database stores deadlines.
25. **Why SSE?** Tracking is server-to-client. Existing POST routes handle writes.
26. **What does Pub/Sub guarantee?** Connected subscribers can receive updates. Missed messages require a fresh read.
27. **Can GPS be stale in GEO?** Yes. The heartbeat value must also exist when searching.
28. **What if an LLM asks for another customer's ID?** Literal ID validation fails and the authorized fallback runs.
29. **What is the first scaling experiment?** Measure placement-to-offer latency, lock waits, Redis memory and snapshot reads under concurrent tracking.
30. **What is the biggest production gap?** Public evaluation credentials and client-priced totals require replacement before commercial use.
