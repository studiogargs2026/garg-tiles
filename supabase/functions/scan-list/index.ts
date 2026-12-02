// Quote from a client's list. The phone sends photos of the list (PDF pages are turned into
// pictures on the phone). Two steps, each its own call so neither runs too long:
//   op "read":  Claude reads the pictures and writes out every product line (area, brand, name,
//               code, size, finish, quantity, and where the product's picture is, if printed).
//   op "match": scan_candidates() in the database finds likely products for each line, and Claude
//               picks the best one, saying when it is not sure.
// Only signed-in Sales Executives and admins can use it. The Anthropic key is in app_secrets (an
// admin pastes it in Admin), or in the function's ANTHROPIC_API_KEY setting.
import { createClient } from "jsr:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk@1.8.0";

const MODEL = "claude-opus-5-5";
// US dollars per million tokens (input, output), for the monthly cost shown in Admin
const PRICE = { in: 4, out: 20 };
const MAX_PAGES = 4; // pictures per "read" call; the phone sends a long list in parts

// deno-lint-ignore no-explicit-any
type Db = any;
const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
};

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

// ---------- what Claude is asked ----------

const READ_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["client", "lines"],
  properties: {
    client: { type: "string", description: "Client or project name if the list shows one, else empty" },
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["area", "kind", "use", "text", "brand", "name", "code", "size", "finish", "qty", "unit", "page", "box"],
        properties: {
          area: { type: "string" },
          kind: { type: "string", enum: ["tile", "fitting", "other"] },
          use: { type: "string", enum: ["Wall", "Floor", "Highlighter", "Slab", "Other", ""] },
          text: { type: "string" },
          brand: { type: "string" },
          name: { type: "string" },
          code: { type: "string" },
          size: { type: "string" },
          finish: { type: "string" },
          qty: { type: "number" },
          unit: { type: "string", enum: ["sqft", "box", "pcs", "set", "rft", "bag", ""] },
          page: { type: "integer" },
          box: { type: "array", items: { type: "integer" } },
        },
      },
    },
  },
};

function readPrompt(brands: { tiles: string[]; fits: string[] }, area: string) {
  return `You read product lists for a tiles and bathroom fittings showroom in India (Garg's Studio, KP Enterprises, Garg & Sons). A client, architect or designer has sent the list in the pictures: printed, typed, handwritten, a screenshot, or a page of another shop's quotation. Write out every product line so it can be matched to the showroom's own products.

Our tile brands: ${brands.tiles.join(", ")}.
Our bathroom fitting and pipe brands: ${brands.fits.join(", ")}.

For each product line give:
- area: the room or area it is for (e.g. "Master Washroom", "Kitchen", "Living Room"), from the nearest heading above it. If none is shown, use "${area || "General"}" for the first lines.
- kind: "tile" for tiles, slabs, planks, mosaics, highlighters and decors; "fitting" for faucets, showers, WCs, basins, bathtubs, cisterns, accessories, pipes; "other" for anything else (adhesive, grout, labour...).
- use: for a tile, where it goes if the list says or makes it clear: Wall, Floor, Highlighter (also decor, feature wall, HL), Slab (kitchen counter), Other; else "".
- text: the line exactly as written.
- brand: the brand, written exactly as in our brand lists above when it is one of them (spelling mistakes and voice typing are common: "Cooler" = Kohler, "Jaguar"/"Jacquer" = Jaquar, "Sunheart" = Sunhearrt, "Timex" = Timex Ceramic, "Exotica" = Morson). Empty if the list does not say.
- name: the product name with spelling mistakes left as they are, without brand, size and finish.
- code: the product or article code if written (fittings often have one, e.g. "K-28362IN-4-CP", "ALD-CHR-135N"), else empty.
- size: as written (e.g. "600x1200", "2x4", "60x60 cm", "12x18"), else empty.
- finish: as written (gloss, matt, polished, satin, carving, lux, "M tech"...), else empty.
- qty and unit: the quantity and its unit (sqft, box, pcs, set, rft, bag). Use 0 and "" when no quantity is written. "nos" means pcs.
- page and box: if a picture of this product is printed next to the line (for example in another shop's quotation or a designer's sheet), the page number (1 = first picture you were sent) and the picture's corners [left, top, right, bottom] on that page, each from 0 to 1000 of the page width or height. Otherwise page 0 and an empty box.

Leave out headings, totals, taxes, transport, terms, and lines that are not products. Keep the order of the list. Do not invent products that are not written.`;
}

