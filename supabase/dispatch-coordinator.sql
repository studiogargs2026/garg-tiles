-- Dispatch coordinator (Kirti 2026-12-18): one person who runs DispatchDesk for all 3 showrooms
-- without being an admin (no cost price, no staff list, no deleting). An admin adds them in
-- SalesDesk > Admin > Sales Executives with the role "Dispatch coordinator". Applied live 2026-12-18.

alter table public.allowed_emails drop constraint allowed_emails_role_check,
  add constraint allowed_emails_role_check check (role in ('admin', 'sales', 'dispatch'));
alter table public.profiles drop constraint profiles_role_check,
  add constraint profiles_role_check check (role in ('admin', 'sales', 'dispatch'));

create or replace function public.is_dispatch() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from allowed_emails a join auth.users u on lower(u.email) = a.email where u.id = auth.uid() and a.role = 'dispatch');
$$;
revoke execute on function public.is_dispatch() from public, anon;
grant execute on function public.is_dispatch() to authenticated;

-- extra policies (they add to the showroom ones): the coordinator sees and works on every showroom
create policy "dispatch coordinator orders" on public.dispatch_orders for all to authenticated
  using (public.is_dispatch()) with check (public.is_dispatch());
create policy "dispatch coordinator items" on public.loading_items for all to authenticated
  using (public.is_dispatch()) with check (public.is_dispatch());
create policy "dispatch coordinator trucks" on public.loading_trucks for all to authenticated
  using (public.is_dispatch()) with check (public.is_dispatch());
