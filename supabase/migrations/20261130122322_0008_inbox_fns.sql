-- 0008: owner inbox RPCs (task 2E). Idempotent: create or replace + revoke/grant.
-- mark_order_ready: placed -> ready (already ready returns as is). pickup_order: read-only lookup
-- of the shop's active order by code, with items; completion happens in close_bill.
-- Lookups are served by customer_orders_active_code_key (shop_id, order_code) where active.

create or replace function public.mark_order_ready(p_order_code text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_shop uuid;
  v_order public.customer_orders;
begin
  if (select auth.uid()) is null or not (select private.is_owner()) then
    raise exception 'Only a shop owner can do this' using errcode = '42501';
  end if;
  v_shop := (select private.my_shop_id());
  if v_shop is null then
    raise exception 'Only a shop owner can do this' using errcode = '42501';
  end if;

  select * into v_order
  from public.customer_orders o
  where o.shop_id = v_shop and o.order_code = p_order_code and o.status in ('placed', 'ready')
  for update;
  if not found then
    raise exception 'No active order with code %', p_order_code using errcode = 'P0002';
  end if;

  if v_order.status = 'placed' then
    update public.customer_orders
       set status = 'ready', ready_at = now()
     where id = v_order.id
    returning * into v_order;
  end if;

  return jsonb_build_object('order_id', v_order.id, 'order_code', v_order.order_code, 'status', v_order.status);
end;
$$;

create or replace function public.pickup_order(p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_shop uuid;
  v_order public.customer_orders;
begin
  if (select auth.uid()) is null or not (select private.is_owner()) then
    raise exception 'Only a shop owner can do this' using errcode = '42501';
  end if;
  v_shop := (select private.my_shop_id());
  if v_shop is null then
    raise exception 'Only a shop owner can do this' using errcode = '42501';
  end if;

  select * into v_order
  from public.customer_orders o
  where o.shop_id = v_shop and o.order_code = p_code and o.status in ('placed', 'ready');
  if not found then
    raise exception 'No active order with code %', p_code using errcode = 'P0002';
  end if;

  return jsonb_build_object(
    'id', v_order.id,
    'shop_id', v_order.shop_id,
    'customer_id', v_order.customer_id,
    'order_code', v_order.order_code,
    'status', v_order.status,
    'total_paise', v_order.total_paise,
    'created_at', v_order.created_at,
    'ready_at', v_order.ready_at,
    'completed_at', v_order.completed_at,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id,
        'order_id', i.order_id,
        'shop_product_id', i.shop_product_id,
        'name', i.name,
        'qty', i.qty,
        'unit', i.unit,
        'rate_paise', i.rate_paise,
        'amount_paise', i.amount_paise
      ) order by i.id)
      from public.customer_order_items i
      where i.order_id = v_order.id
    ), '[]'::jsonb)
  );
end;
$$;

revoke execute on function public.mark_order_ready(text) from public, anon;
revoke execute on function public.pickup_order(text) from public, anon;
grant execute on function public.mark_order_ready(text) to authenticated;
grant execute on function public.pickup_order(text) to authenticated;
