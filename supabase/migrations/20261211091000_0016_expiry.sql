-- 0016_expiry.sql: nearest expiry date per shop item (round 4). Idempotent.
--
--   shop_products.expires_on  nearest expiry of what is on the shelf; null = not tracked.
--   Trigger                   clears expires_on whenever stock drops to 0 or below (sales through
--                             close_bill included), so an empty shelf never "expires".
--   adjust_stock(id, delta, reason, expires_on)
--                             new 4-argument form. On a receipt with a date: expires_on becomes
--                             least(existing, new) when there was stock, else the new date.
--                             Also returns previous_expires_on (the date before the change).
--                             The 3-argument form from 0010 still works (no date) and calls it.
--   set_expiry(id, date)      owner sets / clears the date without a stock change.
--   get_expiring(p_days = 7)  items with stock > 0 that expire on or before today + p_days
--                             (already expired included), soonest first.
--   get_briefing              now also returns expiring_count and expiring (7 days, at most 8).
-- "Today" is the calendar day in Asia/Kolkata, as in get_briefing (0011).
-- Expiring item shape: { shop_product_id, sku, name, brand, unit, is_loose, stock, expires_on,
--                        days_left }   (days_left < 0 = expired, 0 = today)

alter table public.shop_products add column if not exists expires_on date;

create index if not exists shop_products_shop_expires_idx
  on public.shop_products (shop_id, expires_on)
  where expires_on is not null;

-- ---------------------------------------------------------------------------
-- Empty shelf: no expiry.
-- ---------------------------------------------------------------------------
create or replace function private.clear_expiry_when_empty()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.stock <= 0 then
    new.expires_on := null;
  end if;
  return new;
end;
$$;
revoke execute on function private.clear_expiry_when_empty() from public, anon, authenticated;

drop trigger if exists shop_products_clear_expiry on public.shop_products;
create trigger shop_products_clear_expiry
  before insert or update of stock, expires_on on public.shop_products
  for each row execute function private.clear_expiry_when_empty();

-- ---------------------------------------------------------------------------
-- Shared list builder (private: called by the security definer RPCs below).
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
           'expires_on', x.expires_on, 'days_left', x.days_left)
         order by x.expires_on, x.name), '[]'::jsonb)
  from (
    select sp.id, p.sku, p.name, p.brand, p.is_loose,
           case when p.is_loose then p.unit else 'pcs' end as unit,
           sp.stock, sp.expires_on,
           sp.expires_on - (now() at time zone 'Asia/Kolkata')::date as days_left
    from public.shop_products sp
    join public.products p on p.id = sp.product_id
    where sp.shop_id = p_shop
      and sp.stock > 0
      and sp.expires_on is not null
      and sp.expires_on <= (now() at time zone 'Asia/Kolkata')::date + p_days
    order by sp.expires_on, p.name
    limit greatest(p_limit, 0)
  ) x;
