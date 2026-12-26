# Tomato Live architecture

## Boundaries

```mermaid
flowchart LR
  Clients --> API[Express API]
  API --> PG[(PostgreSQL)]
  API --> Redis[(Redis GEO and heartbeat)]
  PG --> Relay[Worker outbox pump]
  Relay --> Queue[BullMQ in Redis]
  Queue --> Worker[Dispatch processor]
  Worker --> PG
  Worker --> Redis
  Redis -->|Pub/Sub| SSE[Tracking on each API]
  SSE --> Clients
  API -->|question and order UUID| Model[Optional tool selector]
```

Express routes validate requests, verify JWTs and call service functions. TypeScript gives early feedback on interface changes. Zod validates network data at runtime. Direct pg queries expose lock scope and partial indexes explicitly. Redis handles short-lived positions and queue coordination. PostgreSQL is the authority for fulfillment. Using Redis alone for capacity would require a second consistency protocol with order storage. Separate worker processes let API and dispatch scale independently. SSE fits one-way updates over HTTP. WebSockets would also support inbound control messages, which already have POST routes.

## Data

```mermaid
erDiagram
  ACTORS ||--o{ ORDERS : customer_or_restaurant
  ACTORS o|--o{ ORDERS : assigned_rider
  ACTORS ||--o{ OFFERS : receives
  ORDERS ||--o{ OFFERS : attempts
  ORDERS ||--o{ PAYMENTS : verifies
  ORDERS ||--o| OUTBOX : schedules
  ACTORS {
    uuid id PK
    text role
    int active_count
    int reserved_count
    int capacity
  }
  ORDERS {
    uuid id PK
    uuid customer_id FK
    uuid restaurant_id FK
    uuid rider_id FK
    text status
    boolean paid
    text idem
    text hash
  }
  OFFERS {
    uuid id PK
    uuid rider_id FK
    uuid order_id FK
    text state
    timestamp expires_at
  }
  PAYMENTS {
    text id PK
    uuid order_id FK
    int amount
  }
  OUTBOX {
    uuid order_id PK
    uuid event_id
    timestamp due
    timestamp publish_at
  }
```

An actor UUID represents one role. Initial restaurant coordinates stay in actors.location. Rider coordinates live in Redis. The order's single rider_id stores the assignment and remains for audit after delivery or cancellation. Only READY and PICKED_UP consume active capacity. Payment state, fulfillment status and computed dispatch status are independent.

## State machines

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED : restaurant and paid
  ACCEPTED --> READY : restaurant
  READY --> PICKED_UP : assigned rider
  PICKED_UP --> DELIVERED : assigned rider
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  READY --> CANCELLED
```

Cancellation belongs to the customer, restaurant or admin. It invalidates pending offers and releases reserved or active capacity. Accepted offers remain historical. Neither terminal state permits a new transition. Refunds are outside this mock payment flow.

```mermaid
stateDiagram-v2
  [*] --> PENDING : reserve
  PENDING --> EXPIRED : deadline reached
  PENDING --> CANCELLED : order cancelled
  PENDING --> ACCEPTED : before deadline
```

## Dispatch and locking

```mermaid
sequenceDiagram
  Restaurant->>API: READY
  API->>Postgres: Lock order, update status, insert outbox, commit
  API-->>Restaurant: READY
  Worker->>Postgres: Read due publications
  Worker->>BullMQ: Add wake job
  BullMQ->>Worker: Process order
  Worker->>Redis: GEOSEARCH and heartbeat MGET
  Worker->>Postgres: Lock order, reserve eligible rider, insert offer and deadline
  Rider->>API: Accept offer
  API->>Postgres: Lock order and rider, verify offer and convert slot
  BullMQ->>Worker: Delayed wake rechecks current state
