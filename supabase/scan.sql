-- Quote from a client's list (2026-12-02). Anyone making a quote can upload photos or a PDF of a
-- client's or designer's product list. The scan-list function reads it with Claude (Anthropic's AI,
-- paid per use), scan_candidates() finds the likely products in our database for every line, and
-- Claude then picks the best one. The person checks every match on the phone before the quote is made.

-- The Anthropic key is kept with the other secrets (no one can read app_secrets from the app);
-- an admin pastes it once in Admin. Only the scan-list function reads it, with the service key.
create or replace function public.set_reading_key(p_key text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only admins can do this'; end if;
  if coalesce(trim(p_key), '') = '' then
    delete from app_secrets where key = 'anthropic_key';
  else
    insert into app_secrets (key, value) values ('anthropic_key', trim(p_key))
      on conflict (key) do update set value = excluded.value, updated_at = now();
  end if;
end;
$$;
revoke execute on function public.set_reading_key(text) from public, anon;
grant execute on function public.set_reading_key(text) to authenticated;

-- one row per call to Claude, so admins can see what reading lists costs each month
create table if not exists public.scan_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid default auth.uid() references auth.users on delete set null,
  step text not null,               -- 'read' or 'match'
  pages int,
  lines int,
  input_tokens int,
  output_tokens int,
  cost_usd numeric
);
alter table public.scan_log enable row level security;
create policy "admins see scan log" on public.scan_log for select to authenticated using (public.is_admin());
grant select on public.scan_log to authenticated;

-- for Admin: is a key saved, and this month's and last month's use
create or replace function public.scan_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when is_admin() then jsonb_build_object(
    'has_key', exists (select 1 from app_secrets where key = 'anthropic_key'),
    'month', (select jsonb_build_object('lists', count(*) filter (where step = 'read' and pages is not null), 'usd', coalesce(sum(cost_usd), 0))
              from scan_log where at >= date_trunc('month', now())),
    'last_month', (select jsonb_build_object('lists', count(*) filter (where step = 'read' and pages is not null), 'usd', coalesce(sum(cost_usd), 0))
              from scan_log where at >= date_trunc('month', now()) - interval '1 month' and at < date_trunc('month', now()))) end
$$;
revoke execute on function public.scan_status() from public, anon;
grant execute on function public.scan_status() to authenticated;

-- "K-28362IN-4-CP", "28362 IN 4CP" -> "28362in4cp": product codes without dashes, spaces and Kohler's K
create or replace function public.code_key(s text) returns text language sql immutable as $$
  select regexp_replace(regexp_replace(lower(coalesce(s, '')), '[^a-z0-9]', '', 'g'), '^k(?=\d)', '')
$$;
create index if not exists fittings_code_key on public.fittings (public.code_key(code) text_pattern_ops);

