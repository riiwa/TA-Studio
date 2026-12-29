// Static-version tests — no network, no credits, no browser needed.
// Run: node static/test-static.mjs
// Also run by .github/workflows/test-static.yml on every push.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import zlib from "node:zlib";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const html = readFileSync(new URL("./ta-studio.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1];
if (!script) throw new Error("no <script> block found in ta-studio.html");

let failures = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + "  " + name);
  if (!cond) failures++;
};

// 1. Script compiles (syntax check).
try {
  new vm.Script(script, { filename: "ta-studio.js" });
  check("script compiles", true);
} catch (e) {
  check("script compiles: " + e.message, false);
}

// 2. Tool catalog: 36 tools, 8 quote-required, no presets.
const toolNames = [...script.matchAll(/name:"([a-z0-9_]+)"/g)].map((m) => m[1]);
const tools = [...new Set(toolNames)];
check("36 tools in catalog (" + tools.length + ")", tools.length === 36);
check("Qwen Turbo T2I + Turbo Edit present",
  tools.includes("text2image_qwen_image_21_turbo") && tools.includes("image_edit_qwen_image_21_turbo"));
check("community_image_edit present (36th tool)",
  tools.includes("community_image_edit"));
check("8 quote-required tools", (script.match(/quote:true/g) || []).length === 8);
check("no preset/recipe names in static file", !/RREALISMAX|runRecipeTest|DEFAULT_NEGATIVE/i.test(script));

// 3. PNG parser: extract the png* functions and run them in a vm context.
const pngStart = script.indexOf("const PNG_SIG");
const pngEnd = script.indexOf("async function readPngFile");
if (pngStart < 0 || pngEnd < 0) throw new Error("PNG parser block not found in script");
const pngCode = script.slice(pngStart, pngEnd);
const ctx = vm.createContext({
  TextDecoder, Blob, Response, DecompressionStream,
  console, setTimeout,
});
vm.runInContext(pngCode + "\nthis.__png = { parsePngMetadata, pngMetadataFromTextChunks };", ctx);
const { parsePngMetadata, pngMetadataFromTextChunks } = ctx.__png;

function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type), data])) >>> 0);
  return Buffer.concat([len, Buffer.from(type), data, crc]);
}
function makePng(chunks) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(768, 0); ihdr.writeUInt32BE(1152, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr), ...chunks, pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
const gen = JSON.stringify({
  prompt: "a red cat on a beach", negativePrompt: "blurry, lowres",
  width: 768, height: 1152, steps: 10, cfgScale: 1, seed: "-1",
  ksamplerName: "er_sde", schedule: "beta",
  baseModel: { modelFileName: "rRealisMAX.safetensors", modelId: "1064989444349643580", baseModel: "KREA_2" },
  models: [{ type: "LORA", modelId: "1234567890123456789", weight: 0.8, modelFileName: "anime-lora.safetensors" }],
});
const wf = JSON.stringify({
  1: { class_type: "KSampler", inputs: { seed: 1286168329, steps: 10, cfg: 1, sampler_name: "er_sde", scheduler: "beta", denoise: 0.65, positive: ["2", 0], negative: ["3", 0] } },
  2: { class_type: "CLIPTextEncode", inputs: { text: "a red cat on a beach" } },
  3: { class_type: "CLIPTextEncode", inputs: { text: "blurry, lowres" } },
  4: { class_type: "EmptyLatentImage", inputs: { width: 768, height: 1152, batch_size: 1 } },
  5: { class_type: "CheckpointLoader", inputs: { ckpt_name: "rRealisMAX.safetensors" } },
});
const testPng = makePng([
  pngChunk("tEXt", Buffer.concat([Buffer.from("generation_data\0"), Buffer.from(gen), Buffer.from([0])])),
  pngChunk("tEXt", Buffer.concat([Buffer.from("prompt\0"), Buffer.from(wf)])),
  pngChunk("zTXt", Buffer.concat([Buffer.from("description\0\0"), zlib.deflateSync(Buffer.from("hello compressed world"))])),
]);
const emptyPng = makePng([]);

