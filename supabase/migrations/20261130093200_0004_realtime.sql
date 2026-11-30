-- 0004_realtime.sql: publish order + stock changes to Realtime. Idempotent.
-- REPLICA IDENTITY stays DEFAULT (primary key): filtered UPDATE events (shop_id=eq.X,
-- customer_id=eq.Y) are matched against the NEW row, which always carries every column;
-- old-row values are only needed for DELETE filters, which this app does not use.
-- Realtime applies RLS to events using the subscriber's JWT.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'customer_orders'
  ) then
    alter publication supabase_realtime add table public.customer_orders;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'shop_products'
  ) then
    alter publication supabase_realtime add table public.shop_products;
  end if;
end $$;
