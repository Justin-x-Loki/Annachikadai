-- 0023_supply.sql: distributor mode. Additive, idempotent.
--
-- A distributor supplies the shops of an area. The owner orders stock (restock) or sends back
-- damaged / expired goods (return: swap = the same qty replaced free, credit = the buying value is
-- credited against the next payment). The distributor accepts with an ETA, dispatches and delivers.
-- Delivery moves the shop's stock in the same transaction (batches stay right, see 0021).
-- The owner pays restock orders by UPI or cash; available return credit is used first.
--
-- Prices are ONLY the distributor's price list (distributor_products), never the client's.
-- Every write is a security definer RPC; tables are select-only through RLS.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.distributors (
  id          uuid primary key default private.uuid_v7(),
  name        text not null,
  area        text not null,
  phone       text,
  upi_vpa     text not null,
  created_at  timestamptz not null default now()
);

create table if not exists public.shop_distributors (
  id              uuid primary key default private.uuid_v7(),
  shop_id         uuid not null references public.shops (id) on delete cascade,
  distributor_id  uuid not null references public.distributors (id) on delete cascade,
  is_primary      boolean not null default true,
  created_at      timestamptz not null default now(),
  constraint shop_distributors_key unique (shop_id, distributor_id)
);
create index if not exists shop_distributors_distributor_idx on public.shop_distributors (distributor_id);
-- One primary distributor per shop.
create unique index if not exists shop_distributors_primary_key
  on public.shop_distributors (shop_id) where is_primary;

create table if not exists public.distributor_products (
  id              uuid primary key default private.uuid_v7(),
  distributor_id  uuid not null references public.distributors (id) on delete cascade,
  product_id      uuid not null references public.products (id) on delete cascade,
  -- Buying price for the shop: per pack, or per kg / l for loose goods.
  price_paise     integer not null,
  active          boolean not null default true,
  updated_at      timestamptz not null default now(),
  constraint distributor_products_key unique (distributor_id, product_id),
  constraint distributor_products_price_check check (price_paise >= 0)
);
create index if not exists distributor_products_product_idx on public.distributor_products (product_id);

create table if not exists public.supply_orders (
  id                 uuid primary key default private.uuid_v7(),
  order_no           bigint generated always as identity,
  order_ref          text generated always as ('SO-' || lpad(order_no::text, 5, '0')) stored,
  client_order_id    uuid not null unique,
  shop_id            uuid not null references public.shops (id) on delete cascade,
  distributor_id     uuid not null references public.distributors (id) on delete cascade,
  kind               text not null,
  settle             text,
  status             text not null default 'placed',
  eta                timestamptz,
  total_paise        integer not null,
  pay_status         text not null,
  payment_mode       text,
  credit_used_paise  integer not null default 0,
  paid_at            timestamptz,
  note               text,
  reject_reason      text,
  created_by         uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  accepted_at        timestamptz,
  dispatched_at      timestamptz,
  delivered_at       timestamptz,
  closed_at          timestamptz,
  constraint supply_orders_no_key unique (order_no),
  constraint supply_orders_kind_check check (kind in ('restock', 'return')),
  constraint supply_orders_settle_check check (
    (kind = 'restock' and settle is null) or (kind = 'return' and settle in ('swap', 'credit'))
  ),
  constraint supply_orders_status_check check (
    status in ('placed', 'accepted', 'dispatched', 'delivered', 'rejected', 'cancelled')
  ),
  constraint supply_orders_eta_check check (
    status not in ('accepted', 'dispatched') or eta is not null
  ),
  constraint supply_orders_total_check check (total_paise >= 0),
  constraint supply_orders_pay_status_check check (pay_status in ('unpaid', 'paid', 'none')),
  constraint supply_orders_return_pay_check check (kind = 'restock' or pay_status = 'none'),
  constraint supply_orders_mode_check check (payment_mode in ('upi', 'cash', 'credit_note')),
  constraint supply_orders_paid_check check (
    (pay_status = 'paid') = (payment_mode is not null and paid_at is not null)
  ),
  constraint supply_orders_credit_check check (
    credit_used_paise >= 0 and credit_used_paise <= total_paise
  )
);
create index if not exists supply_orders_distributor_idx
  on public.supply_orders (distributor_id, status, created_at desc);
