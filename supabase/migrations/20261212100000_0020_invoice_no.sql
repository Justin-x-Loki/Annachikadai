-- 0020_invoice_no.sql: a unique, per-shop running bill number for the owner's Bills tab.
-- Idempotent.
--
-- bills.bill_no is the counter slot (1..5) and repeats all day, so it cannot identify a bill.
-- bills.invoice_no bigint not null: 1, 2, 3 ... per shop, in the order bills were closed.
--   Existing bills are numbered by created_at. New bills get max + 1 from a before-insert trigger
--   (serialised per shop with an advisory lock), so close_bill / mark_bill_paid are unchanged.
--   Unique on (shop_id, invoice_no).

alter table public.bills add column if not exists invoice_no bigint;

-- Backfill: bills without a number, after any that already have one, oldest first.
with numbered as (
  select b.id,
         coalesce((select max(x.invoice_no) from public.bills x where x.shop_id = b.shop_id), 0)
           + row_number() over (partition by b.shop_id order by b.created_at, b.id) as n
    from public.bills b
   where b.invoice_no is null
)
update public.bills b
   set invoice_no = numbered.n
  from numbered
 where numbered.id = b.id;

create unique index if not exists bills_shop_invoice_no_key on public.bills (shop_id, invoice_no);

create or replace function private.bills_assign_invoice_no()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.invoice_no is null then
    perform pg_advisory_xact_lock(hashtext('bills_invoice_no:' || new.shop_id::text));
    select coalesce(max(b.invoice_no), 0) + 1
      into new.invoice_no
      from public.bills b
     where b.shop_id = new.shop_id;
  end if;
  return new;
end;
$$;

revoke all on function private.bills_assign_invoice_no() from public;

drop trigger if exists bills_assign_invoice_no on public.bills;
create trigger bills_assign_invoice_no
  before insert on public.bills
  for each row execute function private.bills_assign_invoice_no();

alter table public.bills alter column invoice_no set not null;
