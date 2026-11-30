-- 0003_rls.sql: Data API grants + RLS policies. Idempotent.
-- Everything goes to `authenticated` only (anonymous sign-ins are `authenticated` too).
-- All writes to bills / orders / stock are RPC-only (security definer RPCs, 0005+).

-- Start from nothing so re-runs converge on exactly the grants below.
revoke all on table
  public.shops, public.products, public.shop_products, public.aliases, public.profiles,
  public.customer_orders, public.customer_order_items, public.bills, public.bill_items,
  public.stock_movements, public.voice_events
from anon, authenticated;

grant select on public.shops, public.products, public.shop_products, public.aliases to authenticated;
grant select on public.profiles to authenticated;
grant select on public.customer_orders, public.customer_order_items to authenticated;
grant select on public.bills, public.bill_items, public.stock_movements to authenticated;
grant insert on public.voice_events to authenticated;

-- Public-read catalogue (intentional: `using (true)`); the UI filters is_test.
drop policy if exists shops_select on public.shops;
create policy shops_select on public.shops for select to authenticated using (true);

drop policy if exists products_select on public.products;
create policy products_select on public.products for select to authenticated using (true);

drop policy if exists shop_products_select on public.shop_products;
create policy shop_products_select on public.shop_products for select to authenticated using (true);

drop policy if exists aliases_select on public.aliases;
create policy aliases_select on public.aliases for select to authenticated using (true);

-- Own profile only; no write grants, so role / shop_id cannot be self-escalated.
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles for select to authenticated
  using (user_id = (select auth.uid()));

-- Orders: the customer who placed it, or the owner of the order's shop.
drop policy if exists customer_orders_select on public.customer_orders;
create policy customer_orders_select on public.customer_orders for select to authenticated
  using (
    customer_id = (select auth.uid())
    or shop_id = (select private.my_shop_id())
  );

-- Items: visible iff the parent order is (the subquery is itself filtered by the policy above).
drop policy if exists customer_order_items_select on public.customer_order_items;
create policy customer_order_items_select on public.customer_order_items for select to authenticated
  using (exists (select 1 from public.customer_orders o where o.id = order_id));

-- Billing + stock ledger: owner of that shop only.
drop policy if exists bills_select on public.bills;
create policy bills_select on public.bills for select to authenticated
  using (shop_id = (select private.my_shop_id()));

drop policy if exists bill_items_select on public.bill_items;
create policy bill_items_select on public.bill_items for select to authenticated
  using (exists (select 1 from public.bills b where b.id = bill_id));

drop policy if exists stock_movements_select on public.stock_movements;
create policy stock_movements_select on public.stock_movements for select to authenticated
  using (shop_id = (select private.my_shop_id()));

-- Voice telemetry: insert-only, for yourself; owners only for their own shop.
drop policy if exists voice_events_insert on public.voice_events;
create policy voice_events_insert on public.voice_events for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (
      not (select private.is_owner())
      or shop_id = (select private.my_shop_id())
    )
  );
