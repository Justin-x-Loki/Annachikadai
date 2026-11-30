-- 0005_voice_fns.sql: get_substitutes (read-only) + upsert_alias (owner write). Idempotent.
-- Contracts: _shared/contracts/rpc.ts (get_substitutes, upsert_alias).

-- ---------------------------------------------------------------------------
-- get_substitutes: up to 3 in-stock alternatives for one shop product.
-- security invoker: the caller's RLS decides what they can read (customers read catalogues).
-- Rules: same shop, same category, in stock, pack size within +-50%, price within +-30%,
-- closest first. stock_band thresholds match _shared/stock.ts stockBand().
-- ---------------------------------------------------------------------------
create or replace function public.get_substitutes(p_shop_product_id uuid)
returns table (
  shop_product_id uuid,
  name text,
  price_paise integer,
  price_diff_paise integer,
  stock_band text
)
language sql
stable
security invoker
set search_path = ''
as $$
  with src as (
    select
      sp.id, sp.shop_id, sp.price_paise, p.category,
      case p.unit when 'kg' then p.pack_size * 1000 when 'l' then p.pack_size * 1000 else p.pack_size end as base_pack
    from public.shop_products sp
    join public.products p on p.id = sp.product_id
    where sp.id = p_shop_product_id
  ),
  cand as (
    select
      sp.id as shop_product_id,
      p.name,
      sp.price_paise,
      sp.price_paise - src.price_paise as price_diff_paise,
      case
        when sp.stock <= sp.reorder_level then 'few_left'
        else 'in_stock'
      end as stock_band,
      case p.unit when 'kg' then p.pack_size * 1000 when 'l' then p.pack_size * 1000 else p.pack_size end as base_pack,
      src.base_pack as src_pack,
      src.price_paise as src_price
    from src
    join public.shop_products sp on sp.shop_id = src.shop_id and sp.id <> src.id
    join public.products p on p.id = sp.product_id and p.category = src.category
    where sp.stock > 0
  )
  select c.shop_product_id, c.name, c.price_paise, c.price_diff_paise, c.stock_band
  from cand c
  where (
      (c.base_pack is null and c.src_pack is null)
      or (c.base_pack is not null and c.src_pack is not null
          and c.base_pack between c.src_pack * 0.5 and c.src_pack * 1.5)
    )
    and c.price_paise between c.src_price * 0.7 and c.src_price * 1.3
  order by
    abs(coalesce(c.base_pack, 0) - coalesce(c.src_pack, 0)) / nullif(greatest(coalesce(c.src_pack, 1), 1), 0)
      + abs(c.price_paise - c.src_price)::numeric / nullif(greatest(c.src_price, 1), 0),
    c.shop_product_id
  limit 3;
$$;
revoke execute on function public.get_substitutes(uuid) from public, anon;
grant execute on function public.get_substitutes(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- upsert_alias: owner saves a tapped phrase as a SHOP alias.
-- security definer (aliases has no write grant for clients), hardened.
-- ---------------------------------------------------------------------------
create or replace function public.upsert_alias(p_phrase text, p_language text, p_product_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_shop uuid;
  v_phrase text := lower(btrim(coalesce(p_phrase, '')));
  v_alias_id uuid;
begin
  if v_uid is null or not (select private.is_owner()) then
    raise exception 'owner only' using errcode = '42501';
  end if;
  v_shop := (select private.my_shop_id());
  if v_shop is null then
    raise exception 'no shop' using errcode = '42501';
  end if;
  if v_phrase = '' or length(v_phrase) > 80 then
    raise exception 'invalid phrase' using errcode = '22023';
  end if;
  if p_language is null or p_language not in ('ta', 'hi', 'en') then
    raise exception 'invalid language' using errcode = '22023';
  end if;
  -- The product must be sold by the caller's shop.
  if not exists (
    select 1 from public.shop_products sp where sp.shop_id = v_shop and sp.product_id = p_product_id
  ) then
    raise exception 'product not in shop' using errcode = '22023';
  end if;

  insert into public.aliases (phrase, language, product_id, shop_id, created_by)
  values (v_phrase, p_language, p_product_id, v_shop, v_uid)
  on conflict (shop_id, phrase, product_id) do update set language = excluded.language
  returning id into v_alias_id;

  return jsonb_build_object('alias_id', v_alias_id);
end;
$$;
revoke execute on function public.upsert_alias(text, text, uuid) from public, anon;
grant execute on function public.upsert_alias(text, text, uuid) to authenticated;