create index if not exists supply_orders_shop_idx on public.supply_orders (shop_id, created_at desc);
create index if not exists supply_orders_shop_paid_idx on public.supply_orders (shop_id, paid_at);
create index if not exists supply_orders_created_by_idx on public.supply_orders (created_by);

create table if not exists public.supply_order_items (
  id                uuid primary key default private.uuid_v7(),
  order_id          uuid not null references public.supply_orders (id) on delete cascade,
  shop_product_id   uuid not null references public.shop_products (id) on delete cascade,
  product_id        uuid not null references public.products (id),
  name              text not null,
  qty               numeric(12, 3) not null,
  unit              text not null,
  unit_cost_paise   integer not null,
  mrp_paise         integer not null,
  amount_paise      integer not null,
  reason            text,
  constraint supply_order_items_qty_check check (qty > 0),
  constraint supply_order_items_unit_check check (unit in ('kg', 'g', 'l', 'ml', 'pcs')),
  constraint supply_order_items_reason_check check (reason in ('damaged', 'expired'))
);
create index if not exists supply_order_items_order_idx on public.supply_order_items (order_id);
create index if not exists supply_order_items_sp_idx on public.supply_order_items (shop_product_id);
create index if not exists supply_order_items_product_idx on public.supply_order_items (product_id);

alter table public.shop_products add column if not exists cost_paise integer;
alter table public.stock_movements
  add column if not exists supply_order_id uuid references public.supply_orders (id) on delete set null;
create index if not exists stock_movements_supply_order_idx on public.stock_movements (supply_order_id);

-- ---------------------------------------------------------------------------
-- Distributor role on profiles (role / ids come ONLY from raw_app_meta_data, as in 0002)
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column if not exists distributor_id uuid references public.distributors (id) on delete set null;
create index if not exists profiles_distributor_id_idx on public.profiles (distributor_id);
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('owner', 'customer', 'distributor'));
alter table public.profiles drop constraint if exists profiles_distributor_check;
alter table public.profiles add constraint profiles_distributor_check
  check ((role = 'distributor') = (distributor_id is not null) and (role <> 'distributor' or shop_id is null));

create or replace function private.my_distributor_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.distributor_id from public.profiles p
  where p.user_id = (select auth.uid()) and p.role = 'distributor';
$$;
revoke execute on function private.my_distributor_id() from public, anon;
grant execute on function private.my_distributor_id() to authenticated, service_role;

create or replace function private.sync_profile_from_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role  text := 'customer';
  v_shop  uuid := null;
  v_dist  uuid := null;
  v_name  text := null;
begin
  begin
    if new.raw_app_meta_data ->> 'role' = 'owner' then
      v_shop := (new.raw_app_meta_data ->> 'shop_id')::uuid;
      if v_shop is not null and exists (select 1 from public.shops s where s.id = v_shop) then
        v_role := 'owner';
      else
        v_shop := null;
      end if;
    elsif new.raw_app_meta_data ->> 'role' = 'distributor' then
      v_dist := (new.raw_app_meta_data ->> 'distributor_id')::uuid;
      if v_dist is not null and exists (select 1 from public.distributors d where d.id = v_dist) then
        v_role := 'distributor';
      else
        v_dist := null;
      end if;
    end if;
  exception when others then
    v_role := 'customer';
    v_shop := null;
    v_dist := null;
  end;

  begin
    v_name := nullif(btrim(new.raw_user_meta_data ->> 'display_name'), '');
  exception when others then
    v_name := null;
  end;

  begin
    insert into public.profiles (user_id, role, shop_id, distributor_id, display_name)
    values (new.id, v_role, v_shop, v_dist, v_name)
    on conflict (user_id) do update
      set role = excluded.role,
          shop_id = excluded.shop_id,
          distributor_id = excluded.distributor_id,
          display_name = coalesce(public.profiles.display_name, excluded.display_name);
  exception when others then
    raise warning 'sync_profile_from_auth_user failed for %: %', new.id, sqlerrm;
  end;

  return new;
end;
$$;
revoke execute on function private.sync_profile_from_auth_user() from public, anon, authenticated;
grant execute on function private.sync_profile_from_auth_user() to service_role;

