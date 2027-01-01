# TA Studio

A TensorArt image and video generation studio with a gallery to manage
generated outputs. Plain build — no presets, no seeded history, no bundled
generations. Bring your own TensorArt access key and your own checkpoints,
LoRAs, prompts and settings.

## Two ways to run it

- **(a) Fullstack Hatch-space version** — the React client in `client/`
  plus server actions in `server/` (see "How it works" below). Needs the
  Muse (Hatch) space runtime; the access key stays in the Muse Secure
  Vault.
- **(b) Static HTML version** — a single self-contained file,
  [`static/ta-studio.html`](static/ta-studio.html). No build step, no
  `npm install`, no server: open it in a browser or serve the `static/`
  folder with any static file server. It talks directly to the TensorArt
  OpenAPI from the browser, so any AI agent (or anyone) can use it as a
  drop-in implementation reference — the whole flow (tool catalog,
  quote-first, upload, create, poll, gallery) is plain readable
  JavaScript in one file.

Both versions cover the same 37 tools with the same defaults, and both
are plain: no presets, no seeded history, no bundled prompts.

## What it does

- **37 TensorArt / TensorHub / Tusi OpenAPI tools** — Text2Img, Img2Img, Edit, Video and
  Utilities, including community checkpoints by version ID, community
  checkpoint image editing (1–10 images, Qwen-Image-2.1 / FLUX.3-Image-Klein /
  FLUX.2 Klein 4B/9B) and community inpaint (mask-guided, source + mask),
  Qwen-Image 2.1 (standard + Turbo, text-to-image and 1–10 image editing), Krea 2,
  MOSS-Image, Z-Image, Illustrious, Nano Banana 2, Wan 2.2 / 2.5 / 2.7,
  LTX 2.3, MiniMax-H3 (text / image / reference to video, with community
  checkpoints and sampler/scheduler choice in Standard mode), background
  remover, upscaler, outpainting, live wallpaper, old-photo restore and
  watermark removal.
- **Models tab — search community models** (read-only, 0 credits).
  Search published Checkpoints, LoRAs, Embeddings and MiniMax-H3 Hybrid
  models with type / sort filters, inspect trigger words, author
  suggested parameters, usable files and compatible LoRA families, then
  "Use this checkpoint" — checkpoints go to the mode's checkpoint field,
  LoRAs to its LoRA list, embeddings to its embeddings list (with
  duplicate guards and per-mode caps). A model that needs an explicit
  file ID fills `checkpointModelFileId` / `modelFileId` automatically.
- **A custom checkpoint per mode.** Every mode that supports one has its
  own checkpoint field, kept separately per mode and per site: community
  T2I / Img2Img / Edit / Inpaint take any published checkpoint, and all
  three MiniMax-H3 video tools take a community / Hybrid checkpoint in
  Standard mode (NORMAL, 480p/768p) — fixed recipes (FAST, PIKA_FLEX,
  1080p) reject custom checkpoints, and the Studio says so instead of
  sending one. A checkpoint saved for a mode that currently cannot use
  it is flagged, never silently cleared.
- **Community controls** — aspect ratio presets (plus `auto`) and batch
  count (1–4) on community modes, and the open-source advanced controls
  on T2I / Img2Img: Clip Skip, whitelisted VAE, embeddings, Hires.fix
  (T2I only), ADetailer (1–2 passes) and ControlNet (from an attached
  reference image). Values are validated with named errors and never
  silently clamped or dropped — incompatible combinations are rejected
  at quote time with the reason shown.
- **MiniMax-H3 Standard controls** — in NORMAL 480p/768p, sampler
  (res_multistep / euler / dpmpp_2m / deis / euler_ancestral) and
  scheduler (simple / sgm_uniform / beta / normal) pickers, plus the
  custom checkpoint above. Fixed recipes lock their internal sampling
  and the pickers are hidden with the reason.
- **Task control** — cancel a queued TensorArt task from a running job
  (refunds pre-charged credits, idempotent), a Recent tasks list
  (read-only, 0 credits), and enriched result metadata on every output:
  credits actually charged, per-output seed / size / mime type /
  moderation status, fail code and message, task created/finished
  times. Outputs under review or blocked have no download link — the
  API withholds their file, and the Studio shows "Under review" /
  "Blocked" instead.
