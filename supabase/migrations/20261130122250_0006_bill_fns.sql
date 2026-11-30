-- 0006_bill_fns.sql: close_bill + mark_bill_paid RPCs (task 2C). Idempotent: create or replace,
-- revoke/grant re-runnable. No schema changes needed: 0001 already has bills.client_bill_id UNIQUE,
-- bill_no 1..5 check, bills_paid_check, and the FK indexes these functions use.
--
-- Stock policy: a counter sale NEVER blocks on stock ("sale never stops", PRD). close_bill may drive
-- shop_products.stock negative; the ledger (stock_movements) records the true delta and the owner
-- reconciles with a receipt/adjustment later.
-- Errcodes: 28000 not signed in, 42501 not an owner / foreign shop, 22023 bad input,
-- P0002 not found, 22003 total out of range.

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
    select t.ord, t.spid, p.name, t.qty, p.unit, sp.price_paise as rate,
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

create or replace function public.mark_bill_paid(p_bill_id uuid, p_mode text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_shop  uuid;
  v_bill  public.bills%rowtype;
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
  if p_mode is null or p_mode not in ('upi', 'cash', 'credit') then
    raise exception 'mode must be upi, cash or credit' using errcode = '22023';
  end if;

  select * into v_bill from public.bills b
  where b.id = p_bill_id and b.shop_id = v_shop for update;
  if not found then
    raise exception 'bill not found' using errcode = 'P0002';
  end if;

  if v_bill.status = 'paid' then
    if v_bill.payment_mode = p_mode then
      return jsonb_build_object('bill_id', v_bill.id, 'status', 'paid',
        'payment_mode', v_bill.payment_mode, 'paid_at', v_bill.paid_at);
    end if;
    raise exception 'bill already paid with %', v_bill.payment_mode using errcode = '22023';
  end if;

  update public.bills set status = 'paid', payment_mode = p_mode, paid_at = now()
  where id = v_bill.id
  returning * into v_bill;

  return jsonb_build_object('bill_id', v_bill.id, 'status', 'paid',
    'payment_mode', v_bill.payment_mode, 'paid_at', v_bill.paid_at);
end;
$$;

revoke execute on function public.close_bill(uuid, int, jsonb, uuid) from public, anon;
revoke execute on function public.mark_bill_paid(uuid, text) from public, anon;
grant execute on function public.close_bill(uuid, int, jsonb, uuid) to authenticated;
grant execute on function public.mark_bill_paid(uuid, text) to authenticated;
