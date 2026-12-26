-- Kohler pictures re-cut from the right row of the price book (tools/kohler_book_pictures.py, 2026-12-26).
-- Run AFTER pics/kohler/book/ is live on the app. Fixes the fittings rows (also other finishes that borrowed
-- the wrong picture) and the picture paths already saved inside quotations and selections.
create temp table kb as
  select distinct on (f.id) f.id, 'pics/kohler/book/' || c || '.jpg' img, 'pics/kohler/book/' || c || '_t.jpg' th
  from public.fittings f, unnest('{28362IN-2-0,28820IN-0,4108IN-0,32387IN-0,8297IN-0,28778IN-0,1527926,8703IN-1WH-0,30319IN-NA,28214-ASC-BL,26344IN-NA,26343T-NA,26342IN-NA,26341IN-NA,20740IN-A-NA,99924IN-CP,882IN-NA,75201IN-CP,5679IN-NA,25150IN-NA,25149IN-NA,26326T-CP,26324IN-CP,22310IN-CP,22308IN-CP,20137IN-CP,20138IN-CP,16346IN-CP,16347IN-CP,26318IN-CP,11623IN-CP,99054IN-CP,12067IN-CP,9038IN-CP,9040IN-CP,7120IN-CP,24740IN-0,45432IN-CP,20746IN-CP,30685IN-CP,75823IN-CP,99924IN-AF,26324IN-AF,26326T-AF,16346IN-AF,16347IN-AF,26318IN-AF,99054IN-AF,12067IN-AF,99035T-AF,26349W-9-BV,26324IN-BV,15399T-B-BV,16346IN-BV,26318IN-BV,12067IN-BV,9038IN-BV,26324IN-RGD,26326T-RGD,16346IN-RGD,16347IN-RGD,26318IN-RGD,12067IN-RGD,99035T-ZZ-RGD,99924IN-BL,26324IN-BL,26326T-BL,22447IN-BL,22446IN-BL,26318IN-BL,11628IN-BL,99035IN-BL,26324IN-BRD,26326IN-BRD,15399IN-B-BRD,16346IN-BRD,26318IN-BRD,12067IN-BRD,99035IN-BRD,17295T-CP,97905T-NA,97904T-NA,24199IN-C01-CP}'::text[]) c
  where f.brand = 'Kohler' and (f.code = c or f.image_path = 'fittings/kohler/' || c || '.jpg')
  order by f.id, f.code = c desc;
update public.fittings f set image_path = kb.img, thumb_path = kb.th from kb where kb.id = f.id;
update public.selections s set data = jsonb_set(s.data, '{areas}', (
  select jsonb_agg(jsonb_set(a, '{items}', coalesce((
    select jsonb_agg(case when it->>'kind' = 'fit' and kb.id is not null
                          then it || jsonb_build_object('image_path', kb.img, 'thumb_path', kb.th) else it end
                     order by o)
    from jsonb_array_elements(a->'items') with ordinality x(it, o)
    left join kb on kb.id::text = it->>'fid'), '[]'::jsonb)) order by ao)
  from jsonb_array_elements(s.data->'areas') with ordinality y(a, ao)))
where exists (select 1 from jsonb_array_elements(s.data->'areas') a, jsonb_array_elements(a->'items') it
              join kb on kb.id::text = it->>'fid' where it->>'kind' = 'fit');
