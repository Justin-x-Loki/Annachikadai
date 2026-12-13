-- 0021_stock_batches.sql: stock by delivery, each with its own expiry date. Additive, idempotent.
-- close_bill, place_order and create_product are NOT edited.
--
-- One row per delivery ("lot"): how much of it is still on the shelf and its expiry.
-- shop_products.stock stays the single source of truth for quantity on hand. Batches FOLLOW it:
--   sum(qty_remaining) of an item = greatest(stock, 0)    (oversold stock has no batch)
-- Every writer of stock keeps that true without being edited, through one BEFORE trigger that
-- reconciles batches to the new stock. adjust_stock tells the trigger WHAT the change is (a dated
-- receipt, an undo, a manual removal) through transaction-local settings; anything else that
-- lowers stock (close_bill, i.e. a sale) consumes good stock first (FEFO), expired stock last.
--
-- Derived columns on shop_products (kept by the trigger, so every existing reader still works):
--   expires_on       earliest expiry among batches with stock (null = nothing dated)
--   expiry_qty       how much of the stock carries that earliest date        (new)
--   next_expires_on  the next later date, if any                              (new)
--
-- The trigger functions are security definer: the seed writes shop_products as service_role, which
-- may not execute the private helper below. Nobody can call them directly.

create table if not exists public.stock_batches (
  id                  uuid primary key default private.uuid_v7(),
  shop_id             uuid not null references public.shops (id) on delete cascade,
  shop_product_id     uuid not null references public.shop_products (id) on delete cascade,
  qty_received        numeric(12, 3) not null,
  qty_remaining       numeric(12, 3) not null,
  expires_on          date,
  received_at         timestamptz not null default now(),
  source_movement_id  uuid references public.stock_movements (id) on delete set null,
  constraint stock_batches_qty_check check (qty_remaining >= 0 and qty_received >= 0)
);
create index if not exists stock_batches_live_idx
  on public.stock_batches (shop_product_id, expires_on, received_at) where qty_remaining > 0;
create index if not exists stock_batches_shop_idx on public.stock_batches (shop_id);
create index if not exists stock_batches_movement_idx on public.stock_batches (source_movement_id);

alter table public.stock_batches enable row level security;
revoke all on table public.stock_batches from anon, authenticated;
grant select on public.stock_batches to authenticated;
grant all on public.stock_batches to service_role;
drop policy if exists stock_batches_select on public.stock_batches;
create policy stock_batches_select on public.stock_batches for select to authenticated
  using (shop_id = (select private.my_shop_id()) and (select private.is_owner()));

alter table public.shop_products add column if not exists expiry_qty numeric(12, 3);
alter table public.shop_products add column if not exists next_expires_on date;

