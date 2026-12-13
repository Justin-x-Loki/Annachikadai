-- 0011_briefing.sql: morning briefing + festival demand warning (round 3, F6 / F7). Idempotent.
--
--   sales_history  one row per shop, product and day: units sold. Filled by the seed with
--                  SIMULATED demo data (supabase/seed/history.ts); the app labels it as such.
--   festivals      small reference table. window = festival_date - days_before .. + days_after.
--   get_briefing   owner-only, read-only RPC that returns everything the briefing card needs.
--
-- "Today" and "yesterday" are calendar days in Asia/Kolkata (the shops are in Chennai).

-- ---------------------------------------------------------------------------
-- Daily sales per product
-- ---------------------------------------------------------------------------
create table if not exists public.sales_history (
  shop_id     uuid not null references public.shops (id) on delete cascade,
  product_id  uuid not null references public.products (id) on delete cascade,
  day         date not null,
  qty         numeric(12, 3) not null,
  constraint sales_history_pkey primary key (shop_id, product_id, day),
  constraint sales_history_qty_check check (qty >= 0)
);
create index if not exists sales_history_shop_day_idx on public.sales_history (shop_id, day);
create index if not exists sales_history_product_id_idx on public.sales_history (product_id);

-- ---------------------------------------------------------------------------
-- Festivals
-- ---------------------------------------------------------------------------
create table if not exists public.festivals (
  id             uuid primary key default private.uuid_v7(),
  name           text not null,
  name_ta        text,
  name_hi        text,
  festival_date  date not null,
  -- People shop in the days before; a couple of days after still count.
  days_before    smallint not null default 4,
  days_after     smallint not null default 2,
  constraint festivals_name_date_key unique (name, festival_date),
  constraint festivals_window_check check (days_before between 0 and 30 and days_after between 0 and 30)
);

insert into public.festivals (name, name_ta, name_hi, festival_date, days_before, days_after)
values ('Pongal', 'பொங்கல்', 'पोंगल', date '2027-01-14', 4, 2)
on conflict (name, festival_date) do nothing;

-- ---------------------------------------------------------------------------
-- Access: owners read their own shop's history; everyone signed in may read the festival list.
-- Writes: service role only (the seed). Same pattern as 0001 / 0003.
-- ---------------------------------------------------------------------------
alter table public.sales_history enable row level security;
alter table public.festivals     enable row level security;

revoke all on table public.sales_history, public.festivals from anon, authenticated;
grant select on public.sales_history, public.festivals to authenticated;
grant all on table public.sales_history, public.festivals to service_role;

drop policy if exists sales_history_select on public.sales_history;
create policy sales_history_select on public.sales_history for select to authenticated
  using (shop_id = (select private.my_shop_id()));

drop policy if exists festivals_select on public.festivals;
create policy festivals_select on public.festivals for select to authenticated
  using (true);

-- ---------------------------------------------------------------------------
-- get_briefing(p_shop_id) -> jsonb
--
-- {
--   shop_id, generated_at, today,
--   yesterday:          { date, total_paise, bill_count },        -- closed bills of yesterday
--   out_of_stock_count, out_of_stock: [ { shop_product_id, sku, name, unit, is_loose, stock, reorder_level } ],
--   low_stock_count,    low_stock:    [ same shape ],              -- 0 < stock <= reorder_level
--   pending_orders,     ready_orders,                              -- customer orders: placed / ready
--   festivals: [ { name, name_ta, name_hi, date, days_away, last_year_from, last_year_to,
--                  items: [ { shop_product_id, sku, name, unit, is_loose, uplift,
--                             last_year_qty, normal_fortnight_qty, expected_need, stock } ] } ]
-- }
--
-- Stock lists carry at most 8 items each, the ones that sold most in the last 28 days first;
-- the counts are the full numbers.
-- Festivals: those in the next 45 days. For each, last year's same window is compared, per
-- product, with a normal fortnight (the 14 days that end 15 days before that window). A product
-- is flagged when it sold at least 2x its normal daily rate in the window AND the shop's current
-- stock is below what sold in that window last year (expected_need). At most 5 items, strongest
-- uplift first, then the emptiest shelf.
-- `unit` is the selling unit: kg / l for loose goods, 'pcs' for packs (as on bill lines, 0009).
-- Errcodes: 28000 not signed in, 42501 not an owner / not this owner's shop.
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
    'festivals', v_festivals);
end;
$$;

revoke execute on function public.get_briefing(uuid) from public, anon;
grant execute on function public.get_briefing(uuid) to authenticated;
