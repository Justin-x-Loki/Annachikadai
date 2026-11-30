-- 0002_auth_profiles.sql: auth helpers + profile sync triggers. Idempotent.
-- Role / shop come ONLY from raw_app_meta_data (server-controlled). raw_user_meta_data is
-- user-editable and is never used for authorization (only display_name, which is harmless).

-- ---------------------------------------------------------------------------
-- Helpers (non-exposed `private` schema; callable by authenticated for RLS policies)
-- ---------------------------------------------------------------------------
create or replace function private.my_profile_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.user_id from public.profiles p where p.user_id = (select auth.uid());
$$;

create or replace function private.my_shop_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.shop_id from public.profiles p
  where p.user_id = (select auth.uid()) and p.role = 'owner';
$$;

create or replace function private.is_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.user_id = (select auth.uid()) and p.role = 'owner' and p.shop_id is not null
  );
$$;

revoke execute on function private.my_profile_id() from public, anon;
revoke execute on function private.my_shop_id() from public, anon;
revoke execute on function private.is_owner() from public, anon;
grant execute on function private.my_profile_id() to authenticated, service_role;
grant execute on function private.my_shop_id() to authenticated, service_role;
grant execute on function private.is_owner() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Trigger function: create / re-sync the profiles row from auth.users.
-- Never fails the auth operation: any error falls back to a plain customer profile,
-- and a failure of even that is swallowed with a warning.
-- ---------------------------------------------------------------------------
create or replace function private.sync_profile_from_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role  text := 'customer';
  v_shop  uuid := null;
  v_name  text := null;
begin
  begin
    if new.raw_app_meta_data ->> 'role' = 'owner' then
      v_shop := (new.raw_app_meta_data ->> 'shop_id')::uuid;
      if v_shop is not null and exists (select 1 from public.shops s where s.id = v_shop) then
        v_role := 'owner';
      else
        v_shop := null;
      end if;
    end if;
  exception when others then
    v_role := 'customer';
    v_shop := null;
  end;

  begin
    v_name := nullif(btrim(new.raw_user_meta_data ->> 'display_name'), '');
  exception when others then
    v_name := null;
  end;

  begin
    insert into public.profiles (user_id, role, shop_id, display_name)
    values (new.id, v_role, v_shop, v_name)
    on conflict (user_id) do update
      set role = excluded.role,
          shop_id = excluded.shop_id,
          display_name = coalesce(public.profiles.display_name, excluded.display_name);
  exception when others then
    -- Never block signup / admin updates because of profile sync problems.
    raise warning 'sync_profile_from_auth_user failed for %: %', new.id, sqlerrm;
  end;

  return new;
end;
$$;

revoke execute on function private.sync_profile_from_auth_user() from public, anon, authenticated;
grant execute on function private.sync_profile_from_auth_user() to service_role;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.sync_profile_from_auth_user();

drop trigger if exists on_auth_user_app_metadata_updated on auth.users;
create trigger on_auth_user_app_metadata_updated
  after update of raw_app_meta_data on auth.users
  for each row
  when (old.raw_app_meta_data is distinct from new.raw_app_meta_data)
  execute function private.sync_profile_from_auth_user();
