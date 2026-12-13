-- 0009_line_units.sql: receipt / order line units (round 3 audit 3.5). Idempotent.
--
-- close_bill and place_order used to snapshot products.unit on each line. For pack goods that is
-- the pack's measure ("g" for Surf Excel 500 g), so the receipt read "1 g · ₹58 / g". A line of a
-- pack good is a count of packs: snapshot 'pcs' for pack goods and the selling unit (kg / l) for
-- loose goods, exactly what the open bill already shows (src/lib/lineQty.ts lineUnit).
--
-- Both functions are otherwise unchanged from 0006 / 0007 (same signatures, grants re-stated).
-- Existing rows are corrected too, so old receipts and orders picked up after this migration
-- read correctly.

create or replace function public.close_bill(
  p_client_bill_id uuid,
  p_bill_no int,
  p_lines jsonb,
  p_order_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_shop    uuid;
  v_bill    public.bills%rowtype;
  v_ids     uuid[];
  v_priced  jsonb;
  v_total   bigint;
  v_order   public.customer_orders%rowtype;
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

  if p_client_bill_id is null then
    raise exception 'p_client_bill_id is required' using errcode = '22023';
  end if;

  -- Serialize concurrent submits of the same client_bill_id (double tap / retry race). The loser
  -- waits, then sees the winner's bill and returns it with created = false. The UNIQUE constraint
  -- on client_bill_id stays as the backstop.
  perform pg_advisory_xact_lock(hashtextextended('close_bill:' || p_client_bill_id::text, 0));

  select * into v_bill from public.bills b where b.client_bill_id = p_client_bill_id;
  if found then
    if v_bill.shop_id <> v_shop then
      raise exception 'client_bill_id belongs to another shop' using errcode = '42501';
    end if;
    return jsonb_build_object(
      'bill_id', v_bill.id,
      'shop_id', v_bill.shop_id,
      'bill_no', v_bill.bill_no,
      'total_paise', v_bill.total_paise,
      'lines', coalesce((
        select jsonb_agg(jsonb_build_object(
          'shop_product_id', bi.shop_product_id, 'name', bi.name, 'qty', bi.qty, 'unit', bi.unit,
          'rate_paise', bi.rate_paise, 'amount_paise', bi.amount_paise) order by bi.id)
        from public.bill_items bi where bi.bill_id = v_bill.id), '[]'::jsonb),
      'created_at', v_bill.created_at,
      'created', false);
  end if;

  if p_bill_no is null or p_bill_no < 1 or p_bill_no > 5 then
    raise exception 'bill_no must be 1..5' using errcode = '22023';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'lines must be a non-empty array' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_lines) e
    where jsonb_typeof(e) <> 'object'
       or jsonb_typeof(e -> 'qty') <> 'number'
       or jsonb_typeof(e -> 'shop_product_id') <> 'string'
       or round((e ->> 'qty')::numeric, 3) <= 0
  ) then
    raise exception 'every line needs shop_product_id and qty > 0' using errcode = '22023';
  end if;

  select array_agg(distinct (e ->> 'shop_product_id')::uuid) into v_ids
  from jsonb_array_elements(p_lines) e;

  -- Lock the stock rows in a stable order (id) so concurrent closes cannot deadlock.
  perform 1 from public.shop_products sp
  where sp.id = any (v_ids) and sp.shop_id = v_shop
  order by sp.id
  for update;

  -- Re-price from the DB. Client prices are ignored entirely.
  select jsonb_agg(jsonb_build_object(
           'shop_product_id', x.spid, 'name', x.name, 'qty', x.qty, 'unit', x.unit,
           'rate_paise', x.rate, 'amount_paise', x.amount) order by x.ord),
         sum(x.amount)
    into v_priced, v_total
  from (
    select t.ord, t.spid, p.name, t.qty,
           case when p.is_loose then p.unit else 'pcs' end as unit,
           sp.price_paise as rate,
           round(t.qty * sp.price_paise)::bigint as amount
    from (
      select e.ord, (e.v ->> 'shop_product_id')::uuid as spid, round((e.v ->> 'qty')::numeric, 3) as qty
      from jsonb_array_elements(p_lines) with ordinality as e(v, ord)
    ) t
    join public.shop_products sp on sp.id = t.spid and sp.shop_id = v_shop
    join public.products p on p.id = sp.product_id
  ) x;

  if v_priced is null or jsonb_array_length(v_priced) <> jsonb_array_length(p_lines) then
    raise exception 'unknown product for this shop' using errcode = '42501';
  end if;
  if v_total > 2147483647 then
    raise exception 'bill total out of range' using errcode = '22003';
  end if;

  if p_order_id is not null then
    select * into v_order from public.customer_orders o
    where o.id = p_order_id and o.shop_id = v_shop for update;
    if not found then
      raise exception 'order not found for this shop' using errcode = 'P0002';
    end if;
    if v_order.status not in ('placed', 'ready') then
      raise exception 'order is %', v_order.status using errcode = '22023';
    end if;
  end if;

  insert into public.bills (shop_id, client_bill_id, bill_no, status, total_paise, order_id, created_by)
  values (v_shop, p_client_bill_id, p_bill_no, 'closed', v_total, p_order_id, v_uid)
  returning * into v_bill;

  insert into public.bill_items (bill_id, shop_product_id, name, qty, unit, rate_paise, amount_paise)
  select v_bill.id, r.shop_product_id, r.name, r.qty, r.unit, r.rate_paise, r.amount_paise
  from jsonb_to_recordset(v_priced) as r(
    shop_product_id uuid, name text, qty numeric, unit text, rate_paise int, amount_paise int);

  insert into public.stock_movements (shop_id, shop_product_id, delta, type, bill_id, created_by)
  select v_shop, r.shop_product_id, -r.qty, 'sale', v_bill.id, v_uid
  from jsonb_to_recordset(v_priced) as r(shop_product_id uuid, qty numeric);

  update public.shop_products sp
     set stock = sp.stock - s.q, updated_at = now()
  from (
    select r.shop_product_id as spid, sum(r.qty) as q
    from jsonb_to_recordset(v_priced) as r(shop_product_id uuid, qty numeric)
    group by r.shop_product_id
  ) s
  where sp.id = s.spid;

  if p_order_id is not null then
    update public.customer_orders set status = 'completed', completed_at = now()
    where id = p_order_id;
  end if;

  return jsonb_build_object(
    'bill_id', v_bill.id,
    'shop_id', v_bill.shop_id,
    'bill_no', v_bill.bill_no,
    'total_paise', v_bill.total_paise,
    'lines', v_priced,
    'created_at', v_bill.created_at,
    'created', true);
