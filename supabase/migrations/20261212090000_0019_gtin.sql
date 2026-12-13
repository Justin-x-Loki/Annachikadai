-- 0019_gtin.sql: barcodes (EAN-13, EAN-8, UPC-A, UPC-E as UPC-A) on the global products (round 4
-- finale). Idempotent. Apply BEFORE deploying the voice function that selects products.gtin.
--
-- products.gtin text null: 8, 12, 13 or 14 digits with a valid GS1 check digit, unique when set.
--   The RPCs store a canonical form: 12-digit UPC-A and 14-digit codes with a leading 0 become the
--   equivalent 13 digits, so a UPC-A pack scanned as EAN-13 (or the other way round) is one code.
-- create_product(..., p_gtin text default null): the old 10-argument call keeps working.
--   * a product with that barcode exists -> it is reused regardless of name;
--   * matched by name + brand + pack and it has no barcode -> the barcode is saved on it;
--   * matched by name but it already has a different barcode -> error (never overwritten).
--   Result gains gtin and gtin_saved.
-- set_product_gtin(p_shop_product_id, p_gtin): owner of that shop only; attaches a barcode to an
--   item the shop already sells, only when its product has none. Same code again = no change.
--   Errors: 22023 invalid / already has another barcode / barcode belongs to another item,
--   P0002 not an item of the caller's shop, 42501 not an owner, 28000 not signed in.
-- Products are shared by every shop, so a learned barcode helps every shop that sells the item.

