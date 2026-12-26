# Re-cut Kohler pictures that were taken from the wrong row of the Kohler price book (2026-12-26).
#
# The first picture cut (Oct 2026) took a code's picture from the FIRST place the code shows in the book.
# Shower arms, valves, drains, seats etc. are first named in "Must order: ... K-26326T-CP" lines under
# a rain shower / trim / basin, so they got that product's picture (e.g. a rain shower for a shower arm).
# This cuts the picture from the row where the code stands in the CODE column instead.
#
# Usage: python3 -I tools/kohler_book_pictures.py <Kohler Price Book June'26.pdf> <repo dir>
# Writes pics/kohler/book/<code>.jpg + <code>_t.jpg and supabase/kohler_book_pictures.sql.
import json, re, sys
from pathlib import Path
import pymupdf as fitz
from PIL import Image, ImageChops

CODE = re.compile(r'K-([0-9A-Z]+(?:-[0-9A-Z]+)*)')
# rows whose model cell has no picture of its own (several codes share one picture): leave as they are
SKIP = {'82958', '1042534', '1063956', '24740IN-7', '24740IN-K4'}


def table_lines(page):
    W = page.rect.width
    ys = []
    for dr in page.get_drawings():
        for it in dr['items']:
            if it[0] == 'l':
                a, b = it[1], it[2]
                if abs(a.y - b.y) < 0.5 and min(a.x, b.x) < 0.15 * W and max(a.x, b.x) > 0.18 * W:
                    ys.append(a.y)
            elif it[0] == 're':
                r = it[1]
                if r.height < 2 and r.x0 < 0.15 * W and r.x1 > 0.18 * W:
                    ys.append(r.y0)
                elif r.x0 < 0.15 * W and r.x1 > 0.5 * W:  # grey heading / "Must order" bars
                    ys += [r.y0, r.y1]
    return sorted(set(ys))


def main(pdf, repo):
    doc = fitz.open(pdf)
    first, own = {}, {}
    for i, page in enumerate(doc):
        W = page.rect.width
        for w in page.get_text('words'):
            for m in CODE.finditer(w[4]):
                first.setdefault(m.group(1).rstrip(',.)/'), (i, w[1]))
        for b in page.get_text('dict')['blocks']:
            for line in b.get('lines', []):
                t = ''.join(s['text'] for s in line['spans']).strip()
                m = CODE.fullmatch(t)
                if m and 0.6 * W < line['bbox'][0] < 0.8 * W:
                    own.setdefault(m.group(1), (i, line['bbox']))
    wrong = [c for c, (pg, bb) in own.items()
             if first[c][0] < pg or (first[c][0] == pg and first[c][1] < bb[1] - 1)]
    out = Path(repo) / 'pics/kohler/book'
    out.mkdir(parents=True, exist_ok=True)
    done = []
    for code in wrong:
        if code in SKIP:
            continue
        pg, (x0, y0, x1, y1) = own[code]
        page = doc[pg]
        W = page.rect.width
        ys = table_lines(page)
        top = max([y for y in ys if y < y0 - 1], default=y0 - 60)
        bot = min([y for y in ys if y > y1 + 1], default=y1 + 60)
        cx0, cx1 = 0.062 * W, 0.198 * W
        ytxt = top  # skip the series name printed at the top of the model cell
        for b in page.get_text('blocks'):
            if b[2] < cx1 + 2 and b[0] > cx0 - 5 and b[1] >= top - 1 and b[3] < bot and b[3] - top < 20:
                ytxt = max(ytxt, b[3])
        pix = page.get_pixmap(clip=fitz.Rect(cx0 + 1, ytxt + 1, cx1 - 1, bot - 1), dpi=300)
        im = Image.frombytes('RGB', (pix.width, pix.height), pix.samples)
        ink = ImageChops.invert(im.convert('L').point(lambda v: 255 if v > 235 else 0)).getbbox()
        if not ink:
            print('no picture in row', code)
            continue
        im = im.crop((max(0, ink[0] - 10), max(0, ink[1] - 10), min(im.width, ink[2] + 10), min(im.height, ink[3] + 10)))
        # a leftover word (e.g. "Round") above the picture: cut at the first white band in the top third
        g = im.convert('L')
        white = [g.crop((0, y, im.width, y + 1)).getextrema()[0] > 235 for y in range(im.height // 3)]
        for y in range(15, len(white) - 15):
            if all(white[y:y + 15]) and not all(white[:y]):
                im = im.crop((0, y + 5, im.width, im.height))
                break
        big = im.copy(); big.thumbnail((400, 400)); big.save(out / f'{code}.jpg', quality=88)
        small = im.copy(); small.thumbnail((200, 200)); small.save(out / f'{code}_t.jpg', quality=85)
        done.append(code)
    arr = ','.join(done)
    sql = f"""-- Kohler pictures re-cut from the right row of the price book (tools/kohler_book_pictures.py, 2026-12-26).
-- Run AFTER pics/kohler/book/ is live on the app. Fixes the fittings rows (also other finishes that borrowed
-- the wrong picture) and the picture paths already saved inside quotations and selections.
create temp table kb as
  select distinct on (f.id) f.id, 'pics/kohler/book/' || c || '.jpg' img, 'pics/kohler/book/' || c || '_t.jpg' th
  from public.fittings f, unnest('{{{arr}}}'::text[]) c
  where f.brand = 'Kohler' and (f.code = c or f.image_path = 'fittings/kohler/' || c || '.jpg')
  order by f.id, f.code = c desc;
update public.fittings f set image_path = kb.img, thumb_path = kb.th from kb where kb.id = f.id;
update public.selections s set data = jsonb_set(s.data, '{{areas}}', (
  select jsonb_agg(jsonb_set(a, '{{items}}', coalesce((
    select jsonb_agg(case when it->>'kind' = 'fit' and kb.id is not null
                          then it || jsonb_build_object('image_path', kb.img, 'thumb_path', kb.th) else it end
                     order by o)
    from jsonb_array_elements(a->'items') with ordinality x(it, o)
    left join kb on kb.id::text = it->>'fid'), '[]'::jsonb)) order by ao)
  from jsonb_array_elements(s.data->'areas') with ordinality y(a, ao)))
where exists (select 1 from jsonb_array_elements(s.data->'areas') a, jsonb_array_elements(a->'items') it
              join kb on kb.id::text = it->>'fid' where it->>'kind' = 'fit');
"""
    (Path(repo) / 'supabase/kohler_book_pictures.sql').write_text(sql)
    print(len(wrong), 'wrong,', len(done), 'pictures written')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
