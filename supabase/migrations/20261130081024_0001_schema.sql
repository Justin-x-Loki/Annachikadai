-- 0001_schema.sql — Annachikadai MVP schema (implementation_plan.md §2.3).
-- Idempotent: safe to run more than once. RLS is enabled on every table with NO policies
-- (deny-all); policies and Data API grants arrive in 0003_rls.sql.
-- Money: integer paise. Quantities: numeric (packs, or kg / l for loose goods).

-- ---------------------------------------------------------------------------
-- Private schema (not exposed through the Data API) for helpers.
-- `authenticated` needs USAGE so RLS policies can call helpers in it.
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated, service_role;

-- Time-ordered UUIDv7 (Postgres 17 has no built-in uuidv7(); pg_uuidv7 isn't available).
-- Avoids the index fragmentation of random v4 primary keys.
create or replace function private.uuid_v7()
returns uuid
language sql
volatile
set search_path = ''
as $$
  select encode(
    set_bit(
      set_bit(
        overlay(
          uuid_send(gen_random_uuid())
          placing substring(int8send((extract(epoch from clock_timestamp()) * 1000)::bigint) from 3)
          from 1 for 6
        ),
        52, 1
      ),
      53, 1
    ),
    'hex'
  )::uuid;
$$;
revoke execute on function private.uuid_v7() from public, anon;
grant execute on function private.uuid_v7() to authenticated, service_role;

-- Supabase's own auto-RLS event-trigger function is flagged by the advisors as callable by
-- anon/authenticated. It can't be called directly, but revoke anyway so advisors stay clean.
do $$
begin
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'rls_auto_enable'
  ) then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Shops
-- ---------------------------------------------------------------------------
create table if not exists public.shops (
  id          uuid primary key default private.uuid_v7(),
  name        text not null,
  area        text not null,
  upi_vpa     text not null,
  languages   text[] not null default array['ta', 'en'],
  -- Disposable shops for integration / e2e tests. Never shown to customers.
  is_test     boolean not null default false,
  created_at  timestamptz not null default now(),
  constraint shops_languages_check check (languages <@ array['ta', 'hi', 'en'])
);

-- ---------------------------------------------------------------------------
-- Global product catalogue
-- ---------------------------------------------------------------------------
create table if not exists public.products (
  id          uuid primary key default private.uuid_v7(),
  -- Natural key used by the seed for idempotent upserts.
  sku         text not null unique,
  name        text not null,
  brand       text,
  category    text not null,
  pack_size   numeric(10, 3),
  unit        text not null,
  is_loose    boolean not null default false,
  mrp_paise   integer not null,
  created_at  timestamptz not null default now(),
  constraint products_unit_check check (unit in ('kg', 'g', 'l', 'ml', 'pcs')),
  constraint products_mrp_check check (mrp_paise >= 0),
  -- Loose goods: priced per 1 kg / 1 l, no pack size. Pack goods: positive pack size.
  constraint products_pack_check check (
    (is_loose and pack_size is null and unit in ('kg', 'l'))
    or (not is_loose and pack_size is not null and pack_size > 0)
  )
);
create index if not exists products_category_idx on public.products (category);

-- ---------------------------------------------------------------------------
-- What each shop sells, at its own rate (PRD OB-5), with stock.
-- ---------------------------------------------------------------------------
create table if not exists public.shop_products (
  id             uuid primary key default private.uuid_v7(),
  shop_id        uuid not null references public.shops (id) on delete cascade,
  product_id     uuid not null references public.products (id),
  price_paise    integer not null,
  stock          numeric(12, 3) not null default 0,
  reorder_level  numeric(12, 3) not null default 5,
  updated_at     timestamptz not null default now(),
  constraint shop_products_shop_product_key unique (shop_id, product_id),
  constraint shop_products_price_check check (price_paise >= 0),
  constraint shop_products_reorder_check check (reorder_level >= 0)
);
-- shop_id lookups use the leading column of the unique index above.
create index if not exists shop_products_product_id_idx on public.shop_products (product_id);

