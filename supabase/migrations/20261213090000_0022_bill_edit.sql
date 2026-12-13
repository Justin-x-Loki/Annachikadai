-- 0022_bill_edit.sql: the owner edits or deletes a closed bill from the Bills tab. Additive, idempotent.
-- close_bill and mark_bill_paid are NOT edited.
--
-- delete_bill(p_bill_id)
--   The bill and its lines are deleted and their stock goes back on the shelf. The bill's 'sale'
--   movements go too (stock_movements.bill_id cascades), so the ledger still adds up to stock.
--
-- edit_bill(p_bill_id, p_lines, p_payment_mode)
--   p_lines replaces the bill's lines: [{shop_product_id, qty}], qty > 0. Lines for the same item
--   are merged into one. An item already on the bill keeps the name and rate it was sold at; a new
--   item gets the shop's price today. Stock moves by the difference, and the bill's sale movements
--   are rewritten to match (stamped with the bill's own time, so day-by-day sales stay right).
--   p_payment_mode 'cash' | 'upi' | 'credit' marks the bill paid (an earlier paid_at is kept);
--   null leaves it unpaid.
--
-- Stock that comes back (a deleted bill, a lower quantity) goes on the shelf as an undated batch:
-- which delivery a sale came from is not recorded (0021).
-- Lock order is the same as close_bill's: the bill row, then the items' stock rows by id.

create or replace function public.delete_bill(p_bill_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_shop  uuid;
  v_bill  public.bills%rowtype;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  v_shop := private.my_shop_id();
  if v_shop is null then raise exception 'no shop for this owner' using errcode = '42501'; end if;
  if p_bill_id is null then raise exception 'p_bill_id is required' using errcode = '22023'; end if;

  select * into v_bill from public.bills b
  where b.id = p_bill_id and b.shop_id = v_shop for update;
  if not found then raise exception 'bill not found' using errcode = 'P0002'; end if;

  perform 1 from public.shop_products sp
  where sp.id in (select bi.shop_product_id from public.bill_items bi where bi.bill_id = v_bill.id)
  order by sp.id
  for update;

  update public.shop_products sp
     set stock = sp.stock + s.q, updated_at = now()
  from (
    select bi.shop_product_id as spid, sum(bi.qty) as q
    from public.bill_items bi where bi.bill_id = v_bill.id
    group by bi.shop_product_id
  ) s
  where sp.id = s.spid;

  delete from public.bills where id = v_bill.id;   -- cascades bill_items and the sale movements

  return jsonb_build_object(
    'bill_id', v_bill.id, 'invoice_no', v_bill.invoice_no, 'total_paise', v_bill.total_paise,
    'deleted', true);
end;
$$;
revoke execute on function public.delete_bill(uuid) from public, anon;
grant execute on function public.delete_bill(uuid) to authenticated;

create or replace function public.edit_bill(p_bill_id uuid, p_lines jsonb, p_payment_mode text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_shop    uuid;
  v_bill    public.bills%rowtype;
  v_items   integer;
  v_priced  jsonb;
  v_total   bigint;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  v_shop := private.my_shop_id();
  if v_shop is null then raise exception 'no shop for this owner' using errcode = '42501'; end if;
  if p_bill_id is null then raise exception 'p_bill_id is required' using errcode = '22023'; end if;
  if p_payment_mode is not null and p_payment_mode not in ('upi', 'cash', 'credit') then
    raise exception 'mode must be upi, cash or credit' using errcode = '22023';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'a bill needs at least one item; delete the bill instead' using errcode = '22023';
  end if;
  if jsonb_array_length(p_lines) > 200 then
    raise exception 'too many lines' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_lines) e
    where jsonb_typeof(e) <> 'object'
       or jsonb_typeof(e -> 'qty') <> 'number'
       or jsonb_typeof(e -> 'shop_product_id') <> 'string'
       or round((e ->> 'qty')::numeric, 3) <= 0
       or (e ->> 'qty')::numeric > 100000
  ) then
    raise exception 'every line needs shop_product_id and qty > 0' using errcode = '22023';
  end if;

  select * into v_bill from public.bills b
  where b.id = p_bill_id and b.shop_id = v_shop for update;
  if not found then raise exception 'bill not found' using errcode = 'P0002'; end if;

  -- Lock every item the edit touches (old lines and new) in id order, as close_bill does.
  perform 1 from public.shop_products sp
  where sp.shop_id = v_shop
    and (sp.id in (select bi.shop_product_id from public.bill_items bi where bi.bill_id = v_bill.id)
         or sp.id in (select (e ->> 'shop_product_id')::uuid from jsonb_array_elements(p_lines) e))
  order by sp.id
  for update;

  select count(distinct (e ->> 'shop_product_id')::uuid) into v_items
  from jsonb_array_elements(p_lines) e;

  select jsonb_agg(jsonb_build_object(
           'shop_product_id', x.spid, 'name', x.name, 'qty', x.qty, 'unit', x.unit,
           'rate_paise', x.rate, 'amount_paise', x.amount) order by x.ord),
         sum(x.amount)
    into v_priced, v_total
  from (
    select t.spid, min(t.ord) as ord, sum(t.qty) as qty,
           coalesce(old.name, p.name) as name,
           coalesce(old.unit, case when p.is_loose then p.unit else 'pcs' end) as unit,
           coalesce(old.rate, sp.price_paise) as rate,
           round(sum(t.qty) * coalesce(old.rate, sp.price_paise))::bigint as amount
    from (
      select e.ord, (e.v ->> 'shop_product_id')::uuid as spid, round((e.v ->> 'qty')::numeric, 3) as qty
      from jsonb_array_elements(p_lines) with ordinality as e(v, ord)
    ) t
    join public.shop_products sp on sp.id = t.spid and sp.shop_id = v_shop
    join public.products p on p.id = sp.product_id
    left join (
      select bi.shop_product_id, max(bi.name) as name, max(bi.unit) as unit, max(bi.rate_paise) as rate
      from public.bill_items bi where bi.bill_id = v_bill.id
      group by bi.shop_product_id
    ) old on old.shop_product_id = t.spid
    group by t.spid, old.name, p.name, old.unit, p.is_loose, p.unit, old.rate, sp.price_paise
  ) x;

  if v_priced is null or jsonb_array_length(v_priced) <> v_items then
    raise exception 'unknown product for this shop' using errcode = '42501';
  end if;
  if v_total > 2147483647 then
    raise exception 'bill total out of range' using errcode = '22003';
  end if;

  -- Stock: new quantity minus old, per item (positive = more sold, comes off the shelf).
  update public.shop_products sp
     set stock = sp.stock - d.q, updated_at = now()
  from (
    select z.spid, sum(z.q) as q
    from (
      select r.shop_product_id as spid, r.qty as q
      from jsonb_to_recordset(v_priced) as r(shop_product_id uuid, qty numeric)
      union all
      select bi.shop_product_id, -bi.qty from public.bill_items bi where bi.bill_id = v_bill.id
    ) z
    group by z.spid
    having sum(z.q) <> 0
  ) d
  where sp.id = d.spid;

  delete from public.bill_items where bill_id = v_bill.id;
  insert into public.bill_items (bill_id, shop_product_id, name, qty, unit, rate_paise, amount_paise)
  select v_bill.id, r.shop_product_id, r.name, r.qty, r.unit, r.rate_paise, r.amount_paise
  from jsonb_to_recordset(v_priced) as r(
    shop_product_id uuid, name text, qty numeric, unit text, rate_paise int, amount_paise int);

  delete from public.stock_movements where bill_id = v_bill.id and type = 'sale';
  insert into public.stock_movements (shop_id, shop_product_id, delta, type, bill_id, created_by, created_at)
  select v_shop, r.shop_product_id, -r.qty, 'sale', v_bill.id, coalesce(v_bill.created_by, v_uid),
         v_bill.created_at
  from jsonb_to_recordset(v_priced) as r(shop_product_id uuid, qty numeric);

  update public.bills
     set total_paise = v_total,
         status = case when p_payment_mode is null then 'closed' else 'paid' end,
         payment_mode = p_payment_mode,
         paid_at = case when p_payment_mode is null then null else coalesce(paid_at, now()) end
   where id = v_bill.id
  returning * into v_bill;

  return jsonb_build_object(
    'bill_id', v_bill.id, 'invoice_no', v_bill.invoice_no, 'status', v_bill.status,
    'total_paise', v_bill.total_paise, 'payment_mode', v_bill.payment_mode,
    'paid_at', v_bill.paid_at, 'lines', v_priced);
end;
$$;
revoke execute on function public.edit_bill(uuid, jsonb, text) from public, anon;
grant execute on function public.edit_bill(uuid, jsonb, text) to authenticated;