-- ---------------------------------------------------------------------------
-- Take p_qty off an item's batches. p_mode:
--   'sale'   good stock first, earliest expiry first (undated after dated), expired last
--   'remove' expired first, then as a sale (Stock screen "−", set count: damage / expiry / recount)
--   'undo'   newest delivery first (an undone receipt takes back what it added)
-- ---------------------------------------------------------------------------
create or replace function private.batches_consume(p_sp uuid, p_qty numeric, p_mode text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_left  numeric(12, 3) := p_qty;
  v_take  numeric(12, 3);
  r       record;
begin
  if v_left <= 0 then return; end if;
  for r in
    select b.id, b.qty_remaining from public.stock_batches b
    where b.shop_product_id = p_sp and b.qty_remaining > 0
    order by
      case when p_mode = 'undo' then 0
           when p_mode = 'remove' then (case when b.expires_on < v_today then 0 else 1 end)
           else (case when b.expires_on < v_today then 1 else 0 end) end,
      case when p_mode = 'undo' then extract(epoch from b.received_at) * -1 else 0 end,
      b.expires_on nulls last, b.received_at, b.id
    for update
  loop
    exit when v_left <= 0;
    v_take := least(v_left, r.qty_remaining);
    update public.stock_batches set qty_remaining = qty_remaining - v_take where id = r.id;
    v_left := v_left - v_take;
  end loop;
end;
$$;
revoke execute on function private.batches_consume(uuid, numeric, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The trigger: batches follow stock; derived columns follow batches.
-- Context (transaction-local, set by adjust_stock / set_expiry / undo_receipt, cleared after):
--   annachi.batch_mode    'receipt' | 'remove' | 'undo' | 'expiry' | '' (= sale / other writer)
--   annachi.batch_expiry  YYYY-MM-DD of a receipt, or ''
--   annachi.batch_move    stock_movements.id of a receipt, or ''
-- A direct write that changes expires_on without any context (seed, service role, an old
-- migration) is taken literally: the item's stock becomes one batch with that date.
-- ---------------------------------------------------------------------------
create or replace function private.sync_stock_batches()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mode   text := coalesce(current_setting('annachi.batch_mode', true), '');
  v_exp    date := nullif(coalesce(current_setting('annachi.batch_expiry', true), ''), '')::date;
  v_move   uuid := nullif(coalesce(current_setting('annachi.batch_move', true), ''), '')::uuid;
  v_target numeric(12, 3) := greatest(new.stock, 0);
  v_have   numeric(12, 3);
  v_min    date;
begin
  if v_mode = '' and new.expires_on is distinct from old.expires_on then
    -- Literal write (seed --reset-demo, dashboard edit): one batch, the date written.
    delete from public.stock_batches where shop_product_id = new.id;
    if v_target > 0 then
      insert into public.stock_batches (shop_id, shop_product_id, qty_received, qty_remaining, expires_on)
      values (new.shop_id, new.id, v_target, v_target, new.expires_on);
    end if;
  else
    select coalesce(sum(b.qty_remaining), 0) into v_have
    from public.stock_batches b where b.shop_product_id = new.id;
    if v_target > v_have then
      insert into public.stock_batches
        (shop_id, shop_product_id, qty_received, qty_remaining, expires_on, source_movement_id)
      values (new.shop_id, new.id, v_target - v_have, v_target - v_have,
              case when v_mode = 'receipt' then v_exp else null end,
              case when v_mode = 'receipt' then v_move else null end);
    elsif v_target < v_have then
      perform private.batches_consume(new.id, v_have - v_target,
        case when v_mode in ('remove', 'undo') then v_mode else 'sale' end);
    end if;
  end if;

  delete from public.stock_batches where shop_product_id = new.id and qty_remaining = 0
    and received_at < now() - interval '7 days';  -- keep recent empties for the log, drop old dust

  select min(b.expires_on) into v_min from public.stock_batches b
  where b.shop_product_id = new.id and b.qty_remaining > 0;
  new.expires_on := v_min;
  new.expiry_qty := (select sum(b.qty_remaining) from public.stock_batches b
                     where b.shop_product_id = new.id and b.qty_remaining > 0 and b.expires_on = v_min);
  new.next_expires_on := (select min(b.expires_on) from public.stock_batches b
                          where b.shop_product_id = new.id and b.qty_remaining > 0 and b.expires_on > v_min);
  return new;
end;
$$;
revoke execute on function private.sync_stock_batches() from public, anon, authenticated;

-- UPDATE: before the row is written (so derived columns land in the same row version; the name
-- sorts before shop_products_clear_expiry, which still clears the date at stock <= 0).
drop trigger if exists shop_products_batches on public.shop_products;
create trigger shop_products_batches
  before update of stock, expires_on on public.shop_products
  for each row execute function private.sync_stock_batches();
-- INSERT (create_product, seed): the row must exist before a batch can point at it.
create or replace function private.sync_stock_batches_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.stock > 0 then
    insert into public.stock_batches (shop_id, shop_product_id, qty_received, qty_remaining, expires_on)
    values (new.shop_id, new.id, new.stock, new.stock, new.expires_on);
    if new.expires_on is not null then
      update public.shop_products set expiry_qty = new.stock where id = new.id;
    end if;
  end if;
  return null;
end;
$$;
revoke execute on function private.sync_stock_batches_insert() from public, anon, authenticated;
drop trigger if exists shop_products_batches_insert on public.shop_products;
create trigger shop_products_batches_insert
  after insert on public.shop_products
  for each row execute function private.sync_stock_batches_insert();

-- Backfill (idempotent): items with stock and no batches get one batch from today's numbers.
-- Also the seed's "rebuild" (service role): one batch per item, from stock + expires_on.
create or replace function public.rebuild_stock_batches(p_shop_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare v_n integer;
begin
  -- Same lock and order as close_bill: a sale at this moment waits, so it is never missed.
  perform 1 from public.shop_products sp where sp.shop_id = p_shop_id order by sp.id for update;
  delete from public.stock_batches where shop_id = p_shop_id;
  insert into public.stock_batches (shop_id, shop_product_id, qty_received, qty_remaining, expires_on)
  select sp.shop_id, sp.id, sp.stock, sp.stock, sp.expires_on
  from public.shop_products sp where sp.shop_id = p_shop_id and sp.stock > 0;
  get diagnostics v_n = row_count;
  update public.shop_products sp set expiry_qty = case when sp.expires_on is null then null else sp.stock end,
         next_expires_on = null
  where sp.shop_id = p_shop_id
    and (sp.next_expires_on is not null
         or sp.expiry_qty is distinct from case when sp.expires_on is null then null else sp.stock end);
  return v_n;
end;
$$;
revoke execute on function public.rebuild_stock_batches(uuid) from public, anon, authenticated;
grant execute on function public.rebuild_stock_batches(uuid) to service_role;

insert into public.stock_batches (shop_id, shop_product_id, qty_received, qty_remaining, expires_on)
select sp.shop_id, sp.id, sp.stock, sp.stock, sp.expires_on
from public.shop_products sp
where sp.stock > 0 and not exists (select 1 from public.stock_batches b where b.shop_product_id = sp.id and b.qty_remaining > 0);
update public.shop_products sp set expiry_qty = sp.stock
where sp.expires_on is not null and sp.stock > 0 and sp.expiry_qty is null;

-- ---------------------------------------------------------------------------
-- adjust_stock (same 4-argument signature; the 3-argument wrapper from 0016 is unchanged).
-- Receipt: a new batch with its own date (no more least(old, new) on one shelf date).
-- Negative: reason 'Undo…' takes back the newest delivery; any other reason removes expired
-- stock first. Undo may now go below zero (review-finale #6); other removals still may not.
-- ---------------------------------------------------------------------------
create or replace function public.adjust_stock(
  p_shop_product_id uuid, p_delta numeric, p_reason text, p_expires_on date)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_shop   uuid;
  v_delta  numeric(12, 3);
  v_type   text;
  v_row    public.shop_products%rowtype;
  v_name   text;
  v_move   uuid;
  v_note   text := nullif(left(btrim(coalesce(p_reason, '')), 200), '');
  v_today  date := (now() at time zone 'Asia/Kolkata')::date;
  v_prev   date;
  v_undo   boolean := coalesce(p_reason, '') ilike 'undo%';
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  v_shop := private.my_shop_id();
  if v_shop is null then raise exception 'no shop for this owner' using errcode = '42501'; end if;
  if p_shop_product_id is null then raise exception 'p_shop_product_id is required' using errcode = '22023'; end if;
  v_delta := round(coalesce(p_delta, 0), 3);
  if v_delta = 0 then raise exception 'delta must not be zero' using errcode = '22023'; end if;
  if abs(v_delta) > 100000 then raise exception 'delta is too large' using errcode = '22023'; end if;
  if p_expires_on is not null and v_delta < 0 then
    raise exception 'an expiry date goes with stock received, not removed' using errcode = '22023';
  end if;
  if p_expires_on is not null and (p_expires_on < v_today - 365 or p_expires_on > v_today + 3650) then
    raise exception 'expiry date is out of range' using errcode = '22023';
  end if;

  select * into v_row from public.shop_products sp
  where sp.id = p_shop_product_id and sp.shop_id = v_shop for update;
  if not found then raise exception 'item not found in this shop' using errcode = 'P0002'; end if;
  if v_delta < 0 and not v_undo and v_row.stock + v_delta < 0 then
    raise exception 'only % in stock', trim_scale(greatest(v_row.stock, 0)) using errcode = '22023';
  end if;

  v_type := case when v_delta > 0 then 'receipt' else 'adjustment' end;
  v_prev := v_row.expires_on;

  insert into public.stock_movements (shop_id, shop_product_id, delta, type, note, created_by)
  values (v_shop, v_row.id, v_delta, v_type, v_note, v_uid)
  returning id into v_move;

  perform set_config('annachi.batch_mode',
    case when v_delta > 0 then 'receipt' when v_undo then 'undo' else 'remove' end, true);
  perform set_config('annachi.batch_expiry', coalesce(p_expires_on::text, ''), true);
  perform set_config('annachi.batch_move', v_move::text, true);
  update public.shop_products sp set stock = sp.stock + v_delta, updated_at = now()
   where sp.id = v_row.id returning * into v_row;
  perform set_config('annachi.batch_mode', '', true);
  perform set_config('annachi.batch_expiry', '', true);
  perform set_config('annachi.batch_move', '', true);

  select p.name into v_name from public.products p where p.id = v_row.product_id;
  return jsonb_build_object(
    'shop_product_id', v_row.id, 'name', v_name, 'stock', v_row.stock, 'delta', v_delta,
    'type', v_type, 'movement_id', v_move, 'expires_on', v_row.expires_on,
    'previous_expires_on', v_prev,
    'expiry_qty', v_row.expiry_qty, 'next_expires_on', v_row.next_expires_on, 'batches', true);
end;
$$;
revoke execute on function public.adjust_stock(uuid, numeric, text, date) from public, anon;
grant execute on function public.adjust_stock(uuid, numeric, text, date) to authenticated;

-- ---------------------------------------------------------------------------
-- set_expiry (same signature): edits the date the owner sees, i.e. EVERY batch with stock that
-- carries the earliest date (two deliveries with the same date are one line on the Stock screen).
-- No date on the item yet: the date goes on all of it, as before.
-- Same date as now = no change (an old app's Undo restores the date it saw before the receipt;
-- with batches that date is already back).
-- ---------------------------------------------------------------------------
create or replace function public.set_expiry(p_shop_product_id uuid, p_expires_on date)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_shop   uuid;
  v_row    public.shop_products%rowtype;
  v_name   text;
  v_today  date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  v_shop := private.my_shop_id();
  if v_shop is null then raise exception 'no shop for this owner' using errcode = '42501'; end if;
  if p_shop_product_id is null then raise exception 'p_shop_product_id is required' using errcode = '22023'; end if;
  if p_expires_on is not null and (p_expires_on < v_today - 365 or p_expires_on > v_today + 3650) then
    raise exception 'expiry date is out of range' using errcode = '22023';
  end if;
  select * into v_row from public.shop_products sp
  where sp.id = p_shop_product_id and sp.shop_id = v_shop for update;
  if not found then raise exception 'item not found in this shop' using errcode = 'P0002'; end if;
  if p_expires_on is not null and v_row.stock <= 0 then
    raise exception 'no stock to put a date on' using errcode = '22023';
  end if;

  if v_row.expires_on is distinct from p_expires_on then
    update public.stock_batches set expires_on = p_expires_on
     where shop_product_id = v_row.id and qty_remaining > 0
       and expires_on is not distinct from v_row.expires_on;
    perform set_config('annachi.batch_mode', 'expiry', true);
    update public.shop_products sp set stock = sp.stock, updated_at = now()
     where sp.id = v_row.id returning * into v_row;   -- re-derives the columns
    perform set_config('annachi.batch_mode', '', true);
  end if;

  select p.name into v_name from public.products p where p.id = v_row.product_id;
  return jsonb_build_object('shop_product_id', v_row.id, 'name', v_name, 'stock', v_row.stock,
    'expires_on', v_row.expires_on, 'expiry_qty', v_row.expiry_qty, 'next_expires_on', v_row.next_expires_on);
end;
$$;
revoke execute on function public.set_expiry(uuid, date) from public, anon;
grant execute on function public.set_expiry(uuid, date) to authenticated;

-- ---------------------------------------------------------------------------
-- Expiring list: same rows and keys as 0016 plus expired_qty / expiry_qty / next_expires_on.
-- ---------------------------------------------------------------------------
create or replace function private.expiring_items(p_shop uuid, p_days integer, p_limit integer)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'shop_product_id', x.id, 'sku', x.sku, 'name', x.name, 'brand', x.brand,
           'unit', x.unit, 'is_loose', x.is_loose, 'stock', x.stock,
           'expires_on', x.expires_on, 'days_left', x.days_left,
           'expiry_qty', x.expiry_qty, 'expired_qty', x.expired_qty, 'next_expires_on', x.next_expires_on)
         order by x.expires_on, x.name), '[]'::jsonb)
  from (
    select sp.id, p.sku, p.name, p.brand, p.is_loose,
           case when p.is_loose then p.unit else 'pcs' end as unit,
           sp.stock, sp.expires_on, sp.expiry_qty, sp.next_expires_on,
           sp.expires_on - (now() at time zone 'Asia/Kolkata')::date as days_left,
           (select coalesce(sum(b.qty_remaining), 0) from public.stock_batches b
             where b.shop_product_id = sp.id and b.qty_remaining > 0
               and b.expires_on < (now() at time zone 'Asia/Kolkata')::date) as expired_qty
    from public.shop_products sp
    join public.products p on p.id = sp.product_id
    where sp.shop_id = p_shop and sp.stock > 0 and sp.expires_on is not null
      and sp.expires_on <= (now() at time zone 'Asia/Kolkata')::date + p_days
    order by sp.expires_on, p.name
    limit greatest(p_limit, 0)
  ) x;
$$;
revoke execute on function private.expiring_items(uuid, integer, integer) from public, anon, authenticated;