const MATCH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["picks"],
  properties: {
    picks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["line", "pick", "offer", "sure", "alts", "note"],
        properties: {
          line: { type: "integer" },
          pick: { type: "string" },
          offer: { type: "integer" },
          sure: { type: "boolean" },
          alts: { type: "array", items: { type: "string" } },
          note: { type: "string" },
        },
      },
    },
  },
};

const MATCH_PROMPT = `You match the lines of a client's product list to a tiles and bathroom fittings showroom's own products. For each line you get the line as read and the likely products from the showroom's database (ids starting with t = tile, f = bathroom fitting, s = product added by hand before).

Rules the showroom follows:
- Names on client lists often have small spelling mistakes. Match on what the product clearly is, not on exact letters.
- The same tile name often comes in several brands, sizes and finishes with different prices: always check brand, size and finish. Sizes: 600x1200 mm = 60x120 cm = 2x4 ft; 800x1600 = 80x160; 1200x2400 = 120x240 = 4x8 ft; 600x600 = 60x60 = 2x2 ft; 300x600 = 30x60 = 1x2 ft.
- "M tech" finish = Lux for Simero, Italian for Gryphon.
- Different colours are different products (Armani Grey and Armani Gris are two tiles).
- For a fitting, the product code is the strongest sign. A code that differs only in the finish part (e.g. -CP chrome, -BL black) is a different product: prefer the one with the same finish, and say so when unsure.

For every line give:
- line: the line number.
- pick: the id of the matching product (e.g. "t123", "f456", "s7"), or "" if none of the candidates is this product.
- offer: for a tile, the id of the size and finish (from its offers) that fits the line best; 0 if no size/finish is written and the tile has several, or for other products.
- sure: true only when you are confident it is the same product (and, for a tile, the right size/finish).
- alts: up to 3 other candidate ids worth showing the person when you are not sure, best first.
- note: a few plain words for the salesperson when something needs checking (e.g. "size not written", "list says 'Statuario', 6 brands have it"), else "".`;

// ---------- calling Claude ----------

async function apiKey() {
  const { data } = await admin.from("app_secrets").select("value").eq("key", "anthropic_key").maybeSingle();
  return data?.value || Deno.env.get("ANTHROPIC_API_KEY") || "";
}

async function ask(client: Anthropic, system: string, content: Anthropic.Beta.BetaContentBlockParam[], schema: object, effort: "low" | "medium") {
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    output_config: { effort, format: { type: "json_schema", schema } },
    messages: [{ role: "user", content }],
  } as Anthropic.Beta.MessageCreateParamsStreaming);
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") throw new Error("The reading service declined this list.");
  if (msg.stop_reason === "max_tokens") throw new Error("The list is too long to read at once. Send fewer pages at a time.");
  const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  return { out: JSON.parse(text), usage: msg.usage };
}

function cost(u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
  const input = u.input_tokens + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
  return { input, usd: (input * PRICE.in + u.output_tokens * PRICE.out) / 1e6 };
}

async function log(userId: string, step: string, pages: number | null, lines: number, usage: Anthropic.Beta.BetaUsage) {
  const c = cost(usage);
  await admin.from("scan_log").insert({ user_id: userId, step, pages, lines, input_tokens: c.input, output_tokens: usage.output_tokens, cost_usd: c.usd });
}

// ---------- the two steps ----------

