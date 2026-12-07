-- =========================================================
-- SECURITY: remove public "create order" access
-- =========================================================
-- Run ONCE in Supabase → SQL Editor. Safe to run more than once.
--
-- The original setup let anyone with the public website key (which every
-- visitor's browser has) write customers, orders and order items straight
-- into the database, bypassing the website's price checks. Someone could
-- create an order for expensive items with a fake GH₵1 total, pay GH₵1, and
-- have it show as Paid.
--
-- The website no longer needs this: checkout creates orders on the server
-- with its own private key, after re-pricing every item from the database.
-- So these public rules are removed. Nothing on the website changes.
-- =========================================================

drop policy if exists "public can create customer" on customers;
drop policy if exists "public can create order" on orders;
drop policy if exists "public can create order_items" on order_items;

-- Check: should list no policies that let the public insert into these tables.
select tablename, policyname, cmd
from pg_policies
where schemaname = 'public'
  and tablename in ('customers', 'orders', 'order_items')
order by tablename, policyname;