- **Three sites, one catalog.** The header pill switches between
  TensorArt, TensorHub and Tusi (key prefix decides the site and the
  endpoint; a key only works on its own site). The pill shows the active
  site and its credit balance, re-checked after every finished generation
  and on demand via the pill's refresh icon. The fullstack app holds no
  keys — generation goes through the agent bridge with the vault key and
  routing is validated bridge-side. The static version keeps one key per
  site in that browser's localStorage only, validates the prefix before
  any request is sent, and checks the balance with a direct
  `POST account/balance` call (read-only, 0 credits).
- **Quote-first generation.** Quote-required tools are quoted and confirmed
  (exact credits) before anything runs. Preset tools run at their estimated
  cost. Nothing is spent without a confirmed quote.
- **Gallery** — tile and list views (view mode remembered), aspect-ratio
  masonry tiles, hover actions on desktop, tap-to-expand on mobile,
  star / folder / download / delete, Remix, full-screen viewer with the
  real full-resolution original (zoom, rotate, pan, fit / 100%, reset),
  and a detail card with the full prompt, Task ID, credits, size, seed,
  steps, CFG and sampler — Close / Copy / Apply (Apply loads the prompt
  only).
- **Import earlier generations** — import your own earlier TensorArt
  outputs into the gallery. The seed list in `server/src/actions.ts`
  (`HISTORY`) ships empty; add your own entries there. Deleted imports
  stay deleted — import never resurrects them.
- **Civitai link resolve** — paste a Civitai model / image / post link and
  resolve it to the real file (`scripts/civitai_resolve.py`).
- **PNG metadata** — reads generation data from PNG text chunks on demand
  (in the static version too: the **PNG metadata** card, plus auto-read
  when a PNG is added as a reference).
- **Recipes** — save your own current setup as a named recipe. None are
  bundled.
- **Adjustable desktop workspace** — drag the workspace/gallery divider
  (no visible handle), collapse prompt / parameters / all, prompt area
  auto-collapses on scroll, view and list/tile choices persist.

## How it works

This is a **Muse (Hatch) TypeScript space**: a React client in `client/`,
server actions in `server/src/actions.ts`, schema in
`server/src/schema.ts`, Drizzle SQL migrations in `drizzle/`.

Generation goes through an agent bridge: quote/run actions spawn the
user's agent, which calls the TensorArt OpenAPI via the
`custom.tensorart` connector (the access key stays in the Muse Secure
Vault — it is never in this repo) and saves results back through the
artifact actions. Finished outputs are stored as artifact blobs (signed
TensorArt URLs expire), and the gallery manages those owned copies.

`scripts/ta_job.py` is the deterministic job runner the agent uses
(quote/run a payload, upload references, call the connector helper).
`scripts/civitai_resolve.py` resolves Civitai links via the
`custom.civitai` connector credential.

## Setup

### (a) Fullstack Hatch-space version

1. Import this repo as a TypeScript space in Muse (see `space.json`).
2. Get a TensorArt access key at <https://tensor.art/settings/access-key>
   and register it as the `custom.tensorart` connector (`Echo-Access-Key`
   header, host `openapi.tensor.art`). Optional: register
   `custom.civitai` the same way for Civitai link resolving.
3. Generate with your own key. Quote-required tools quote first; confirm
   the exact credits in the UI before running.

No credits are spent by importing, browsing, or opening the Studio.

### (b) Static HTML version

1. Open [`static/ta-studio.html`](static/ta-studio.html) directly in a
   browser, or serve the folder statically, e.g.
   `python3 -m http.server --directory static` then open
   <http://localhost:8000/ta-studio.html>. No build step, no
   dependencies.