const m = await parsePngMetadata(new Uint8Array(testPng));
check("PNG: prompt from generation_data", m.prompt === "a red cat on a beach");
check("PNG: negative prompt", m.negative === "blurry, lowres");
check("PNG: workflow seed wins over requested -1", m.seed === "1286168329" && m.requestedSeed === "-1");
check("PNG: steps/CFG/sampler/scheduler/denoise", m.steps === 10 && m.cfg === 1 && m.sampler === "er_sde" && m.scheduler === "beta" && m.denoise === 0.65);
check("PNG: size + checkpoint + LoRA", m.width === 768 && m.height === 1152 && m.checkpointId === "1064989444349643580" && m.baseModel === "KREA_2" && m.loras.length === 1 && m.loras[0].weight === 0.8);
const mZ = await parsePngMetadata(new Uint8Array(makePng([
  pngChunk("zTXt", Buffer.concat([Buffer.from("description\0\0"), zlib.deflateSync(Buffer.from("hello compressed world"))])),
])));
check("PNG: zTXt decompresses", mZ.prompt === "hello compressed world");
const mE = await parsePngMetadata(new Uint8Array(emptyPng));
check("PNG: no text chunks -> hasMetadata=false, fields null", !mE.hasMetadata && mE.prompt === null);
const mN = await parsePngMetadata(new Uint8Array(Buffer.from("not a png")));
check("PNG: non-PNG -> isPng=false", !mN.isPng && !mN.hasMetadata);
const a = pngMetadataFromTextChunks(
  [{ keyword: "parameters", type: "tEXt", text: "a blue dog\nNegative prompt: blurry\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 42, Size: 512x768, Model: test-model" }],
  512, 768);
check("PNG: A1111 parameters", a.prompt === "a blue dog" && a.negative === "blurry" && a.steps === 20 && a.seed === "42" && a.checkpointName === "test-model");

// 4. Local storage + PNG reader are wired into the page.
check("IndexedDB layer present", /idbOpen|idbPut|idbGet|idbDelete|idbClear/.test(script) && /navigator\.storage\.estimate/.test(script));
check("PNG reader UI present", /pngFile|pngReadBtn|readPngFile/.test(script));
check("gallery stores outputs locally after generation", /storeLocally\(item\)/.test(script));
check("no live credentials in static file", !/ak_tensor_[A-Za-z0-9]{8,}/.test(script) && !/ak_tensorhub_[A-Za-z0-9]{8,}/.test(script) && !/ak_tusi_[A-Za-z0-9]{8,}/.test(script) && !/645954010620120176/.test(script));
check("no key logging", !/console\.log/.test(script));

// 5. Sites, pill, balance — run the pre-wiring script in a vm with
// DOM/localStorage/fetch stubs (no network, no credits, no browser).
const wireIdx = script.lastIndexOf("init();");
if (wireIdx < 0) throw new Error("init() call not found");
const appCode = script.slice(0, wireIdx); // everything except the final init() call
const store = new Map();
const localStub = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
function makeEl() {
  const cls = new Set();
  return {
    textContent: "", innerHTML: "", value: "", disabled: false, className: "",
    style: {},
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
    appendChild() {}, addEventListener() {}, querySelector() { return null; },
  };
}
const els = {};
const docStub = {
  getElementById: (id) => (els[id] ??= makeEl()),
  createElement: () => makeEl(),
  addEventListener() {},
};
let fetchMode = "ok";
const fetchStub = async () => {
  if (fetchMode === "402") return { status: 402, json: async () => ({ code: "402", message: "Insufficient credits for this task." }) };
  if (fetchMode === "403") return { status: 403, json: async () => ({ code: "403", message: "Forbidden" }) };
  if (fetchMode === "ok2") return { status: 200, json: async () => ({ code: "0", data: { site: "tensor", totalAvailableCredits: 999, dailyCredits: 50, dailyResetAt: 1767000000, purchasedCredits: 10, activityCredits: 0 } }) };
  return { status: 200, json: async () => ({ code: "0", data: { site: "tensor", totalAvailableCredits: 1234.5, dailyCredits: 100, dailyResetAt: 0, purchasedCredits: 0, activityCredits: 50 } }) };
};
const ctx5 = vm.createContext({
  localStorage: localStub, document: docStub, indexedDB: undefined,
  fetch: fetchStub, console, setTimeout, TextDecoder, Blob, Response, DecompressionStream,
});
vm.runInContext(appCode, ctx5);
const run5 = (code) => vm.runInContext(code, ctx5);

