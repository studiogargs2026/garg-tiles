-- Sales Executive names typed on any quotation or selection, for the drop-down on every phone
-- (Kirti 2026-12-27). A Sales Executive only reads their own quotes, so this gives the names alone.
create or replace function public.sales_names() returns table (name text, quotes bigint)
language sql stable security definer set search_path = public as $$
  select min(trim(data->>'salesman')), count(*)
  from selections
  where public.is_staff() and coalesce(trim(data->>'salesman'), '') <> ''
  group by upper(trim(data->>'salesman'))
  order by 1;
$$;
revoke execute on function public.sales_names() from public, anon;
grant execute on function public.sales_names() to authenticated;
