BEGIN;
SELECT pg_advisory_xact_lock(52788);
CREATE TABLE IF NOT EXISTS actors(
 id uuid primary key default gen_random_uuid(), role text not null check(role in ('RIDER','RESTAURANT','CUSTOMER','ADMIN')),
 location jsonb, capacity int not null default 0 check(capacity>=0),
 active_count int not null default 0 check(active_count>=0),
 reserved_count int not null default 0 check(reserved_count>=0),
 check(active_count+reserved_count<=capacity));
CREATE TABLE IF NOT EXISTS orders(
 id uuid primary key default gen_random_uuid(), customer_id uuid not null references actors, restaurant_id uuid not null references actors,
 rider_id uuid references actors, delivery_location jsonb not null, total int not null check(total>0),
 status text not null default 'PLACED' check(status in ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
 paid boolean not null default false, idem text not null, hash text not null,
 created_at timestamptz default now(), updated_at timestamptz default now(),
 unique(customer_id,idem), check(status in ('PLACED','CANCELLED') or paid),
 check(status not in ('PICKED_UP','DELIVERED') or rider_id is not null));
CREATE INDEX IF NOT EXISTS kitchen ON orders(restaurant_id);
CREATE INDEX IF NOT EXISTS assigned ON orders(rider_id);
CREATE INDEX IF NOT EXISTS waiting ON orders(id) WHERE status='READY' AND rider_id IS NULL;
CREATE TABLE IF NOT EXISTS payments(id text primary key,order_id uuid not null references orders,amount int not null,created_at timestamptz default now());
CREATE TABLE IF NOT EXISTS offers(
 id uuid primary key default gen_random_uuid(),order_id uuid not null references orders,rider_id uuid not null references actors,
 state text not null default 'PENDING' check(state in ('PENDING','EXPIRED','ACCEPTED','CANCELLED')),expires_at timestamptz not null);
CREATE UNIQUE INDEX IF NOT EXISTS one_live ON offers(order_id) WHERE state in ('PENDING','ACCEPTED');
CREATE INDEX IF NOT EXISTS inbox ON offers(rider_id,expires_at) WHERE state='PENDING';
CREATE INDEX IF NOT EXISTS deadlines ON offers(expires_at) WHERE state='PENDING';
CREATE INDEX IF NOT EXISTS history ON offers(order_id,expires_at desc);
CREATE TABLE IF NOT EXISTS outbox(order_id uuid primary key references orders,event_id uuid default gen_random_uuid(),due timestamptz not null,publish_at timestamptz default now());
CREATE INDEX IF NOT EXISTS unpublished ON outbox(publish_at);
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS no_candidate boolean NOT NULL DEFAULT false;
COMMIT;
