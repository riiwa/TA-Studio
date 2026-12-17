# TA Studio

A TensorArt image and video generation studio with a gallery to manage
generated outputs. Plain build — no presets, no seeded history, no bundled
generations. Bring your own TensorArt access key and your own checkpoints,
LoRAs, prompts and settings.

## What it does

- **35 TensorArt OpenAPI tools** — Text2Img, Img2Img, Edit, Video and
  Utilities, including community checkpoints by version ID, Qwen-Image 2.1
  (standard + Turbo, text-to-image and 1–10 image editing), Krea 2,
  MOSS-Image, Z-Image, Illustrious, Nano Banana 2, Wan 2.2 / 2.5 / 2.7,
  LTX 2.3, MiniMax-H3 (text / image / reference to video), background
  remover, upscaler, outpainting, live wallpaper, old-photo restore and
  watermark removal.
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
- **PNG metadata** — reads generation data from PNG text chunks on demand.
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

1. Import this repo as a TypeScript space in Muse (see `space.json`).
2. Get a TensorArt access key at <https://tensor.art/settings/access-key>
   and register it as the `custom.tensorart` connector (`Echo-Access-Key`
   header, host `openapi.tensor.art`). Optional: register
   `custom.civitai` the same way for Civitai link resolving.
3. Generate with your own key. Quote-required tools quote first; confirm
   the exact credits in the UI before running.

No credits are spent by importing, browsing, or opening the Studio.

## Project layout

```
client/src/        React app (App.tsx, tools.ts — the 35-tool catalog, viewer)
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
- The TensorArt API has no balance endpoint, so the Studio shows no live
  credit balance; per-generation quote costs are shown before you spend.
- API entitlement: non-Pro accounts allow max 3 LoRAs per generation;
  the Studio lets image generations pick up to 6 and surfaces the API
  entitlement error plainly instead of hard-capping.
- Tool list and defaults follow
  [Tensor-Art/tensorart-skills](https://github.com/Tensor-Art/tensorart-skills)
  (`tensorart-generate`, commit `d1922ef`, REQ-252, 2026-12-17) and the
  live `tool/list` catalog (35 tools).

## License

MIT — see [LICENSE](LICENSE).