$$;
revoke execute on function private.expiring_items(uuid, integer, integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- adjust_stock with an expiry date (4 arguments, no default, so the 3-argument call stays
-- unambiguous for Postgres and PostgREST).
-- ---------------------------------------------------------------------------
create or replace function public.adjust_stock(
  p_shop_product_id uuid,
  p_delta numeric,
  p_reason text,
  p_expires_on date
)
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
  v_exp    date;
  v_prev   date;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not private.is_owner() then
    raise exception 'owner only' using errcode = '42501';
  end if;
  v_shop := private.my_shop_id();
  if v_shop is null then
    raise exception 'no shop for this owner' using errcode = '42501';
  end if;

  if p_shop_product_id is null then
    raise exception 'p_shop_product_id is required' using errcode = '22023';
  end if;
  v_delta := round(coalesce(p_delta, 0), 3);
  if v_delta = 0 then
    raise exception 'delta must not be zero' using errcode = '22023';
  end if;
  if abs(v_delta) > 100000 then
    raise exception 'delta is too large' using errcode = '22023';
  end if;
  if p_expires_on is not null and v_delta < 0 then
    raise exception 'an expiry date goes with stock received, not removed' using errcode = '22023';
  end if;
  if p_expires_on is not null and (p_expires_on < v_today - 365 or p_expires_on > v_today + 3650) then
    raise exception 'expiry date is out of range' using errcode = '22023';
  end if;

  select * into v_row from public.shop_products sp
  where sp.id = p_shop_product_id and sp.shop_id = v_shop
  for update;
  if not found then
    raise exception 'item not found in this shop' using errcode = 'P0002';
  end if;

  if v_delta < 0 and v_row.stock + v_delta < 0 then
    raise exception 'only % in stock', trim_scale(greatest(v_row.stock, 0)) using errcode = '22023';
  end if;

  v_type := case when v_delta > 0 then 'receipt' else 'adjustment' end;

  v_prev := v_row.expires_on;
  -- Nearest expiry of what will be on the shelf. No date given: keep the one there is.
  v_exp := case
    when p_expires_on is null then v_row.expires_on
    when v_row.stock > 0 then least(coalesce(v_row.expires_on, p_expires_on), p_expires_on)
    else p_expires_on
  end;

  insert into public.stock_movements (shop_id, shop_product_id, delta, type, note, created_by)
  values (v_shop, v_row.id, v_delta, v_type, v_note, v_uid)
  returning id into v_move;

  -- The trigger clears expires_on when the new stock is 0 or less.
  update public.shop_products sp
     set stock = sp.stock + v_delta, expires_on = v_exp, updated_at = now()
   where sp.id = v_row.id
  returning * into v_row;

  select p.name into v_name from public.products p where p.id = v_row.product_id;

  return jsonb_build_object(
    'shop_product_id', v_row.id,
    'name', v_name,
    'stock', v_row.stock,
    'delta', v_delta,
    'type', v_type,
    'movement_id', v_move,
    'expires_on', v_row.expires_on,
    -- What the shelf said before, so the app's Undo of a dated receipt can put it back (set_expiry).
    'previous_expires_on', v_prev);
end;
$$;

revoke execute on function public.adjust_stock(uuid, numeric, text, date) from public, anon;
grant execute on function public.adjust_stock(uuid, numeric, text, date) to authenticated;

-- The 0010 signature, kept for existing callers (voice function): same behaviour, no date. The
-- caller's identity carries through (auth.uid() reads the request's JWT claims).
create or replace function public.adjust_stock(
  p_shop_product_id uuid,
  p_delta numeric,
  p_reason text
)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select public.adjust_stock(p_shop_product_id, p_delta, p_reason, null::date);
$$;

revoke execute on function public.adjust_stock(uuid, numeric, text) from public, anon;
grant execute on function public.adjust_stock(uuid, numeric, text) to authenticated;

-- ---------------------------------------------------------------------------
-- set_expiry: correct the date on the shelf (null clears it). Only for items in stock.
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
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not private.is_owner() then
    raise exception 'owner only' using errcode = '42501';
  end if;
  v_shop := private.my_shop_id();
  if v_shop is null then
    raise exception 'no shop for this owner' using errcode = '42501';
  end if;
  if p_shop_product_id is null then
    raise exception 'p_shop_product_id is required' using errcode = '22023';
  end if;
  if p_expires_on is not null and (p_expires_on < v_today - 365 or p_expires_on > v_today + 3650) then
    raise exception 'expiry date is out of range' using errcode = '22023';
  end if;

  select * into v_row from public.shop_products sp
  where sp.id = p_shop_product_id and sp.shop_id = v_shop
  for update;
  if not found then
    raise exception 'item not found in this shop' using errcode = 'P0002';
  end if;
  if p_expires_on is not null and v_row.stock <= 0 then
    raise exception 'no stock to put a date on' using errcode = '22023';
  end if;

  update public.shop_products sp
     set expires_on = p_expires_on, updated_at = now()
   where sp.id = v_row.id
  returning * into v_row;

  select p.name into v_name from public.products p where p.id = v_row.product_id;
  return jsonb_build_object(
    'shop_product_id', v_row.id,
    'name', v_name,
    'stock', v_row.stock,
    'expires_on', v_row.expires_on);
end;
$$;

