-- Morbi loading tracker (2026-12-11). Each showroom's Sales Executives keep their own list of
-- factory items: what to order, what is ready at the factory, what went on which truck.
-- A person sees only the rows of the showroom they picked in the app; admins see every showroom.

create table if not exists public.loading_trucks (
  id bigint generated always as identity primary key,
  showroom text not null check (showroom in ('gs', 'kp', 'gsn')),
  truck_no text not null,
  transporter text,
  driver_phone text,
  loaded_on date,
  eta date,                                 -- expected date the truck reaches us
  arrived boolean not null default false,
  note text,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_name text
);

create table if not exists public.loading_items (
  id bigint generated always as identity primary key,
  showroom text not null check (showroom in ('gs', 'kp', 'gsn')),
  client text,                              -- never printed on the list sent to the factory
  brand text not null,                      -- the company / factory
  tile_id bigint references public.tiles on delete set null,
  offer_id bigint references public.offers on delete set null,
  name text not null,
  size text,
  finish text,
  qty numeric not null check (qty > 0),
  unit text not null default 'box' check (unit in ('box', 'pcs', 'sqft')),
  box_sqft numeric,                         -- to turn sq ft into boxes
  pcs_per_box numeric,
  kg_per_box numeric,                       -- from the catalog, or worked out from size and thickness
  kg_estimated boolean not null default false,
  status text not null default 'to_order' check (status in
    ('to_order', 'ordered', 'not_ready', 'ready', 'pending', 'loaded', 'received')),
  order_no text,                            -- the factory's order number (SO / SOP ...)
  ready_by date,                            -- when the factory says it will be ready
  truck_id bigint references public.loading_trucks on delete set null,
  note text,
  log jsonb not null default '[]',          -- every status change: who, when, what
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_name text
);
create index if not exists loading_items_showroom on public.loading_items (showroom, status);
create index if not exists loading_items_truck on public.loading_items (truck_id);

-- the name of whoever changed a row last, and a line in the item's log when its status changes
create or replace function public.loading_touch() returns trigger
language plpgsql security definer set search_path = public as $$
declare who text;
begin
  select coalesce(nullif(a.full_name, ''), p.full_name, p.email) into who
    from profiles p left join allowed_emails a on a.email = p.email where p.id = auth.uid();
  new.updated_at := now();
  new.updated_name := coalesce(who, new.updated_name);
  if tg_table_name = 'loading_items' and (tg_op = 'INSERT' or new.status is distinct from old.status
      or new.truck_id is distinct from old.truck_id or new.qty is distinct from old.qty) then
    new.log := coalesce(new.log, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'at', now(), 'by', who, 'status', new.status, 'qty', new.qty, 'truck', new.truck_id));
  end if;
  return new;
end;
$$;
drop trigger if exists loading_items_touch on public.loading_items;
create trigger loading_items_touch before insert or update on public.loading_items
  for each row execute function public.loading_touch();
drop trigger if exists loading_trucks_touch on public.loading_trucks;
create trigger loading_trucks_touch before insert or update on public.loading_trucks
  for each row execute function public.loading_touch();

-- the showroom the person picked in the app
create or replace function public.my_showroom() returns text
language sql stable security definer set search_path = public as $$
  select showroom from profiles where id = auth.uid();
$$;
revoke execute on function public.my_showroom() from public, anon;
grant execute on function public.my_showroom() to authenticated;

alter table public.loading_items enable row level security;
alter table public.loading_trucks enable row level security;

drop policy if exists "own showroom loading items" on public.loading_items;
create policy "own showroom loading items" on public.loading_items for all to authenticated
  using (public.is_staff() and (public.is_admin() or showroom = public.my_showroom()))
  with check (public.is_staff() and (public.is_admin() or showroom = public.my_showroom()));

drop policy if exists "own showroom trucks" on public.loading_trucks;
create policy "own showroom trucks" on public.loading_trucks for all to authenticated
  using (public.is_staff() and (public.is_admin() or showroom = public.my_showroom()))
  with check (public.is_staff() and (public.is_admin() or showroom = public.my_showroom()));

-- new tables in this project do not get table rights by themselves (applied live 2026-12-11)
grant select, insert, update, delete on public.loading_items, public.loading_trucks to authenticated;

-- an order bigger than the client needs (order 100 box, client needs 10, the rest is stock): 2026-12-11
alter table public.loading_items add column if not exists client_qty numeric check (client_qty is null or client_qty >= 0);