-- ---------------------------------------------------------------------------
-- Pure helpers
-- ---------------------------------------------------------------------------
create or replace function private.gtin_valid(p text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  n int;
  s int := 0;
  i int;
begin
  if p is null or p !~ '^[0-9]+$' then
    return false;
  end if;
  n := length(p);
  if n not in (8, 12, 13, 14) then
    return false;
  end if;
  -- GS1 mod 10: from the digit left of the check digit, weights 3, 1, 3, 1 ...
  for i in 1 .. n - 1 loop
    s := s + substr(p, n - i, 1)::int * (case when i % 2 = 1 then 3 else 1 end);
  end loop;
  return (10 - s % 10) % 10 = substr(p, n, 1)::int;
end;
$$;

-- Canonical form, or null when not a valid code: 12 digits -> '0' || code; 14 digits starting
-- with 0 -> the last 13.
create or replace function private.normalize_gtin(p text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := btrim(coalesce(p, ''));
begin
  if not private.gtin_valid(v) then
    return null;
  end if;
  if length(v) = 12 then
    return '0' || v;
  end if;
  if length(v) = 14 and left(v, 1) = '0' then
    return substr(v, 2);
  end if;
  return v;
end;
$$;

revoke execute on function private.gtin_valid(text) from public, anon;
revoke execute on function private.normalize_gtin(text) from public, anon;
-- The check constraint below runs as whoever writes products (security definer RPCs, the seed's
-- service_role), so they need EXECUTE.
grant execute on function private.gtin_valid(text) to authenticated, service_role;
grant execute on function private.normalize_gtin(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Column + constraint + index
-- ---------------------------------------------------------------------------
alter table public.products add column if not exists gtin text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'products_gtin_check' and conrelid = 'public.products'::regclass
  ) then
    alter table public.products
      add constraint products_gtin_check check (gtin is null or private.gtin_valid(gtin));
  end if;
end;
$$;

create unique index if not exists products_gtin_key on public.products (gtin) where gtin is not null;

-- ---------------------------------------------------------------------------
-- create_product: optional p_gtin. The 10-argument version is replaced by one with a default, so
-- calls without p_gtin resolve to it (two overloads would make those calls ambiguous).
-- ---------------------------------------------------------------------------
drop function if exists public.create_product(text, text, text, numeric, text, boolean, integer, integer, numeric, date);

create or replace function public.create_product(
  p_name text,
  p_brand text,
  p_category text,
  p_pack_size numeric,
  p_unit text,
  p_is_loose boolean,
  p_mrp_paise integer,
  p_price_paise integer,
  p_qty numeric,
  p_expiry date,
  p_gtin text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := (select auth.uid());
  v_shop      uuid;
  v_name      text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_brand     text := nullif(regexp_replace(btrim(coalesce(p_brand, '')), '\s+', ' ', 'g'), '');
  v_category  text := coalesce(nullif(lower(btrim(coalesce(p_category, ''))), ''), 'other');
  v_unit      text := lower(btrim(coalesce(p_unit, '')));
  v_loose     boolean := coalesce(p_is_loose, false);
  v_pack      numeric(10, 3);
  v_qty       numeric(12, 3) := round(coalesce(p_qty, 0), 3);
  v_mrp       integer;
  v_today     date := (now() at time zone 'Asia/Kolkata')::date;
  v_exp       date;
  v_product   public.products%rowtype;
  v_sp        public.shop_products%rowtype;
  v_created   boolean := false;
  v_pcreated  boolean := false;
  v_move      uuid;
  v_phrase    text;
  v_slug      text;
  v_gtin      text;
  v_gsaved    boolean := false;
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

  if length(v_name) = 0 then
    raise exception 'name is required' using errcode = '22023';
  end if;
  if length(v_name) > 120 or length(coalesce(v_brand, '')) > 60 or length(v_category) > 40 then
    raise exception 'name, brand or category is too long' using errcode = '22023';
  end if;
  if v_unit not in ('kg', 'g', 'l', 'ml', 'pcs') then
    raise exception 'unit must be kg, g, l, ml or pcs' using errcode = '22023';
  end if;
  if v_loose then
    if v_unit not in ('kg', 'l') then
      raise exception 'loose goods are sold by kg or l' using errcode = '22023';
    end if;
    v_pack := null;
  else
    v_pack := round(p_pack_size, 3);
    if v_pack is null or v_pack <= 0 or v_pack > 100000 then
      raise exception 'pack size must be more than 0' using errcode = '22023';
    end if;
    if v_qty <> trunc(v_qty) then
      raise exception 'packs are counted in whole numbers' using errcode = '22023';
    end if;
  end if;
  if p_price_paise is null or p_price_paise < 100 or p_price_paise > 10000000 then
    raise exception 'price must be between ₹1 and ₹1,00,000' using errcode = '22023';
  end if;
  v_mrp := coalesce(p_mrp_paise, p_price_paise);
  if v_mrp < 0 or v_mrp > 10000000 then
    raise exception 'MRP must be between ₹0 and ₹1,00,000' using errcode = '22023';
  end if;
  if v_qty < 0 or v_qty > 100000 then
    raise exception 'quantity must be between 0 and 1,00,000' using errcode = '22023';
  end if;
  if p_expiry is not null and (p_expiry < v_today - 365 or p_expiry > v_today + 3650) then
    raise exception 'expiry date is out of range' using errcode = '22023';
  end if;
  v_exp := case when v_qty > 0 then p_expiry else null end;
  if nullif(btrim(coalesce(p_gtin, '')), '') is not null then
    v_gtin := private.normalize_gtin(p_gtin);
    if v_gtin is null then
      raise exception 'barcode is not a valid EAN / UPC number' using errcode = '22023';
    end if;
  end if;

  -- One create at a time per shop: a double-tapped Confirm (or a tap racing a spoken "seri") would
  -- otherwise not see the other call's uncommitted products row and create the item twice, each
  -- with the opening stock. The second call now waits, finds the first one's row, and returns
  -- created = false.
  perform pg_advisory_xact_lock(hashtext('create_product'), hashtext(v_shop::text));

  -- Barcodes are global (products are shared by every shop): one writer per barcode at a time.
  if v_gtin is not null then
    perform pg_advisory_xact_lock(hashtext('product_gtin'), hashtext(v_gtin));
  end if;

  -- 1. The global product: a barcode match wins regardless of name; else reuse by name + brand +
  --    pack, else create.
  if v_gtin is not null then
    select * into v_product from public.products p where p.gtin = v_gtin;
  end if;

  if v_product.id is null then
    select * into v_product from public.products p
    where lower(p.name) = lower(v_name)
      and lower(coalesce(p.brand, '')) = lower(coalesce(v_brand, ''))
      and p.is_loose = v_loose
      and p.unit = v_unit
      and p.pack_size is not distinct from v_pack
    order by p.created_at
    limit 1
    for update;

    if found and v_gtin is not null then
      if v_product.gtin is null then
        -- Matched by name and it has no barcode yet: learn this one.
        update public.products p set gtin = v_gtin where p.id = v_product.id returning * into v_product;
        v_gsaved := true;
      elsif v_product.gtin <> v_gtin then
        raise exception 'this item already has a different barcode (%)', v_product.gtin using errcode = '22023';
      end if;
    end if;
  end if;

  if v_product.id is null then
    v_slug := left(btrim(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), '-'), 40);
    insert into public.products (sku, name, brand, category, pack_size, unit, is_loose, mrp_paise, gtin)
    values (
      'own-' || coalesce(nullif(v_slug, ''), 'item') || '-' ||
        left(replace(gen_random_uuid()::text, '-', ''), 8),
      v_name, v_brand, v_category, v_pack, v_unit, v_loose, v_mrp, v_gtin)
    returning * into v_product;
    v_pcreated := true;
    v_gsaved := v_gtin is not null;
  end if;

  -- 2. The shop's row. Already there: hand it back untouched.
  select * into v_sp from public.shop_products sp
  where sp.shop_id = v_shop and sp.product_id = v_product.id
  for update;

  if not found then
    insert into public.shop_products (shop_id, product_id, price_paise, stock, reorder_level, expires_on)
    values (v_shop, v_product.id, p_price_paise, v_qty, case when v_loose then 10 else 5 end, v_exp)
    returning * into v_sp;
    v_created := true;

    if v_qty > 0 then
      insert into public.stock_movements (shop_id, shop_product_id, delta, type, note, created_by)
      values (v_shop, v_sp.id, v_qty, 'receipt', 'New item', v_uid)
      returning id into v_move;
    end if;

    -- 3. Shop-scoped English alias: the normalised name.
    v_phrase := btrim(regexp_replace(
      replace(replace(lower(normalize(v_name, NFC)), '''', ''), '’', ''),
      '[[:space:][:punct:]]+', ' ', 'g'));
    if length(v_phrase) > 0 then
      insert into public.aliases (phrase, language, product_id, shop_id, created_by)
      values (v_phrase, 'en', v_product.id, v_shop, v_uid)
      on conflict on constraint aliases_shop_phrase_product_key do nothing;
    end if;
  end if;

  return jsonb_build_object(
    'shop_product_id', v_sp.id,
    'product_id', v_product.id,
    'sku', v_product.sku,
    'name', v_product.name,
    'brand', v_product.brand,
    'category', v_product.category,
    'pack_size', v_product.pack_size,
    'unit', v_product.unit,
    'is_loose', v_product.is_loose,
    'mrp_paise', v_product.mrp_paise,
    'price_paise', v_sp.price_paise,
    'stock', v_sp.stock,
    'reorder_level', v_sp.reorder_level,
    'expires_on', v_sp.expires_on,
    'created', v_created,
    'product_created', v_pcreated,
    'movement_id', v_move,
    'gtin', v_product.gtin,
    'gtin_saved', v_gsaved);
end;
$$;

revoke execute on function public.create_product(text, text, text, numeric, text, boolean, integer, integer, numeric, date, text)
  from public, anon;
grant execute on function public.create_product(text, text, text, numeric, text, boolean, integer, integer, numeric, date, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- set_product_gtin
-- ---------------------------------------------------------------------------
create or replace function public.set_product_gtin(p_shop_product_id uuid, p_gtin text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_shop    uuid;
  v_gtin    text;
  v_row     public.shop_products%rowtype;
  v_product public.products%rowtype;
  v_other   text;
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
  v_gtin := private.normalize_gtin(p_gtin);
  if v_gtin is null then
    raise exception 'barcode is not a valid EAN / UPC number' using errcode = '22023';
  end if;

  select * into v_row from public.shop_products sp
  where sp.id = p_shop_product_id and sp.shop_id = v_shop;
  if not found then
    -- Same answer for "does not exist" and "another shop's item": no probing across shops.
    raise exception 'item not found in this shop' using errcode = 'P0002';
  end if;

  perform pg_advisory_xact_lock(hashtext('product_gtin'), hashtext(v_gtin));
  select * into v_product from public.products p where p.id = v_row.product_id for update;

  if v_product.gtin = v_gtin then
    return jsonb_build_object('shop_product_id', v_row.id, 'product_id', v_product.id,
      'name', v_product.name, 'gtin', v_product.gtin, 'changed', false);
  end if;
  if v_product.gtin is not null then
    raise exception 'this item already has a different barcode (%)', v_product.gtin using errcode = '22023';
  end if;
  select p.name into v_other from public.products p where p.gtin = v_gtin;
  if found then
    raise exception 'this barcode already belongs to %', v_other using errcode = '22023';
  end if;

  update public.products p set gtin = v_gtin where p.id = v_product.id returning * into v_product;
  return jsonb_build_object('shop_product_id', v_row.id, 'product_id', v_product.id,
    'name', v_product.name, 'gtin', v_product.gtin, 'changed', true);
end;
$$;

revoke execute on function public.set_product_gtin(uuid, text) from public, anon;
grant execute on function public.set_product_gtin(uuid, text) to authenticated;