end;
$$;


create or replace function public.place_order(p_shop_id uuid, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := (select auth.uid());
  v_role      text;
  v_line      record;
  v_order_id  uuid;
  v_code      text;
  v_total     bigint := 0;
  v_attempts  int := 0;
begin
  -- Caller must be a signed-in customer.
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '28000';
  end if;
  select p.role into v_role from public.profiles p where p.user_id = v_uid;
  if v_role is distinct from 'customer' then
    raise exception 'Only customers can place orders' using errcode = '42501';
  end if;

  if p_shop_id is null or not exists (select 1 from public.shops s where s.id = p_shop_id) then
    raise exception 'Shop not found' using errcode = 'P0002';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Order has no items' using errcode = '22023';
  end if;

  -- Aggregate duplicate lines; validate shape.
  create temporary table if not exists pg_temp.place_order_lines (
    shop_product_id uuid primary key, qty numeric(12, 3) not null
  ) on commit drop;
  truncate pg_temp.place_order_lines;

  begin
    insert into pg_temp.place_order_lines (shop_product_id, qty)
    select (e ->> 'shop_product_id')::uuid, sum((e ->> 'qty')::numeric)
    from jsonb_array_elements(p_items) e
    group by 1;
  exception when others then
    raise exception 'Invalid items' using errcode = '22023';
  end;

  if exists (select 1 from pg_temp.place_order_lines l where l.qty <= 0) then
    raise exception 'Quantity must be greater than zero' using errcode = '22023';
  end if;

  -- Lock shop_products rows in stable (id) order, check membership + stock, re-price.
  for v_line in
    select l.shop_product_id, l.qty, sp.id as sp_id, sp.shop_id, sp.stock, sp.price_paise,
           pr.name, pr.unit
    from pg_temp.place_order_lines l
    left join public.shop_products sp on sp.id = l.shop_product_id
    left join public.products pr on pr.id = sp.product_id
    order by l.shop_product_id
  loop
    if v_line.sp_id is null or v_line.shop_id <> p_shop_id then
      raise exception 'Item does not belong to this shop' using errcode = '22023';
    end if;
  end loop;

  perform 1 from public.shop_products sp
   where sp.id in (select shop_product_id from pg_temp.place_order_lines)
   order by sp.id
   for share of sp;

  for v_line in
    select l.shop_product_id, l.qty, sp.stock, sp.price_paise, pr.name, pr.unit
    from pg_temp.place_order_lines l
    join public.shop_products sp on sp.id = l.shop_product_id
    join public.products pr on pr.id = sp.product_id
    order by l.shop_product_id
  loop
    if v_line.stock < v_line.qty then
      raise exception 'Not enough stock for %', v_line.name using errcode = '22023';
    end if;
    v_total := v_total + round(v_line.qty * v_line.price_paise)::bigint;
  end loop;

  -- Race-safe 4-digit code: the partial unique index arbitrates; retry on collision.
  loop
    v_attempts := v_attempts + 1;
    if v_attempts > 60 then
      raise exception 'Could not allocate an order code, try again' using errcode = '55P03';
    end if;
    v_code := lpad((floor(random() * 10000))::int::text, 4, '0');
    begin
      insert into public.customer_orders (shop_id, customer_id, order_code, status, total_paise)
      values (p_shop_id, v_uid, v_code, 'placed', v_total)
      returning id into v_order_id;
      exit;
    exception when unique_violation then
      null;
    end;
  end loop;

  insert into public.customer_order_items
    (order_id, shop_product_id, name, qty, unit, rate_paise, amount_paise)
  select v_order_id, l.shop_product_id, pr.name, l.qty,
         case when pr.is_loose then pr.unit else 'pcs' end, sp.price_paise,
         round(l.qty * sp.price_paise)::int
  from pg_temp.place_order_lines l
  join public.shop_products sp on sp.id = l.shop_product_id
  join public.products pr on pr.id = sp.product_id;

  return jsonb_build_object(
    'order_id', v_order_id,
    'order_code', v_code,
    'total_paise', v_total,
    'status', 'placed'
  );
end;
$$;


revoke execute on function public.close_bill(uuid, int, jsonb, uuid) from public, anon;
grant execute on function public.close_bill(uuid, int, jsonb, uuid) to authenticated;
revoke execute on function public.place_order(uuid, jsonb) from public, anon;
grant execute on function public.place_order(uuid, jsonb) to authenticated;

-- Backfill lines written before this migration (pack goods only; loose goods were already right).
update public.bill_items bi
   set unit = 'pcs'
  from public.shop_products sp
  join public.products p on p.id = sp.product_id
 where sp.id = bi.shop_product_id and not p.is_loose and bi.unit <> 'pcs';

update public.customer_order_items oi
   set unit = 'pcs'
  from public.shop_products sp
  join public.products p on p.id = sp.product_id
 where sp.id = oi.shop_product_id and not p.is_loose and oi.unit <> 'pcs';