-- ---------------------------------------------------------------------------
-- RLS + grants (select only; writes are RPCs)
-- ---------------------------------------------------------------------------
alter table public.distributors         enable row level security;
alter table public.shop_distributors    enable row level security;
alter table public.distributor_products enable row level security;
alter table public.supply_orders        enable row level security;
alter table public.supply_order_items   enable row level security;

revoke all on table public.distributors, public.shop_distributors, public.distributor_products,
  public.supply_orders, public.supply_order_items from anon, authenticated;
grant select on public.distributors, public.shop_distributors, public.distributor_products,
  public.supply_orders, public.supply_order_items to authenticated;
grant all on public.distributors, public.shop_distributors, public.distributor_products,
  public.supply_orders, public.supply_order_items to service_role;

drop policy if exists shop_distributors_select on public.shop_distributors;
create policy shop_distributors_select on public.shop_distributors for select to authenticated
  using (shop_id = (select private.my_shop_id()) or distributor_id = (select private.my_distributor_id()));

drop policy if exists distributors_select on public.distributors;
create policy distributors_select on public.distributors for select to authenticated
  using (
    id = (select private.my_distributor_id())
    or exists (select 1 from public.shop_distributors sd
               where sd.distributor_id = distributors.id and sd.shop_id = (select private.my_shop_id()))
  );

drop policy if exists distributor_products_select on public.distributor_products;
create policy distributor_products_select on public.distributor_products for select to authenticated
  using (
    distributor_id = (select private.my_distributor_id())
    or exists (select 1 from public.shop_distributors sd
               where sd.distributor_id = distributor_products.distributor_id
                 and sd.shop_id = (select private.my_shop_id()))
  );

drop policy if exists supply_orders_select on public.supply_orders;
create policy supply_orders_select on public.supply_orders for select to authenticated
  using (shop_id = (select private.my_shop_id()) or distributor_id = (select private.my_distributor_id()));

drop policy if exists supply_order_items_select on public.supply_order_items;
create policy supply_order_items_select on public.supply_order_items for select to authenticated
  using (exists (select 1 from public.supply_orders o where o.id = order_id));

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'supply_orders'
  ) then
    alter publication supabase_realtime add table public.supply_orders;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Credit still to use, for one shop with one distributor: delivered credit returns minus credit