2. Paste your TensorArt access key (top right, from
   <https://tensor.art/settings/access-key>) and click **Save key**.
   The key is stored **only** in that browser's `localStorage`, on your
   own device, and is sent only to `openapi.tensor.art` — nowhere else.
   Use **Forget** to remove it.
3. Pick a tool, write a prompt (used exactly as written — nothing is
   softened), add references if the tool needs them, then **Get quote**
   (quote-required tools) and confirm the exact credits, or
   **Generate** (preset tools run at their shown estimated cost).
4. The gallery (URLs + prompts) lives in the same browser's
   `localStorage`, and finished outputs are also saved **locally in
   IndexedDB** as image blobs, so the gallery keeps working after the
   signed TensorArt URLs expire. The Gallery header shows how much is
   stored locally (bytes used / quota); **Clear local images** deletes
   the local copies (gallery entries stay), **Clear gallery** removes
   everything. If IndexedDB is unavailable (e.g. private mode) the
   gallery falls back to URL-only behaviour and says so. Star / View
   (full-screen, zoom / rotate / fit / 100% / reset) / Remix / Copy
   prompt / Download / Delete are all in the gallery.
5. **PNG metadata** — the **PNG metadata** card reads generation data
   from a PNG file's text chunks (tEXt / iTXt / zTXt): TensorArt
   `generation_data`, ComfyUI workflow, or A1111 parameters — prompt,
   negative, seed, steps, CFG, sampler, scheduler, checkpoint, LoRAs,
   size — with Copy prompt / Copy negative / Copy all and **Apply
   prompt to workspace** (prompt only). It also auto-reads a PNG when
   you add it as a reference. Read on demand only, in the browser;
   nothing is uploaded. PNGs with no text chunks report "not
   recorded" and no values are invented.

What the static version does **not** include (fullstack-only): import
earlier generations, Civitai link resolving, saved recipes, folders,
and server-side storage. The API flow is identical:
`file/upload` → `task/quote` (quote-required tools) → `task` →
`task/query` polling, all direct browser calls with the
`Echo-Access-Key` header.

## Project layout

```
static/ta-studio.html   Static version — single self-contained file, all 37 tools
static/test-static.mjs   Node tests for the static version (script compiles,
                         37 tools, Models tab, per-mode checkpoints, H3
                         sampler/scheduler, inpaint + mask validation,
                         cancel/list, PNG parser, IndexedDB wiring, site pill,
                         balance helpers, no secrets);
                         run with `node static/test-static.mjs` (also
                         runnable in a GitHub Codespace). A GitHub Actions
                         workflow for it (`.github/workflows/test-static.yml`,
                         same command) could not be pushed with the token
                         used here — GitHub refuses workflow files from a
                         token without the `workflow` scope — so add that
                         file via the GitHub web UI if you want CI.
client/src/        React app (App.tsx, tools.ts — the 37-tool catalog, viewer, ModelsTab.tsx)
client/src/assets/ TA logo SVG
server/src/        actions.ts (all Studio actions; HISTORY array seeds imports), schema.ts, pngMetadata.ts
drizzle/           SQLite migrations (jobs, outputs, recipes, kv)
scripts/           ta_job.py (agent job runner), civitai_resolve.py
space.json         Space manifest (slug tensorart-studio)
icon.webp          Space icon (artist palette)
```

## Notes

- `@hatch/space-sdk` is provided by the Hatch runtime (`file:` dep in
  `package.json`); `lucide-react` is a plain npm dependency. No `bun.lock`
  is shipped — install in the space runtime.
- The header pill shows the active site's credit balance from
  `POST account/balance` (read-only, 0 credits): total available, daily
  (+ reset time in WIB), purchased and activity credits (spent first).
  Anima draws purchased credits only, so the Studio warns when the
  purchased balance is 0. The balance re-checks automatically after each
  finished generation.
- API entitlement: non-Pro accounts allow max 3 LoRAs per generation;
  the Studio lets image generations pick up to 6 and surfaces the API
  entitlement error plainly instead of hard-capping.
- Tool list and defaults follow
  [Tensor-Art/tensorart-skills](https://github.com/Tensor-Art/tensorart-skills)
  (`tensorart-generate`, commit `b2165a0`, v1.3, 2027-01-01) and the
  live `tool/list` catalog (37 tools, verified live on TensorArt and
  TensorHub 2027-01-01; Tusi unverified — no Tusi key registered).

## License

MIT — see [LICENSE](LICENSE).