-- p_lines: [{kind: tile|fitting|other, brand, name, code, size, finish}] as read from the list.
-- Returns one entry per line: {tiles: [...], fits: [...], saved: [...]}, best first, up to 6 each.
-- Spelling mistakes are allowed (similar names, stock_spell's usual misspellings); a tile that comes
-- in the size and finish of the list ranks higher. "M tech" finish = Lux for Simero, Italian for Gryphon.
create or replace function public.scan_candidates(p_lines jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, extensions as $$
declare
  l jsonb;
  v_out jsonb := '[]';
  v_kind text; v_brand text; v_name text; v_code text; v_size text; v_finish text; v_q text; v_fin text;
  v_tiles jsonb; v_fits jsonb; v_saved jsonb;
begin
  if not is_staff() then return null; end if;
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]')) loop
    v_kind := coalesce(l->>'kind', 'tile');
    v_brand := nullif(trim(l->>'brand'), '');
    v_name := coalesce(l->>'name', '');
    v_code := code_key(l->>'code');
    v_size := stock_size(l->>'size');
    v_finish := lower(coalesce(l->>'finish', ''));
    if v_finish ~ 'm ?-?tech' then
      v_finish := case when v_brand = 'Simero' then 'lux' when v_brand ilike 'gryphon%' then 'italian' else v_finish end;
    end if;
    v_fin := finish_group(v_finish);
    v_tiles := '[]'; v_fits := '[]'; v_saved := '[]';

    -- tiles: similar name (spelling fixed), within the brand when the list says it
    v_q := stock_spell(stock_clean(v_name));
    if v_kind <> 'fitting' and length(v_q) >= 3 then
      perform set_config('pg_trgm.similarity_threshold', '0.25', true);
      perform set_config('pg_trgm.word_similarity_threshold', '0.5', true);
      select coalesce(jsonb_agg(c order by c.s desc), '[]') into v_tiles from (
        select t.id, t.brand, t.name, t.thumb_path,
          round((greatest(similarity(t.spell_name, v_q), word_similarity(t.spell_name, v_q) * 0.9)
            + case when v_brand is not null and t.brand = v_brand then 0.15 else 0 end
            + case when v_size is not null and exists (select 1 from offers o where o.tile_id = t.id and base_size(o.size) = v_size) then 0.12
                   when v_size is not null then -0.1 else 0 end
            + case when v_fin is not null and exists (select 1 from offers o where o.tile_id = t.id and finish_group(o.finish) = v_fin) then 0.05 else 0 end
            + case when v_finish <> '' and exists (select 1 from offers o where o.tile_id = t.id and lower(o.finish) like '%' || v_finish || '%') then 0.05 else 0 end
          )::numeric, 3) as s,
          (select jsonb_agg(jsonb_build_object('id', o.id, 'size', o.size, 'finish', o.finish) order by o.id) from offers o where o.tile_id = t.id) as offers
        from tiles t
        where (t.spell_name % v_q or v_q <% t.spell_name)
          and (v_brand is null or t.brand = v_brand or not exists (select 1 from tiles b where b.brand = v_brand))
        order by 5 desc limit 6) c;
      -- nothing in the brand written on the list: look in every brand
      if v_tiles = '[]' and v_brand is not null then
        select coalesce(jsonb_agg(c order by c.s desc), '[]') into v_tiles from (
          select t.id, t.brand, t.name, t.thumb_path,
            round(greatest(similarity(t.spell_name, v_q), word_similarity(t.spell_name, v_q) * 0.9)::numeric, 3) as s,
            (select jsonb_agg(jsonb_build_object('id', o.id, 'size', o.size, 'finish', o.finish) order by o.id) from offers o where o.tile_id = t.id) as offers
          from tiles t where t.spell_name % v_q or v_q <% t.spell_name
          order by 5 desc limit 6) c;
      end if;
    end if;

    -- bathroom fittings: the product code first, then a similar name
    if v_kind <> 'tile' then
      if length(v_code) >= 4 then
        select coalesce(jsonb_agg(c), '[]') into v_fits from (
          select f.id, f.brand, f.code, f.name, f.mrp, f.range, f.thumb_path, 1.0 as s
          from fittings f
          where code_key(f.code) like v_code || '%' and (v_brand is null or f.brand = v_brand)
          order by code_key(f.code) = v_code desc, length(f.code), f.code limit 6) c;
      end if;
      if jsonb_array_length(v_fits) < 3 and length(trim(v_name || ' ' || coalesce(l->>'code', ''))) >= 3 then
        v_q := lower(trim(coalesce(v_brand, '') || ' ' || coalesce(l->>'code', '') || ' ' || v_name));
        perform set_config('pg_trgm.word_similarity_threshold', '0.45', true);
        select v_fits || coalesce(jsonb_agg(c), '[]') into v_fits from (
          select f.id, f.brand, f.code, f.name, f.mrp, f.range, f.thumb_path,
                 round(word_similarity(v_q, f.search)::numeric, 3) as s
          from fittings f
          where v_q <% f.search and (v_brand is null or f.brand = v_brand)
            and not exists (select 1 from jsonb_array_elements(v_fits) x where (x->>'id')::bigint = f.id)
          order by 8 desc, f.thumb_path is not null desc, length(f.name) limit 6 - jsonb_array_length(v_fits)) c;
      end if;
    end if;

    -- products typed in by hand in earlier quotes
    if length(trim(v_name)) >= 3 then
      select coalesce(jsonb_agg(c), '[]') into v_saved from (
        select p.id, p.name, p.size, p.unit, p.rate, round(similarity(lower(p.name), lower(v_name))::numeric, 3) as s
        from saved_products p where similarity(lower(p.name), lower(v_name)) >= 0.35
        order by 6 desc limit 3) c;
    end if;

    v_out := v_out || jsonb_build_array(jsonb_build_object('tiles', v_tiles, 'fits', v_fits, 'saved', v_saved));
  end loop;
  return v_out;
end;
$$;
revoke execute on function public.scan_candidates(jsonb) from public, anon;
grant execute on function public.scan_candidates(jsonb) to authenticated;
