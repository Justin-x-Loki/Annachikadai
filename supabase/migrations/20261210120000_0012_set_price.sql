-- 0012_set_price.sql: owner sets an item's selling price from the Stock screen (Dec 2026 redesign).
-- Idempotent.
--
-- Owner-checked like adjust_stock (0010): the caller must be an owner and the row must be in the
-- caller's own shop. Bills are re-priced from the DB when they close (close_bill, 0009), so an open
-- bill closes at the new price.
--   p_price_paise  1 .. 10 000 000 (₹1 lakh), and not above the product's MRP when it has one
--                  (selling above MRP is not allowed in India).
-- Returns jsonb: { shop_product_id, name, price_paise, old_price_paise, mrp_paise }.
-- Errcodes: 28000 not signed in, 42501 not an owner / foreign shop, 22023 bad input, P0002 not found.

create or replace function public.set_price(p_shop_product_id uuid, p_price_paise integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_shop  uuid;
  v_row   public.shop_products%rowtype;
  v_old   integer;
  v_name  text;
  v_mrp   integer;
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

  select p.name, p.mrp_paise into v_name, v_mrp from public.products p where p.id = v_row.product_id;
  if v_mrp > 0 and p_price_paise > v_mrp then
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