-- already used on payments.
create or replace function private.supply_credit(p_shop uuid, p_dist uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select greatest(0,
    coalesce((select sum(o.total_paise) from public.supply_orders o
              where o.shop_id = p_shop and o.distributor_id = p_dist and o.kind = 'return'
                and o.settle = 'credit' and o.status = 'delivered'), 0)
    - coalesce((select sum(o.credit_used_paise) from public.supply_orders o
                where o.shop_id = p_shop and o.distributor_id = p_dist and o.pay_status = 'paid'), 0)
  )::integer;
$$;
revoke execute on function private.supply_credit(uuid, uuid) from public, anon, authenticated;

-- One stock change of a delivered supply order. p_mode: 'receipt' (new batch), 'remove' (expired
-- first), '' (good stock first, like a sale). Removal never goes below zero.
create or replace function private.supply_stock_move(
  p_shop uuid, p_sp uuid, p_delta numeric, p_mode text, p_note text, p_order uuid, p_uid uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_stock numeric(12, 3);
  v_delta numeric(12, 3) := p_delta;
  v_move  uuid;
begin
  select sp.stock into v_stock from public.shop_products sp
  where sp.id = p_sp and sp.shop_id = p_shop for update;
  if not found then return; end if;
  if v_delta < 0 then v_delta := -least(-v_delta, greatest(v_stock, 0)); end if;
  if v_delta = 0 then return; end if;

  insert into public.stock_movements (shop_id, shop_product_id, delta, type, note, created_by, supply_order_id)
  values (p_shop, p_sp, v_delta, case when v_delta > 0 then 'receipt' else 'adjustment' end,
          left(p_note, 200), p_uid, p_order)
  returning id into v_move;

  perform set_config('annachi.batch_mode', coalesce(p_mode, ''), true);
  perform set_config('annachi.batch_expiry', '', true);
  perform set_config('annachi.batch_move', case when p_mode = 'receipt' then v_move::text else '' end, true);
  update public.shop_products sp set stock = sp.stock + v_delta, updated_at = now() where sp.id = p_sp;
  perform set_config('annachi.batch_mode', '', true);
  perform set_config('annachi.batch_move', '', true);
end;
$$;
revoke execute on function private.supply_stock_move(uuid, uuid, numeric, text, text, uuid, uuid)
  from public, anon, authenticated;

-- The order as the client sees it (with its lines).
create or replace function private.supply_order_json(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select to_jsonb(o) || jsonb_build_object(
    'items', coalesce((select jsonb_agg(to_jsonb(i) order by i.name) from public.supply_order_items i
                       where i.order_id = o.id), '[]'::jsonb))
  from public.supply_orders o where o.id = p_id;
$$;
revoke execute on function private.supply_order_json(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Owner RPCs
-- ---------------------------------------------------------------------------
create or replace function public.place_supply_order(
  p_client_order_id uuid, p_kind text, p_settle text, p_items jsonb, p_note text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_shop   uuid;
  v_dist   uuid;
  v_order  uuid;
  v_total  integer := 0;
  v_today  date := (now() at time zone 'Asia/Kolkata')::date;
  v_settle text := case when p_kind = 'return' then p_settle else null end;
  r        record;
  v_sp     record;
  v_qty    numeric(12, 3);
  v_reason text;
  v_cost   integer;
  v_have   numeric(12, 3);
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  v_shop := private.my_shop_id();
  if p_client_order_id is null then raise exception 'p_client_order_id is required' using errcode = '22023'; end if;

  -- Idempotent retry: the same client id returns the order already placed.
  select o.id into v_order from public.supply_orders o where o.client_order_id = p_client_order_id;
  if found then
    if (select o.shop_id from public.supply_orders o where o.id = v_order) <> v_shop then
      raise exception 'order id already used' using errcode = '42501';
    end if;
    return private.supply_order_json(v_order);
  end if;

  if p_kind not in ('restock', 'return') then raise exception 'kind must be restock or return' using errcode = '22023'; end if;
  if p_kind = 'return' and coalesce(p_settle, '') not in ('swap', 'credit') then
    raise exception 'a return is settled by swap or credit' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'add at least one item' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 200 then raise exception 'too many items' using errcode = '22023'; end if;

  select sd.distributor_id into v_dist from public.shop_distributors sd
  where sd.shop_id = v_shop and sd.is_primary;
  if v_dist is null then raise exception 'this shop has no distributor yet' using errcode = 'P0002'; end if;

  insert into public.supply_orders (client_order_id, shop_id, distributor_id, kind, settle, total_paise,
                                    pay_status, note, created_by)
  values (p_client_order_id, v_shop, v_dist, p_kind, v_settle, 0,
          case when p_kind = 'restock' then 'unpaid' else 'none' end,
          nullif(left(btrim(coalesce(p_note, '')), 300), ''), v_uid)
  returning id into v_order;

  for r in select * from jsonb_array_elements(p_items) loop
    v_qty := round(coalesce((r.value ->> 'qty')::numeric, 0), 3);
    v_reason := case when p_kind = 'return' then coalesce(r.value ->> 'reason', 'damaged') else null end;
    if v_qty <= 0 or v_qty > 100000 then raise exception 'quantity must be above 0' using errcode = '22023'; end if;
    if v_reason is not null and v_reason not in ('damaged', 'expired') then
      raise exception 'reason must be damaged or expired' using errcode = '22023';
    end if;

    select sp.id, sp.stock, sp.product_id, p.name, p.unit, p.is_loose, p.mrp_paise into v_sp
    from public.shop_products sp join public.products p on p.id = sp.product_id
    where sp.id = (r.value ->> 'shop_product_id')::uuid and sp.shop_id = v_shop;
    if not found then raise exception 'item not found in this shop' using errcode = 'P0002'; end if;

    select dp.price_paise into v_cost from public.distributor_products dp
    where dp.distributor_id = v_dist and dp.product_id = v_sp.product_id and dp.active;
    if v_cost is null then
      raise exception '% is not sold by your distributor', v_sp.name using errcode = 'P0002';
    end if;

    if v_reason = 'expired' then
      select coalesce(sum(b.qty_remaining), 0) into v_have from public.stock_batches b
      where b.shop_product_id = v_sp.id and b.qty_remaining > 0 and b.expires_on < v_today;
      if v_qty > v_have then
        raise exception 'only % of % has expired', trim_scale(v_have), v_sp.name using errcode = '22023';
      end if;
    elsif v_reason = 'damaged' and v_qty > greatest(v_sp.stock, 0) then
      raise exception 'only % of % in stock', trim_scale(greatest(v_sp.stock, 0)), v_sp.name using errcode = '22023';
    end if;

    insert into public.supply_order_items (order_id, shop_product_id, product_id, name, qty, unit,
                                           unit_cost_paise, mrp_paise, amount_paise, reason)
    values (v_order, v_sp.id, v_sp.product_id, v_sp.name, v_qty,
            case when v_sp.is_loose then v_sp.unit else 'pcs' end,
            v_cost, v_sp.mrp_paise, round(v_qty * v_cost)::integer, v_reason);
    v_total := v_total + round(v_qty * v_cost)::integer;
  end loop;

  update public.supply_orders set total_paise = v_total where id = v_order;
  return private.supply_order_json(v_order);
end;
$$;
revoke execute on function public.place_supply_order(uuid, text, text, jsonb, text) from public, anon;
grant execute on function public.place_supply_order(uuid, text, text, jsonb, text) to authenticated;

create or replace function public.cancel_supply_order(p_order_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_o public.supply_orders%rowtype;
begin
  if not private.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  select * into v_o from public.supply_orders o
  where o.id = p_order_id and o.shop_id = private.my_shop_id() for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  if v_o.status <> 'placed' then
    raise exception 'only a new order can be cancelled (this one is %)', v_o.status using errcode = '22023';
  end if;
  update public.supply_orders set status = 'cancelled', closed_at = now() where id = v_o.id;
  return private.supply_order_json(v_o.id);
end;
$$;
revoke execute on function public.cancel_supply_order(uuid) from public, anon;
grant execute on function public.cancel_supply_order(uuid) to authenticated;

create or replace function public.pay_supply_order(p_order_id uuid, p_mode text, p_use_credit boolean default true)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_o      public.supply_orders%rowtype;
  v_credit integer := 0;
  v_mode   text;
begin
  if not private.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  select * into v_o from public.supply_orders o
  where o.id = p_order_id and o.shop_id = private.my_shop_id() for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  if v_o.kind <> 'restock' then raise exception 'returns are not paid' using errcode = '22023'; end if;
  if v_o.pay_status = 'paid' then return private.supply_order_json(v_o.id); end if;
  if v_o.status not in ('accepted', 'dispatched', 'delivered') then
    raise exception 'pay after the distributor accepts the order' using errcode = '22023';
  end if;
  if coalesce(p_mode, '') not in ('upi', 'cash') then raise exception 'pay by upi or cash' using errcode = '22023'; end if;

  -- Serialise payments of this shop + distributor so credit is never used twice.
  perform 1 from public.shop_distributors sd
  where sd.shop_id = v_o.shop_id and sd.distributor_id = v_o.distributor_id for update;
  if coalesce(p_use_credit, true) then
    v_credit := least(private.supply_credit(v_o.shop_id, v_o.distributor_id), v_o.total_paise);
  end if;
  v_mode := case when v_o.total_paise - v_credit = 0 then 'credit_note' else p_mode end;

  update public.supply_orders
     set pay_status = 'paid', payment_mode = v_mode, paid_at = now(), credit_used_paise = v_credit
   where id = v_o.id;
  return private.supply_order_json(v_o.id);
end;
$$;
revoke execute on function public.pay_supply_order(uuid, text, boolean) from public, anon;
grant execute on function public.pay_supply_order(uuid, text, boolean) to authenticated;

create or replace function public.get_supply_credit()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_shop uuid := private.my_shop_id();
  v_dist uuid;
begin
  if v_shop is null then raise exception 'owner only' using errcode = '42501'; end if;
  select sd.distributor_id into v_dist from public.shop_distributors sd where sd.shop_id = v_shop and sd.is_primary;
  return jsonb_build_object(
    'distributor_id', v_dist,
    'credit_paise', case when v_dist is null then 0 else private.supply_credit(v_shop, v_dist) end,
    'due_paise', coalesce((select sum(o.total_paise) from public.supply_orders o
                           where o.shop_id = v_shop and o.kind = 'restock' and o.pay_status = 'unpaid'
                             and o.status = 'delivered'), 0));
end;
$$;
revoke execute on function public.get_supply_credit() from public, anon;
grant execute on function public.get_supply_credit() to authenticated;

-- ---------------------------------------------------------------------------
-- Distributor RPCs
-- ---------------------------------------------------------------------------
create or replace function private.lock_distributor_order(p_order_id uuid)
returns public.supply_orders
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.supply_orders%rowtype;
begin
  if (select auth.uid()) is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if private.my_distributor_id() is null then raise exception 'distributor only' using errcode = '42501'; end if;
  select * into v_o from public.supply_orders o
  where o.id = p_order_id and o.distributor_id = private.my_distributor_id() for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  return v_o;
end;
$$;
revoke execute on function private.lock_distributor_order(uuid) from public, anon, authenticated;

create or replace function private.check_eta(p_eta timestamptz)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_eta is null then raise exception 'give a delivery time' using errcode = '22023'; end if;
end;
$$;
revoke execute on function private.check_eta(timestamptz) from public, anon, authenticated;

create or replace function public.accept_supply_order(p_order_id uuid, p_eta timestamptz)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_o public.supply_orders%rowtype;
begin
  v_o := private.lock_distributor_order(p_order_id);
  perform private.check_eta(p_eta);
  if p_eta < now() - interval '1 hour' or p_eta > now() + interval '30 days' then
    raise exception 'delivery time must be within the next 30 days' using errcode = '22023';
  end if;
  if v_o.status <> 'placed' then
    raise exception 'only a new order can be accepted (this one is %)', v_o.status using errcode = '22023';
  end if;
  update public.supply_orders set status = 'accepted', eta = p_eta, accepted_at = now() where id = v_o.id;
  return private.supply_order_json(v_o.id);
end;
$$;
revoke execute on function public.accept_supply_order(uuid, timestamptz) from public, anon;
grant execute on function public.accept_supply_order(uuid, timestamptz) to authenticated;

create or replace function public.reject_supply_order(p_order_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_o public.supply_orders%rowtype;
begin
  v_o := private.lock_distributor_order(p_order_id);
  if v_o.status not in ('placed', 'accepted') then
    raise exception 'this order is already %', v_o.status using errcode = '22023';
  end if;
  if v_o.pay_status = 'paid' then raise exception 'this order is already paid' using errcode = '22023'; end if;
  update public.supply_orders
     set status = 'rejected', closed_at = now(), reject_reason = nullif(left(btrim(coalesce(p_reason, '')), 200), '')
   where id = v_o.id;
  return private.supply_order_json(v_o.id);
end;
$$;
revoke execute on function public.reject_supply_order(uuid, text) from public, anon;
grant execute on function public.reject_supply_order(uuid, text) to authenticated;

create or replace function public.set_supply_eta(p_order_id uuid, p_eta timestamptz)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_o public.supply_orders%rowtype;
begin
  v_o := private.lock_distributor_order(p_order_id);
  perform private.check_eta(p_eta);
  if p_eta > now() + interval '30 days' then
    raise exception 'delivery time must be within the next 30 days' using errcode = '22023';
  end if;
  if v_o.status not in ('accepted', 'dispatched') then
    raise exception 'the delivery time can change only before delivery' using errcode = '22023';
  end if;
  update public.supply_orders set eta = p_eta where id = v_o.id;
  return private.supply_order_json(v_o.id);
end;
$$;
revoke execute on function public.set_supply_eta(uuid, timestamptz) from public, anon;
grant execute on function public.set_supply_eta(uuid, timestamptz) to authenticated;

-- accepted -> dispatched -> delivered. Delivery moves the shop's stock.
create or replace function public.advance_supply_order(p_order_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_o   public.supply_orders%rowtype;
  v_uid uuid := (select auth.uid());
  i     record;
begin
  v_o := private.lock_distributor_order(p_order_id);
  if v_o.status = 'accepted' then
    update public.supply_orders set status = 'dispatched', dispatched_at = now() where id = v_o.id;
  elsif v_o.status = 'dispatched' then
    -- Same lock order as close_bill: the shop's items by id.
    perform 1 from public.shop_products sp
    where sp.id in (select it.shop_product_id from public.supply_order_items it where it.order_id = v_o.id)
    order by sp.id for update;
    for i in select * from public.supply_order_items it where it.order_id = v_o.id order by it.shop_product_id loop
      if v_o.kind = 'restock' then
        perform private.supply_stock_move(v_o.shop_id, i.shop_product_id, i.qty, 'receipt',
          'Supply ' || v_o.order_ref, v_o.id, v_uid);
        update public.shop_products set cost_paise = i.unit_cost_paise where id = i.shop_product_id;
      else
        perform private.supply_stock_move(v_o.shop_id, i.shop_product_id, -i.qty,
          case when i.reason = 'expired' then 'remove' else '' end,
          'Return ' || v_o.order_ref || ' (' || i.reason || ')', v_o.id, v_uid);
        if v_o.settle = 'swap' then
          perform private.supply_stock_move(v_o.shop_id, i.shop_product_id, i.qty, 'receipt',
            'Replaced ' || v_o.order_ref, v_o.id, v_uid);
        end if;
      end if;
    end loop;
    update public.supply_orders set status = 'delivered', delivered_at = now(), closed_at = now()
     where id = v_o.id;
  else
    raise exception 'this order is already %', v_o.status using errcode = '22023';
  end if;
  return private.supply_order_json(v_o.id);
end;
$$;
revoke execute on function public.advance_supply_order(uuid) from public, anon;
grant execute on function public.advance_supply_order(uuid) to authenticated;

-- Box totals for [p_from, p_to): delivered value, money received, credit notes issued; and
-- outstanding (unpaid accepted / dispatched / delivered restock, any date) per shop.
create or replace function public.get_distributor_summary(p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_dist uuid := private.my_distributor_id();
begin
  if v_dist is null then raise exception 'distributor only' using errcode = '42501'; end if;
  return jsonb_build_object(
    'orders', (select count(*) from public.supply_orders o
               where o.distributor_id = v_dist and o.created_at >= p_from and o.created_at < p_to),
    'delivered_paise', coalesce((select sum(o.total_paise) from public.supply_orders o
                                 where o.distributor_id = v_dist and o.kind = 'restock' and o.status = 'delivered'
                                   and o.delivered_at >= p_from and o.delivered_at < p_to), 0),
    'received_paise', coalesce((select sum(o.total_paise - o.credit_used_paise) from public.supply_orders o
                                where o.distributor_id = v_dist and o.pay_status = 'paid'
                                  and o.paid_at >= p_from and o.paid_at < p_to), 0),
    'credit_issued_paise', coalesce((select sum(o.total_paise) from public.supply_orders o
                                     where o.distributor_id = v_dist and o.kind = 'return' and o.settle = 'credit'
                                       and o.status = 'delivered' and o.delivered_at >= p_from and o.delivered_at < p_to), 0),
    'outstanding_paise', coalesce((select sum(o.total_paise) from public.supply_orders o
                                   where o.distributor_id = v_dist and o.kind = 'restock' and o.pay_status = 'unpaid'
                                     and o.status in ('accepted', 'dispatched', 'delivered')), 0),
    'by_shop', coalesce((select jsonb_agg(jsonb_build_object('shop_id', x.shop_id, 'outstanding_paise', x.due))
                         from (select o.shop_id, sum(o.total_paise) as due from public.supply_orders o
                               where o.distributor_id = v_dist and o.kind = 'restock' and o.pay_status = 'unpaid'
                                 and o.status in ('accepted', 'dispatched', 'delivered')
                               group by o.shop_id) x), '[]'::jsonb));
end;
$$;
revoke execute on function public.get_distributor_summary(timestamptz, timestamptz) from public, anon;
grant execute on function public.get_distributor_summary(timestamptz, timestamptz) to authenticated;
