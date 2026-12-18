-- Admin approval (Kirti 2026-12-18): every tile added to DispatchDesk (sent from SalesDesk or added in
-- DispatchDesk) waits for an admin's approval before the dispatch work starts. Applied live 2026-12-18.
alter table public.loading_items add column if not exists approved boolean not null default true;

-- the apps send new tiles with approved = false (a part split off an approved line stays approved);
-- only an admin can change approved afterwards
create or replace function public.dispatch_approval_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then new.approved := old.approved; end if;
  return new;
end;
$$;
create or replace trigger loading_items_approval before update on public.loading_items
  for each row execute function public.dispatch_approval_guard();
