-- 0007_order_fns.sql: place_order (customer takeaway orders, F2). Idempotent.
-- Stock is validated here but NOT decremented: stock moves at close_bill.
-- Code uniqueness among ACTIVE orders is enforced by customer_orders_active_code_key (0001).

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
  select v_order_id, l.shop_product_id, pr.name, l.qty, pr.unit, sp.price_paise,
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

revoke execute on function public.place_order(uuid, jsonb) from public, anon;
grant execute on function public.place_order(uuid, jsonb) to authenticated;
