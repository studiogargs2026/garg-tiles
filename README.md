# Garg Tiles

Phone app "SalesDesk" (shown as "SalesDesk by Garg"; was "Master View") for the Garg Studio and KP Enterprises sales teams: search tiles by name or photo, see catalog
pictures, sizes, finishes, packing and suggested selling price. Admins also see cost price.

- **App**: plain HTML/JS in this folder, served by GitHub Pages. Staff open the link and
  tap "Add to Home Screen".
- **Login, data, pictures**: Supabase project `garg-tiles`. Database rules are in
  `supabase/schema.sql`; cost prices are in `offer_costs`, readable by admins only.
- **Updates** (run by hand for now, from a Claude session; WORK is a scratch folder,
  DATA is `/mnt/project-files/tile-app/v2`):
  1. `tools/catalog_pictures.py LIST.tsv WORK` downloads the catalogs from Drive and pulls out every picture.
  2. `tools/match_pictures.py OLD_BUILD TILES.json WORK [yes|no]` picks each tile's full-quality picture.
  3. `tools/catalog_specs.py WORK` reads thickness and box weight from the packing tables.
  4. `tools/upload_pictures.py prepare WORK DATA OLD_BUILD`, then `send DATA` uploads the pictures.
  5. `tools/load_tiles.py TILES.json DATA` sends tiles, prices and suggested selling prices.
  Steps 4 (send) and 5 go through the `admin-upload` function and need `GARG_UPLOAD_TOKEN`:
  make one with `python3 -c "import secrets;print(secrets.token_urlsafe(32))"` and store its
  sha256 in `public.upload_tokens`.

**Photo search** (`photo.js`) runs a free picture model on the phone (ConvNeXt-Tiny via
onnxruntime-web, in `vendor/`), so no paid service is used. After pictures change, refresh the
catalog fingerprints (THUMBS = a folder of the bucket's 320px `thumb/` files, ~35 min on 4 CPUs):
`tools/photo_vectors.py vectors vendor/model/tile-match-v1.onnx THUMBS OUT`, then
`GARG_UPLOAD_TOKEN=... tools/photo_vectors.py send OUT`. Phones pick up the new fingerprints the
next time Photo is opened. Highlighter options come from `highlighter_thumbs()` in the database.

**Daily stock** (`stock.js`, database part in `supabase/stock.sql`): an admin taps "Garg stock file" or
"KP stock file" in Admin. The phone reads an Excel file (.xlsx; for the day-by-day register it takes the
newest STOCK column) or a PDF (pdf.js, `vendor/pdfjs/`),
shows the lines for a check, and `upload_stock` matches each stock name to a catalog tile by
similarity within the brand written in the name (size and finish help); other brands stay as written. Names it is not sure of are listed under "Stock names to check";
the admin's answer is kept in `stock_aliases` and used every day after. Staff see Garg + KP stock on
the Stock screen (size, finish, brand, minimum boxes, order) and on each tile, and "Make PDF" gives
the list with pictures.

No prices or catalog files are kept in this repository.

**Quote from a client's list** (`scan.js`, database part in `supabase/scan.sql`, function
`supabase/functions/scan-list`): on the Quotes or Selections list, "Make from a client's list" takes photos
or a PDF (pages are turned into pictures on the phone with pdf.js). The `scan-list` function sends them to
Claude (Anthropic API, model `claude-opus-5-5`, paid per use) to write out each product line, then
`scan_candidates()` finds likely tiles, fittings and hand-added products (spelling mistakes allowed, size and
finish weigh in, "M tech" = Lux for Simero / Italian for Gryphon), and Claude picks the best one or says it
is unsure. The person checks every line (other choices, "Not in the app", "Leave it out") before the
quotation is made. A product with no picture in the app takes the picture printed in the list, if any.
The Anthropic key is pasted once by an admin in Admin ("Reading client lists"), kept in `app_secrets`;
Admin also shows this month's cost from `scan_log`. Deploy: run `supabase/scan.sql`, deploy `scan-list`
with JWT checking off (it checks the person itself).