revoke execute on function public.set_expiry(uuid, date) from public, anon;
grant execute on function public.set_expiry(uuid, date) to authenticated;

-- ---------------------------------------------------------------------------
-- get_expiring(p_days = 7) -> jsonb array (at most 200 items)
-- ---------------------------------------------------------------------------
create or replace function public.get_expiring(p_days integer default 7)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_shop  uuid;
  v_days  integer := coalesce(p_days, 7);
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not private.is_owner() then
    raise exception 'owner only' using errcode = '42501';
  end if;
  v_shop := private.my_shop_id();
  if v_shop is null then
    raise exception 'no shop for this owner' using errcode = '42501';
  end if;
  if v_days < 0 or v_days > 365 then
    raise exception 'p_days must be between 0 and 365' using errcode = '22023';
  end if;
  return private.expiring_items(v_shop, v_days, 200);
end;
$$;

revoke execute on function public.get_expiring(integer) from public, anon;
grant execute on function public.get_expiring(integer) to authenticated;

-- ---------------------------------------------------------------------------
-- get_briefing: 0011's function plus expiring_count / expiring. Everything else is unchanged.
-- ---------------------------------------------------------------------------
create or replace function public.get_briefing(p_shop_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid        uuid := (select auth.uid());
  v_shop       uuid;
  v_today      date := (now() at time zone 'Asia/Kolkata')::date;
  v_from       timestamptz;
  v_to         timestamptz;
  v_yesterday  jsonb;
  v_out_n      integer;
  v_low_n      integer;
  v_out        jsonb;
  v_low        jsonb;
  v_pending    integer;
  v_ready      integer;
  v_festivals  jsonb;
  v_exp_n      integer;
  v_expiring   jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not private.is_owner() then
    raise exception 'owner only' using errcode = '42501';
  end if;
  v_shop := private.my_shop_id();
  if v_shop is null or p_shop_id is null or p_shop_id <> v_shop then
    raise exception 'not your shop' using errcode = '42501';
  end if;

  -- Yesterday, midnight to midnight in IST.
  v_from := ((v_today - 1)::timestamp at time zone 'Asia/Kolkata');
  v_to   := (v_today::timestamp at time zone 'Asia/Kolkata');

  select jsonb_build_object(
           'date', v_today - 1,
           'total_paise', coalesce(sum(b.total_paise), 0),
           'bill_count', count(*))
    into v_yesterday
  from public.bills b
  where b.shop_id = v_shop and b.created_at >= v_from and b.created_at < v_to;

  -- Out of stock and low stock, most-sold first.
  with demand as (
    select h.product_id, sum(h.qty) as q
    from public.sales_history h
    where h.shop_id = v_shop and h.day >= v_today - 28
    group by h.product_id
  ),
  short as (
    select sp.id, p.sku, p.name, p.is_loose,
           case when p.is_loose then p.unit else 'pcs' end as unit,
           sp.stock, sp.reorder_level, coalesce(d.q, 0) as demand
    from public.shop_products sp
    join public.products p on p.id = sp.product_id
    left join demand d on d.product_id = sp.product_id
    where sp.shop_id = v_shop and sp.stock <= sp.reorder_level
  )
  select
    (select count(*) from short s where s.stock <= 0),
    (select count(*) from short s where s.stock > 0),
    coalesce((
      select jsonb_agg(jsonb_build_object(
               'shop_product_id', x.id, 'sku', x.sku, 'name', x.name, 'unit', x.unit,
               'is_loose', x.is_loose, 'stock', x.stock, 'reorder_level', x.reorder_level)
             order by x.demand desc, x.name)
      from (select * from short s where s.stock <= 0 order by s.demand desc, s.name limit 8) x
    ), '[]'::jsonb),
    coalesce((
      select jsonb_agg(jsonb_build_object(
               'shop_product_id', x.id, 'sku', x.sku, 'name', x.name, 'unit', x.unit,
               'is_loose', x.is_loose, 'stock', x.stock, 'reorder_level', x.reorder_level)
             order by x.demand desc, x.name)
      from (select * from short s where s.stock > 0 order by s.demand desc, s.name limit 8) x
    ), '[]'::jsonb)
  into v_out_n, v_low_n, v_out, v_low;

  select count(*) filter (where o.status = 'placed'),
         count(*) filter (where o.status = 'ready')
    into v_pending, v_ready
  from public.customer_orders o
  where o.shop_id = v_shop and o.status in ('placed', 'ready');

  -- Festivals in the next 45 days, each with the products to stock up on.
  select coalesce(jsonb_agg(f.obj order by f.festival_date, f.name), '[]'::jsonb)
    into v_festivals
  from (
    select fe.festival_date, fe.name,
           jsonb_build_object(
             'name', fe.name,
             'name_ta', fe.name_ta,
             'name_hi', fe.name_hi,
             'date', fe.festival_date,
             'days_away', fe.festival_date - v_today,
             'last_year_from', w.ws,
             'last_year_to', w.we,
             'items', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'shop_product_id', a.shop_product_id, 'sku', a.sku, 'name', a.name,
                        'unit', a.unit, 'is_loose', a.is_loose,
                        'uplift', round(a.uplift, 2),
                        'last_year_qty', a.win_qty,
                        'normal_fortnight_qty', a.base_qty,
                        'expected_need', a.win_qty,
                        'stock', a.stock)
                      order by a.uplift_step desc, a.cover, a.name)
               from (
                 select sp.id as shop_product_id, p.sku, p.name, p.is_loose,
                        case when p.is_loose then p.unit else 'pcs' end as unit,
                        sp.stock, s.win_qty, s.base_qty,
                        (s.win_qty / w.win_days) / nullif(s.base_qty / 14.0, 0) as uplift,
                        round((s.win_qty / w.win_days) / nullif(s.base_qty / 14.0, 0) * 2) as uplift_step,
                        sp.stock / nullif(s.win_qty, 0) as cover
                 from (
                   select h.product_id,
                          coalesce(sum(h.qty) filter (where h.day between w.ws and w.we), 0) as win_qty,
                          coalesce(sum(h.qty) filter (where h.day between w.ws - 28 and w.ws - 15), 0) as base_qty
                   from public.sales_history h
                   where h.shop_id = v_shop and h.day between w.ws - 28 and w.we
                   group by h.product_id
                 ) s
                 join public.shop_products sp on sp.shop_id = v_shop and sp.product_id = s.product_id
                 join public.products p on p.id = sp.product_id
                 where s.base_qty > 0
                   and s.win_qty > 0
                   and (s.win_qty / w.win_days) / nullif(s.base_qty / 14.0, 0) >= 2
                   and sp.stock < s.win_qty
                 order by uplift_step desc, cover, p.name
                 limit 5
               ) a
             ), '[]'::jsonb)
           ) as obj
    from public.festivals fe
    cross join lateral (
      select ((fe.festival_date - interval '1 year')::date - fe.days_before) as ws,
             ((fe.festival_date - interval '1 year')::date + fe.days_after)  as we,
             (fe.days_before + fe.days_after + 1)::numeric                    as win_days
    ) w
    where fe.festival_date between v_today and v_today + 45
  ) f;

  -- Expiring in the next 7 days (or already past), soonest first (0016).
  select count(*) into v_exp_n
  from public.shop_products sp
  where sp.shop_id = v_shop and sp.stock > 0 and sp.expires_on is not null
    and sp.expires_on <= v_today + 7;
  v_expiring := private.expiring_items(v_shop, 7, 8);

  return jsonb_build_object(
    'shop_id', v_shop,
    'generated_at', now(),
    'today', v_today,
    'yesterday', v_yesterday,
    'out_of_stock_count', v_out_n,
    'out_of_stock', v_out,
    'low_stock_count', v_low_n,
    'low_stock', v_low,
    'pending_orders', v_pending,
    'ready_orders', v_ready,
    'festivals', v_festivals,
    'expiring_count', v_exp_n,
    'expiring', v_expiring);
end;
$$;

revoke execute on function public.get_briefing(uuid) from public, anon;
grant execute on function public.get_briefing(uuid) to authenticated;