-- ---------------------------------------------------------------------------
-- Aliases: spoken phrases → product. shop_id null = global; otherwise learned per shop.
-- ---------------------------------------------------------------------------
create table if not exists public.aliases (
  id          uuid primary key default private.uuid_v7(),
  phrase      text not null,
  language    text not null,
  product_id  uuid not null references public.products (id) on delete cascade,
  shop_id     uuid references public.shops (id) on delete cascade,
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint aliases_phrase_check check (phrase = lower(btrim(phrase)) and length(phrase) > 0),
  constraint aliases_language_check check (language in ('ta', 'hi', 'en')),
  constraint aliases_shop_phrase_product_key unique nulls not distinct (shop_id, phrase, product_id)
);
-- (shop_id, phrase) lookups use the leading columns of the unique index above.
create index if not exists aliases_phrase_idx on public.aliases (phrase);
create index if not exists aliases_product_id_idx on public.aliases (product_id);
create index if not exists aliases_created_by_idx on public.aliases (created_by);

-- ---------------------------------------------------------------------------
-- Profiles: authorization data. role/shop come ONLY from raw_app_meta_data (trigger in 0002).
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  role          text not null default 'customer',
  shop_id       uuid references public.shops (id) on delete set null,
  display_name  text,
  created_at    timestamptz not null default now(),
  constraint profiles_role_check check (role in ('owner', 'customer')),
  constraint profiles_customer_no_shop_check check (role = 'owner' or shop_id is null)
);
create index if not exists profiles_shop_id_idx on public.profiles (shop_id);

-- ---------------------------------------------------------------------------
-- Customer takeaway orders (F2).
-- ---------------------------------------------------------------------------
create table if not exists public.customer_orders (
  id            uuid primary key default private.uuid_v7(),
  shop_id       uuid not null references public.shops (id) on delete cascade,
  customer_id   uuid not null references public.profiles (user_id) on delete cascade,
  order_code    text not null,
  status        text not null default 'placed',
  total_paise   integer not null,
  created_at    timestamptz not null default now(),
  ready_at      timestamptz,
  completed_at  timestamptz,
  cancelled_at  timestamptz,
  constraint customer_orders_code_check check (order_code ~ '^[0-9]{4}$'),
  constraint customer_orders_status_check check (status in ('placed', 'ready', 'completed', 'cancelled')),
  constraint customer_orders_total_check check (total_paise >= 0)
);
-- A code is unique among the shop's ACTIVE orders, and this index serves code lookups.
create unique index if not exists customer_orders_active_code_key
  on public.customer_orders (shop_id, order_code)
  where status in ('placed', 'ready');
create index if not exists customer_orders_shop_code_status_idx
  on public.customer_orders (shop_id, order_code, status);
create index if not exists customer_orders_shop_created_idx
  on public.customer_orders (shop_id, created_at desc);
create index if not exists customer_orders_customer_id_idx on public.customer_orders (customer_id);

create table if not exists public.customer_order_items (
  id               uuid primary key default private.uuid_v7(),
  order_id         uuid not null references public.customer_orders (id) on delete cascade,
  shop_product_id  uuid not null references public.shop_products (id),
  name             text not null,
  qty              numeric(12, 3) not null,
  unit             text not null,
  rate_paise       integer not null,
  amount_paise     integer not null,
  constraint customer_order_items_qty_check check (qty > 0),
  constraint customer_order_items_unit_check check (unit in ('kg', 'g', 'l', 'ml', 'pcs'))
);
create index if not exists customer_order_items_order_id_idx on public.customer_order_items (order_id);
create index if not exists customer_order_items_shop_product_id_idx
  on public.customer_order_items (shop_product_id);

-- ---------------------------------------------------------------------------
-- Bills (F1). Written only by the close_bill / mark_bill_paid RPCs.
-- ---------------------------------------------------------------------------
create table if not exists public.bills (
  id              uuid primary key default private.uuid_v7(),
  shop_id         uuid not null references public.shops (id) on delete cascade,
  -- Idempotency key from the client: a retried close returns the same bill.
  client_bill_id  uuid not null unique,
  bill_no         smallint not null,
  status          text not null default 'closed',
  total_paise     integer not null,
  payment_mode    text,
  order_id        uuid references public.customer_orders (id) on delete set null,
  created_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  paid_at         timestamptz,
  constraint bills_bill_no_check check (bill_no between 1 and 5),
  constraint bills_status_check check (status in ('closed', 'paid')),
  constraint bills_payment_mode_check check (payment_mode in ('upi', 'cash', 'credit')),
  constraint bills_total_check check (total_paise >= 0),
  constraint bills_paid_check check (
    (status = 'paid') = (payment_mode is not null and paid_at is not null)
  )
);
create index if not exists bills_shop_created_idx on public.bills (shop_id, created_at desc);
create index if not exists bills_order_id_idx on public.bills (order_id);
create index if not exists bills_created_by_idx on public.bills (created_by);

