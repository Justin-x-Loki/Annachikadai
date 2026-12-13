-- 0013_set_price_loose.sql: the MRP cap in set_price (0012) applies to packaged goods only.
-- Idempotent.
--
-- MRP is printed on packs; loose goods sold by weight (sugar, dal, jaggery) carry no MRP, and the
-- mrp_paise the seed gives them is only a reference. With the cap the owner could not raise the
-- price of a loose item at all. Everything else is unchanged from 0012.

create or replace function public.set_price(p_shop_product_id uuid, p_price_paise integer)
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
  v_old    integer;
  v_name   text;
  v_mrp    integer;
  v_loose  boolean;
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
  if p_price_paise is null or p_price_paise < 100 or p_price_paise > 10000000 then
    raise exception 'price must be between ₹1 and ₹1,00,000' using errcode = '22023';
  end if;

  select * into v_row from public.shop_products sp
  where sp.id = p_shop_product_id and sp.shop_id = v_shop
  for update;
  if not found then
    -- Same answer for "does not exist" and "another shop's item": no probing across shops.
    raise exception 'item not found in this shop' using errcode = 'P0002';
  end if;

  select p.name, p.mrp_paise, p.is_loose into v_name, v_mrp, v_loose
  from public.products p where p.id = v_row.product_id;
  if not v_loose and v_mrp > 0 and p_price_paise > v_mrp then
    raise exception 'price is above the MRP of ₹%', trim_scale(round(v_mrp / 100.0, 2)) using errcode = '22023';
  end if;

  v_old := v_row.price_paise;
  update public.shop_products sp
     set price_paise = p_price_paise, updated_at = now()
   where sp.id = v_row.id;

  return jsonb_build_object(
    'shop_product_id', v_row.id,
    'name', v_name,
    'price_paise', p_price_paise,
    'old_price_paise', v_old,
    'mrp_paise', v_mrp);
end;
$$;

revoke execute on function public.set_price(uuid, integer) from public, anon;
grant execute on function public.set_price(uuid, integer) to authenticated;