async function readList(client: Anthropic, user: Db, userId: string, body: { pages: string[]; area?: string; first?: boolean }) {
  const pages = (body.pages || []).slice(0, MAX_PAGES);
  if (!pages.length) return reply({ error: "No pictures were sent." }, 400);
  const [{ data: tb }, { data: fb }] = await Promise.all([user.rpc("tile_filters"), user.rpc("fitting_brands")]);
  const tiles: string[] = tb?.brands || [];
  const fits: string[] = fb || [];
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  pages.forEach((p, i) => {
    content.push({ type: "text", text: `Page ${i + 1}:` });
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: p.replace(/^data:image\/\w+;base64,/, "") } });
  });
  content.push({ type: "text", text: "Write out every product line of this list." });
  const { out, usage } = await ask(client, readPrompt({ tiles, fits }, body.area || ""), content, READ_SCHEMA, "medium");
  await log(userId, "read", body.first ? pages.length : null, out.lines?.length || 0, usage);
  return reply(out);
}

type Line = { kind: string; text: string; brand: string; name: string; code: string; size: string; finish: string; qty: number; unit: string };

async function matchLines(client: Anthropic, user: Db, userId: string, body: { lines: Line[] }) {
  const lines = (body.lines || []).slice(0, 40);
  if (!lines.length) return reply({ lines: [] });
  const { data: cands, error } = await user.rpc("scan_candidates", { p_lines: lines });
  if (error || !cands) return reply({ error: "Could not look up our products: " + (error?.message || "no answer") }, 500);

  // what Claude sees: each line with its candidates, short
  const brief = lines.map((l, i) => {
    const c = cands[i] || {};
    const opts = [
      ...(c.tiles || []).map((t: any) => `t${t.id}: ${t.brand} ${t.name} [${(t.offers || []).map((o: any) => `${o.id}=${o.size || "?"} ${o.finish || ""}`.trim()).join("; ")}]`),
      ...(c.fits || []).map((f: any) => `f${f.id}: ${f.brand} ${f.code} ${f.name}${f.range ? " (" + f.range + ")" : ""} MRP ${f.mrp}`),
      ...(c.saved || []).map((s: any) => `s${s.id}: ${s.name}${s.size ? " " + s.size : ""} (added by hand before)`),
    ];
    return `Line ${i}: ${l.kind} | written "${l.text}" | brand "${l.brand}" name "${l.name}" code "${l.code}" size "${l.size}" finish "${l.finish}"\n${opts.length ? opts.map((o) => "  " + o).join("\n") : "  (no candidates found)"}`;
  }).join("\n\n");
  const { out, usage } = await ask(client, MATCH_PROMPT, [{ type: "text", text: brief }], MATCH_SCHEMA, "low");
  await log(userId, "match", null, lines.length, usage);

  // send back each line's candidates too, so the phone can show alternatives without asking again
  return reply({ picks: out.picks || [], candidates: cands });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const auth = req.headers.get("authorization") || "";
  const user: Db = createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  const [{ data: who }, { data: staff }] = await Promise.all([user.auth.getUser(auth.replace(/^Bearer /i, "")), user.rpc("is_staff")]);
  if (!who?.user || staff !== true) return reply({ error: "Please sign in again." }, 401);

  const key = await apiKey();
  if (!key) return reply({ error: "Reading lists is not switched on yet. An admin needs to add the reading key in Admin.", nokey: true }, 400);
  const client = new Anthropic({ apiKey: key, maxRetries: 2 });

  const body = await req.json().catch(() => ({}));
  try {
    if (body.op === "read") return await readList(client, user, who.user.id, body);
    if (body.op === "match") return await matchLines(client, user, who.user.id, body);
    return reply({ error: "unknown op" }, 400);
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return reply({ error: "The reading key is not right. An admin needs to check it in Admin.", nokey: true }, 400);
    if (e instanceof Anthropic.PermissionDeniedError) return reply({ error: "The reading account has no credit left. An admin needs to add credit." }, 400);
    if (e instanceof Anthropic.RateLimitError) return reply({ error: "Too many lists at once. Try again in a minute." }, 429);
    if (e instanceof Anthropic.APIError && /credit|billing/i.test(e.message)) return reply({ error: "The reading account has no credit left. An admin needs to add credit." }, 400);
    return reply({ error: "Could not read the list: " + (e instanceof Error ? e.message : String(e)) }, 500);
  }
});