create table if not exists public.bill_items (
  id               uuid primary key default private.uuid_v7(),
  bill_id          uuid not null references public.bills (id) on delete cascade,
  shop_product_id  uuid not null references public.shop_products (id),
  name             text not null,
  qty              numeric(12, 3) not null,
  unit             text not null,
  rate_paise       integer not null,
  amount_paise     integer not null,
  constraint bill_items_qty_check check (qty > 0),
  constraint bill_items_unit_check check (unit in ('kg', 'g', 'l', 'ml', 'pcs'))
);
create index if not exists bill_items_bill_id_idx on public.bill_items (bill_id);
create index if not exists bill_items_shop_product_id_idx on public.bill_items (shop_product_id);

-- ---------------------------------------------------------------------------
-- Stock ledger: every stock change (PRD IN-1). Written only by RPCs and the seed.
-- ---------------------------------------------------------------------------
create table if not exists public.stock_movements (
  id               uuid primary key default private.uuid_v7(),
  shop_id          uuid not null references public.shops (id) on delete cascade,
  shop_product_id  uuid not null references public.shop_products (id),
  delta            numeric(12, 3) not null,
  type             text not null,
  bill_id          uuid references public.bills (id) on delete cascade,
  note             text,
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  constraint stock_movements_delta_check check (delta <> 0),
  constraint stock_movements_type_check check (type in ('sale', 'receipt', 'adjustment'))
);
create index if not exists stock_movements_product_created_idx
  on public.stock_movements (shop_product_id, created_at);
create index if not exists stock_movements_shop_id_idx on public.stock_movements (shop_id);
create index if not exists stock_movements_bill_id_idx on public.stock_movements (bill_id);
create index if not exists stock_movements_created_by_idx on public.stock_movements (created_by);

-- ---------------------------------------------------------------------------
-- Voice telemetry: one row per utterance (inserted by the voice function as the caller).
-- ---------------------------------------------------------------------------
create table if not exists public.voice_events (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  shop_id     uuid not null references public.shops (id) on delete cascade,
  mode        text not null,
  transcript  text not null,
  intents     jsonb not null default '[]'::jsonb,
  confidence  real,
  correction  jsonb,
  latency_ms  integer,
  timings     jsonb,
  model       text,
  fast_path   boolean not null default false,
  created_at  timestamptz not null default now(),
  constraint voice_events_mode_check check (mode in ('owner', 'customer'))
);
create index if not exists voice_events_shop_created_idx on public.voice_events (shop_id, created_at desc);
create index if not exists voice_events_user_id_idx on public.voice_events (user_id);

-- ---------------------------------------------------------------------------
-- RLS on from the start: deny-all until 0003 adds policies.
-- ---------------------------------------------------------------------------
alter table public.shops                enable row level security;
alter table public.products             enable row level security;
alter table public.shop_products        enable row level security;
alter table public.aliases              enable row level security;
alter table public.profiles             enable row level security;
alter table public.customer_orders      enable row level security;
alter table public.customer_order_items enable row level security;
alter table public.bills                enable row level security;
alter table public.bill_items           enable row level security;
alter table public.stock_movements      enable row level security;
alter table public.voice_events         enable row level security;

-- ---------------------------------------------------------------------------
-- Data API exposure: this project's default privileges still grant ALL (incl. TRUNCATE,
-- which RLS does not cover) on new public tables to anon and authenticated. Start from
-- nothing; 0003_rls.sql grants exactly what the access model needs, to authenticated only.
-- ---------------------------------------------------------------------------
revoke all on table
  public.shops, public.products, public.shop_products, public.aliases, public.profiles,
  public.customer_orders, public.customer_order_items, public.bills, public.bill_items,
  public.stock_movements, public.voice_events
from anon, authenticated;
