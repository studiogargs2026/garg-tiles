-- Dispatch app (2026-12-16). A quotation the client approved is sent from SalesDesk to the Dispatch
-- app: one dispatch_orders row for the client, and one loading_items row for each tile in it, so the
-- Loading tab and the Dispatch app work on the same list. Each tile is marked "In our stock" or
-- "To order"; the factory order can be bigger than the client's need (client_qty).

create table if not exists public.dispatch_orders (
  id bigint generated always as identity primary key,
  selection_id bigint references public.selections on delete set null,
  showroom text not null check (showroom in ('gs', 'kp', 'gsn')),
  client text not null,
  phone text,
  address text,
  quote_no text,
  status text not null default 'open' check (status in ('open', 'done')),
  note text,
  approved_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_name text
);
create unique index if not exists dispatch_orders_selection on public.dispatch_orders (selection_id) where selection_id is not null;
create index if not exists dispatch_orders_showroom on public.dispatch_orders (showroom, status);

alter table public.loading_items add column if not exists dispatch_id bigint references public.dispatch_orders on delete cascade;
alter table public.loading_items add column if not exists quote_key text;     -- which quotation line it came from
create index if not exists loading_items_dispatch on public.loading_items (dispatch_id);

-- two more places a tile can be: already in our own stock, and handed over to the client
alter table public.loading_items drop constraint if exists loading_items_status_check;
alter table public.loading_items add constraint loading_items_status_check check (status in
  ('to_order', 'ordered', 'not_ready', 'ready', 'pending', 'loaded', 'received', 'in_stock', 'delivered'));

drop trigger if exists dispatch_orders_touch on public.dispatch_orders;
create trigger dispatch_orders_touch before insert or update on public.dispatch_orders
  for each row execute function public.loading_touch();

alter table public.dispatch_orders enable row level security;
drop policy if exists "own showroom dispatch orders" on public.dispatch_orders;
create policy "own showroom dispatch orders" on public.dispatch_orders for all to authenticated
  using (public.is_staff() and (public.is_admin() or showroom = public.my_showroom()))
  with check (public.is_staff() and (public.is_admin() or showroom = public.my_showroom()));
grant select, insert, update, delete on public.dispatch_orders to authenticated;

-- the company the factory bills (Garg's Studio, KP Enterprises or Garg & Sons); empty = the item's showroom.
-- Order lists are made separately per company so the factory bills each one right (Kirti 2026-12-16).
alter table public.loading_items add column if not exists bill_to text check (bill_to is null or bill_to in ('gs', 'kp', 'gsn'));

-- Fix (2026-12-16): loading_touch() reads loading_items fields (status, truck_id, qty), which made every
-- insert into dispatch_orders and loading_trucks fail ("record new has no field truck_id"). Those two
-- tables now use their own small touch function. Applied live 2026-12-16.
create or replace function public.dispatch_touch() returns trigger
language plpgsql security definer set search_path = public as $$
declare who text;
begin
  select coalesce(nullif(a.full_name, ''), p.full_name, p.email) into who
    from profiles p left join allowed_emails a on a.email = p.email where p.id = auth.uid();
  new.updated_at := now();
  new.updated_name := coalesce(who, new.updated_name);
  return new;
end;
$$;
create or replace trigger dispatch_orders_touch before insert or update on public.dispatch_orders
  for each row execute function public.dispatch_touch();
create or replace trigger loading_trucks_touch before insert or update on public.loading_trucks
  for each row execute function public.dispatch_touch();
