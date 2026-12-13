-- 0010_stock.sql: owner stock adjustments + voice telemetry columns (round 3, F5 / 6.5). Idempotent.
--
-- adjust_stock: the owner receives stock ("maal aaya, pathu Surf") or corrects a count.
-- Owner-checked like close_bill (0006): the caller must be an owner and the row must be in the
-- caller's own shop. One transaction: row lock, ledger row in stock_movements, stock update.
--   p_delta > 0  -> movement type 'receipt'
--   p_delta < 0  -> movement type 'adjustment' (damage, count correction); may not take stock below 0
--   p_reason     -> stored as the movement's note (optional, trimmed to 200 characters)
-- Returns jsonb: { shop_product_id, name, stock (the new stock), delta, type, movement_id }.
-- Errcodes: 28000 not signed in, 42501 not an owner / foreign shop, 22023 bad input, P0002 not found.

create or replace function public.adjust_stock(
  p_shop_product_id uuid,
  p_delta numeric,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_shop   uuid;
  v_delta  numeric(12, 3);
  v_type   text;
  v_row    public.shop_products%rowtype;
  v_name   text;
  v_move   uuid;
  v_note   text := nullif(left(btrim(coalesce(p_reason, '')), 200), '');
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
  v_delta := round(coalesce(p_delta, 0), 3);
  if v_delta = 0 then
    raise exception 'delta must not be zero' using errcode = '22023';
  end if;
  if abs(v_delta) > 100000 then
    raise exception 'delta is too large' using errcode = '22023';
  end if;

  -- Lock the row; a concurrent close_bill on the same item waits (it locks in id order too).
  select * into v_row from public.shop_products sp
  where sp.id = p_shop_product_id and sp.shop_id = v_shop
  for update;
  if not found then
    -- Same answer for "does not exist" and "another shop's item": no probing across shops.
    raise exception 'item not found in this shop' using errcode = 'P0002';
  end if;

  if v_delta < 0 and v_row.stock + v_delta < 0 then
    raise exception 'only % in stock', trim_scale(greatest(v_row.stock, 0)) using errcode = '22023';
  end if;

  v_type := case when v_delta > 0 then 'receipt' else 'adjustment' end;

  insert into public.stock_movements (shop_id, shop_product_id, delta, type, note, created_by)
  values (v_shop, v_row.id, v_delta, v_type, v_note, v_uid)
  returning id into v_move;

  update public.shop_products sp
     set stock = sp.stock + v_delta, updated_at = now()
   where sp.id = v_row.id
  returning * into v_row;

  select p.name into v_name from public.products p where p.id = v_row.product_id;

  return jsonb_build_object(
    'shop_product_id', v_row.id,
    'name', v_name,
    'stock', v_row.stock,
    'delta', v_delta,
    'type', v_type,
    'movement_id', v_move);
end;
$$;

revoke execute on function public.adjust_stock(uuid, numeric, text) from public, anon;
grant execute on function public.adjust_stock(uuid, numeric, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Voice telemetry: what was heard, what the pre-normaliser made of it, and where the time went.
-- All nullable; the voice function fills what it has. `transcript` (0001) stays as the text
-- that was segmented. Insert grant and policy from 0003 already cover the new columns.
-- ---------------------------------------------------------------------------
alter table public.voice_events
  add column if not exists raw_transcript            text,
  add column if not exists normalised_transcript     text,
  add column if not exists stt_language_probability  real,
  add column if not exists stt_ms                    integer,
  add column if not exists llm_ms                    integer,
  add column if not exists total_ms                  integer;