```

1. `src/orders.ts` hashes the normalized Zod payload with SHA-256. INSERT ON CONFLICT on customer_id and idem waits for a concurrent winner. The no-op update returns that row's ID and hash. A different hash returns 409. A retry returns the current order snapshot.
2. All offer writers first acquire the same order row using FOR UPDATE. This serializes cancellation, acceptance and expiration even under PostgreSQL READ COMMITTED. None of these paths acquires a rider before the order. Acceptance locks the rider then the offer. Expiry or cancellation visits the order's offer then the rider. They cannot overlap for that order. Releasing a slot commits before another rider is locked.
3. GEOSEARCH ASC returns nearby IDs. An expiring GPS value doubles as heartbeat. MGET removes stale candidates from consideration. Redis calls occur before the reservation transaction, so freshness is sampled at search time. A heartbeat can expire between lookup and commit. A missed ping does not revoke an already accepted assignment.
4. UNNEST WITH ORDINALITY retains distance order. Never-tried riders rank first, followed by least recently tried. SKIP LOCKED skips busy rows, so contention can favor a slightly farther rider. A locked candidate's reserved_count increments in the same transaction as the offer. Checks prevent negative counters and sums above capacity. The partial unique index permits only one pending or accepted offer per order.
5. Acceptance checks ownership, READY, assignment and the database clock after locking. An expired row fails even with queue lag. Success converts reserved to active. Duplicate success is safe. Cancellation and delivery decrement once because a second transition fails after acquiring the order lock.
6. Outbox is a replaceable wake-up per order. READY schedules immediately. No candidate schedules a two-second retry. An offer schedules a wake at its deadline. Each replacement changes event_id so an older publisher cannot overwrite a newer schedule. Assignment and cancellation delete the row. The relay polls every 250 ms, up to 200 entries. Jobs use deterministic IDs, four attempts and exponential backoff. A retained row becomes publishable four seconds after the later of publication and due time. Every 40 polls reconciliation repairs missing READY rows. Duplicate deliveries remain possible. Durable state checks make their effects safe.
7. If a process dies before commit, PostgreSQL rolls back. After commit the outbox survives. After Redis loss jobs can be rebuilt, while riders must ping again. The system needs Redis back for dispatch. Monitor queue depth, overdue reservations and oldest outbox age.

## Webhook

```mermaid
sequenceDiagram
  Sender->>API: Exact bytes and timestamped HMAC
  API->>API: Reject stale time or invalid signature
  API->>Postgres: Lock order and check total
  API->>Postgres: Insert unique event and mark paid atomically
  API-->>Sender: received true
```

Raw parsing precedes JSON middleware. The accepted time skew is five minutes in either direction. Validate the 64 hex characters before timingSafeEqual. Duplicate event IDs for the same order return success after amount verification. Reuse for another order conflicts. Separate legitimate events can be recorded without reapplying paid. Real payment processing would require merchant authentication, authoritative pricing, refunds and reconciliation.

## Live tracking

```mermaid
sequenceDiagram
  Customer->>API: Authenticated GET track
  API->>Postgres: Authorize and read order
  API->>Redis: Get fresh position
  API-->>Customer: SSE snapshot
  Rider->>API: GPS
  API->>Redis: MULTI GEOADD, SET EX, PUBLISH
  Redis-->>API: Topic ID on all replicas
  API-->>Customer: Refreshed position and ETA
```

Each process indexes listeners by order and assigned rider. A topic carries an ID. The API re-reads authorized facts and serializes overlapping refreshes. Reconnect sends a snapshot. Ten-second keepalives refresh missed changes. There is no durable event replay. Terminal orders expose no fresh GPS. Stream closure removes listeners. A slow stream can be closed and reconnected.

Haversine estimates great-circle kilometres using Earth radius 6371 km. Before pickup add rider-to-restaurant and restaurant-to-destination distances, multiply by 1.3, divide by 20 km/h, convert to minutes and add three handling minutes. After pickup use only rider-to-destination. Round up. Missing GPS means null. Delivered means zero. This ignores traffic and other deliveries.

## Support and assumptions

- The tool selector receives the customer question and authorized order ID. It can select get_order_details, get_rider_location, get_delivery_eta or classify_delay. The server validates name and exact ID, refreshes the owner-bound snapshot and renders the selected fact first with supporting facts. No arbitrary model prose or SQL is trusted. Invalid, slow or absent provider calls use deterministic_fallback.
- Payment pending, historical timeout, failed candidate search and missing GPS use observed evidence. Restaurant, pickup and delivery delay thresholds are respectively 20, 10 and 30 minutes since the last relevant order update. They are heuristics. UNKNOWN is appropriate before sufficient evidence. Historical timeout may coexist with a new offer.
- Checkout accepts restaurant_id, delivery_location and positive integer total up to 2147483647. JSON uses snake_case. Aliases restaurantId, deliveryLocation, orderId, latitude and longitude are accepted for ordinary routes. Conflicts fail. Evaluation and webhook bodies stay strict. GPS supports Redis-compatible latitude ±85.05 and longitude ±180. Status names are uppercase. JWTs use HS256 and a 24-hour expiry. Only the seed command creates admins.
- At 5000 riders every five seconds the arithmetic average is 1000 pings/s. Redis handles these writes without a database write per ping. Active subscribers still drive snapshot reads. This is a workload estimate. Benchmark fan-out, prune stale GEO entries and partition large fleets by city before expanding. Redis MULTI here assumes one logical Redis service. Session revocation, per-tenant isolation, model spending limits, token rotation and a public gateway are deployment responsibilities.
