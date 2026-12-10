-- 0015_shop_settings.sql: owner settings (round 4). Idempotent.
--
--   shops.ui_language   the owner's chosen screen / voice language ('ta' | 'hi' | 'en'); null = not
--                       chosen yet, the app falls back to languages[1].
--   shops.onboarded_at  set the first time the owner picks a language (first-run screen).
--   update_shop_settings(p_ui_language, p_upi_vpa, p_name)
--                       owner-only. A null argument leaves that field as it is. Setting a language
--                       also stamps onboarded_at (once). Returns the shop row as jsonb.
-- Errcodes: 28000 not signed in, 42501 not an owner, 22023 bad input, P0002 shop missing.

alter table public.shops
  add column if not exists ui_language  text,
  add column if not exists onboarded_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'shops_ui_language_check' and conrelid = 'public.shops'::regclass
  ) then
    alter table public.shops
      add constraint shops_ui_language_check check (ui_language in ('ta', 'hi', 'en'));
  end if;
end $$;

-- The table-level select grant from 0003 already covers the new columns. No write grants: owners
-- change their shop only through the RPC below.

create or replace function public.update_shop_settings(
  p_ui_language text,
  p_upi_vpa text,
  p_name text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_shop  uuid;
  v_lang  text := nullif(lower(btrim(coalesce(p_ui_language, ''))), '');
  v_vpa   text := nullif(btrim(coalesce(p_upi_vpa, '')), '');
  v_name  text := nullif(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'), '');
  v_row   public.shops%rowtype;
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

  if v_lang is not null and v_lang not in ('ta', 'hi', 'en') then
    raise exception 'language must be ta, hi or en' using errcode = '22023';
  end if;
  -- ^[A-Za-z0-9._-]{2,256}@[A-Za-z]{2,64}$ . Postgres regexes allow at most 255 repetitions, so
  -- the 2..256 length of the part before @ is checked separately.
  if v_vpa is not null and (
       v_vpa !~ '^[A-Za-z0-9._-]+@[A-Za-z]{2,64}$'
       or length(split_part(v_vpa, '@', 1)) not between 2 and 256) then
    raise exception 'that is not a valid UPI ID (example: name@okaxis)' using errcode = '22023';
  end if;
  if v_name is not null and length(v_name) > 80 then
    raise exception 'shop name is too long (80 characters at most)' using errcode = '22023';
  end if;

  update public.shops s
     set ui_language  = coalesce(v_lang, s.ui_language),
         onboarded_at = case when v_lang is not null then coalesce(s.onboarded_at, now())
                             else s.onboarded_at end,
         upi_vpa      = coalesce(v_vpa, s.upi_vpa),
         name         = coalesce(v_name, s.name)
   where s.id = v_shop
  returning * into v_row;
  if not found then
    raise exception 'shop not found' using errcode = 'P0002';
  end if;

  return to_jsonb(v_row);
end;
$$;

revoke execute on function public.update_shop_settings(text, text, text) from public, anon;
grant execute on function public.update_shop_settings(text, text, text) to authenticated;