// 5a. Site routing table.
check("sites: TensorArt base is openapi.tensor.art",
  run5(`SITES.tensor.base`) === "https://openapi.tensor.art/openworks/v1");
check("sites: TensorHub base is api.tensorhub.art (not openapi)",
  run5(`SITES.tensorhub.base`) === "https://api.tensorhub.art/openworks/v1");
check("sites: Tusi base is openapi.tusiart.cn",
  run5(`SITES.tusi.base`) === "https://openapi.tusiart.cn/openworks/v1");
check("sites: prefixes ak_tensor_ / ak_tensorhub_ / ak_tusi_",
  run5(`SITES.tensor.prefix`) === "ak_tensor_"
  && run5(`SITES.tensorhub.prefix`) === "ak_tensorhub_"
  && run5(`SITES.tusi.prefix`) === "ak_tusi_");
check("sites: per-site localStorage keys",
  run5(`SITES.tensor.lsKey`) === "ta-studio-api-key-tensor"
  && run5(`SITES.tensorhub.lsKey`) === "ta-studio-api-key-tensorhub"
  && run5(`SITES.tusi.lsKey`) === "ta-studio-api-key-tusi");

// 5b. Prefix detection, longest-prefix-first.
check("siteOfKey: tensorhub wins over tensor",
  run5(`siteOfKey("ak_tensorhub_abc")`) === "tensorhub");
check("siteOfKey: tensor + tusi",
  run5(`siteOfKey("ak_tensor_abc")`) === "tensor" && run5(`siteOfKey("ak_tusi_abc")`) === "tusi");
check("siteOfKey: trims whitespace/newlines",
  run5(`siteOfKey("  \\n ak_tensor_abc \\n ")`) === "tensor");
check("siteOfKey: unknown -> null",
  run5(`siteOfKey("ak_foo")`) === null && run5(`siteOfKey("")`) === null);

// 5c. Key validation messages — exact wording, all six directions.
const SITE_LABELS = { tensor: "TensorArt", tensorhub: "TensorHub", tusi: "Tusi" };
for (const from of ["tensor", "tensorhub", "tusi"]) {
  for (const to of ["tensor", "tensorhub", "tusi"]) {
    if (from === to) continue;
    const expected = `This key starts with \`ak_${from}_\` — that's a ${SITE_LABELS[from]} key, but ${SITE_LABELS[to]} is selected. No request was sent. Switch to ${SITE_LABELS[from]}, or paste a ${SITE_LABELS[to]} key (\`ak_${to}_\`).`;
    check(`keySiteError: ${from} key + ${to} selected`,
      run5(`keySiteError("ak_${from}_x", "${to}")`) === expected);
  }
}
check("keySiteError: unknown prefix blocked",
  run5(`keySiteError("ak_foo_bar", "tensor")`) === "This key doesn't start with `ak_tensor_`, `ak_tensorhub_`, or `ak_tusi_`. Check for a missing character or a truncated paste — no request was sent.");
check("keySiteError: empty key is neutral, matching key passes",
  run5(`keySiteError("", "tensor")`) === null && run5(`keySiteError("ak_tensor_x", "tensor")`) === null);

// 5d. Balance formatting.
check("formatResetWIB: 0 -> dash, never 1970",
  run5(`formatResetWIB(0)`) === "—" && run5(`formatResetWIB(null)`) === "—");
const expReset = new Date(1767000000 * 1000).toLocaleString("en-GB", { timeZone: "Asia/Jakarta", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " WIB";
check("formatResetWIB: epoch renders in WIB",
  run5(`formatResetWIB(1767000000)`) === expReset);

// 5e. community_image_edit inputs: [prompt, checkpoint, image array, options].
run5(`curTool = TOOLS.find(t=>t.name==="community_image_edit"); form.prompt="edit this cat"; form.checkpointId="1234567890123456789"; form.resolution="2MP"; form.steps=25; form.cfg=1; form.sampler="euler"; form.scheduler="simple"; form.seed=""; form.loras=[]; refs=[{},{}]; globalThis.__out = buildInputs();`);
const imgEditOut = ctx5.__out;
check("image_edit inputs: [prompt, checkpoint, image array, options]",
  Array.isArray(imgEditOut) && imgEditOut.length === 4
  && imgEditOut[0].value === "edit this cat"
  && imgEditOut[1].value === "1234567890123456789"
  && imgEditOut[2].type === "ARRAY" && imgEditOut[2].value.length === 2
  && imgEditOut[3].value.resolution === "2MP"
  && !("width" in imgEditOut[3].value) && !("denoisingStrength" in imgEditOut[3].value));

// 5f. Pill: no key -> site + dash credits; tap opens site settings.
run5(`initSites();`);
check("pill: no key shows site + dash credits",
  els.pillSite.textContent === "TensorArt" && els.pillCredits.textContent === "— credits");
els.pillBody.onclick();
check("pill: tapping body opens site settings",
  els.siteModal.classList.contains("open"));
els.siteModal.classList.remove("open");

// 5g. Site switch updates the pill and re-checks that site's balance.
run5(`setSite("tusi");`);
check("site switch: pill updates, dash credits with no key",
  els.pillSite.textContent === "Tusi" && els.pillCredits.textContent === "— credits");
check("site switch: code re-checks the new site's balance",
  /function setSite[\s\S]*?void checkBalance\(s\)/.test(script));
check("generation finish re-checks balance",
  /saveGallery\(\); renderGallery\(\);[\s\S]{0,300}void checkBalance\(curSite, \{silent:true\}\)/.test(script));

// 5h. Balance check via stubbed fetch: pill, breakdown, persistence.
run5(`setSite("tensor"); setKey("tensor", "ak_tensor_testkey123");`);
fetchMode = "ok";
await run5(`checkBalance("tensor")`);
check("balance: pill shows total after check",
  els.pillCredits.textContent === "1,234.5 credits");
const bd = run5(`balanceBreakdownHtml(balances.tensor, "tensor")`);
check("balance: breakdown has daily/reset/purchased/activity + Anima warning",
  typeof bd === "string" && bd.includes("resets —") && bd.includes("spent first")
  && bd.includes("Anima draws purchased credits only"));
check("balance: last balance persisted per site",
  (store.get("ta-studio-balance-tensor") || "").includes("1234.5"));

// 5i. Pill refresh re-checks (stub returns a new total), no-key refresh opens settings.
fetchMode = "ok2";
els.pillRefresh.onclick({ stopPropagation() {} });
await new Promise((r) => setTimeout(r, 50));
check("pill refresh: re-checks balance immediately",
  els.pillCredits.textContent === "999 credits");
run5(`setSite("tusi");`);
els.siteModal.classList.remove("open");
els.pillRefresh.onclick({ stopPropagation() {} });
check("pill refresh with no key opens site settings",
  els.siteModal.classList.contains("open"));

// 5j. Error mapping: 402 not enough credits, 403 key doesn't work on this site.
run5(`setSite("tensor");`);
await new Promise((r) => setTimeout(r, 50)); // let the setSite-triggered check settle
fetchMode = "402";
await run5(`checkBalance("tensor")`);
check("balance: 402 maps to not-enough-credits",
  (run5(`balances.tensor.error`) || "").includes("Not enough credits"));
fetchMode = "403";
await run5(`checkBalance("tensor")`);
check("balance: 403 maps to key-doesnt-work-on-site",
  (run5(`balances.tensor.error`) || "").includes("doesn't work on"));

// 5k. Pill markup present in the page.
check("pill markup: site pill + refresh + modal",
  /id="pillBody"/.test(html) && /id="pillRefresh"/.test(html) && /id="pillCredits"/.test(html)
  && /id="siteModal"/.test(html) && /id="siteCards"/.test(html));
check("pill markup: no date, no username on the pill",
  !/pillLabel|todayLabel/.test(script));

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\nAll static-version checks passed.");
