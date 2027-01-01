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
check("37 tools in catalog (" + tools.length + ")", tools.length === 37);
check("Qwen Turbo T2I + Turbo Edit present",
  tools.includes("text2image_qwen_image_21_turbo") && tools.includes("image_edit_qwen_image_21_turbo"));
check("community_image_edit present",
  tools.includes("community_image_edit"));
check("9 quote-required tools", (script.match(/quote:true/g) || []).length === 9);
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
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, f) => { if (f === undefined ? !cls.has(c) : f) cls.add(c); else cls.delete(c); } },
    appendChild() {}, prepend() {}, addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; },
  };
}
const els = {};
const docStub = {
  getElementById: (id) => (els[id] ??= makeEl()),
  createElement: () => makeEl(),
  querySelector: () => makeEl(),
  addEventListener() {},
};
let fetchMode = "ok";
let lastFetch = null;
const fetchStub = async (url, opts) => {
  lastFetch = { url: String(url), body: opts && opts.body ? JSON.parse(opts.body) : null };
  const u = String(url);
  if (u.includes("model/search")) return { status: 200, json: async () => ({ code: "0", data: { models: [{ modelId: "1111111111111111111", projectId: "2222222222222222222", name: "Test Checkpoint", author: "alice", type: "CHECKPOINT", coverUrl: "https://example.com/c.jpg", triggerWords: ["tw1", "tw2"], downloads: 100, runs: 50 }], nextCursor: "", hasMore: false, totalCount: "1" } }) };
  if (u.includes("model/detail")) return { status: 200, json: async () => ({ code: "0", data: { model: { modelId: "1111111111111111111", projectId: "2222222222222222222", name: "Test Checkpoint", author: "alice", type: "CHECKPOINT", triggerWords: ["tw1"], description: "A test model.", suggestedParams: { steps: 20, cfg: 7 }, files: [{ modelFileId: "9999999999999999999", filename: "model.safetensors", sizeBytes: 1048576, baseModel: "Illustrious" }], compatibleLoraFamilies: ["Illustrious"], requiresExplicitFileId: true } } }) };
  if (u.includes("task/cancel")) return { status: 200, json: async () => ({ code: "0", data: { taskId: "1234567890123456789", status: "CANCELED", alreadyCanceled: false, creditsRefunded: true } }) };
  if (u.includes("task/list")) return { status: 200, json: async () => ({ code: "0", data: { tasks: [{ taskId: "1234567890123456789", toolName: "community_text2image", status: "FINISH", credits: 1 }], nextCursor: "", hasMore: false } }) };
  if (u.includes("task/query")) return { status: 200, json: async () => ({ code: "0", data: { tasks: [{ taskId: "1234567890123456789", status: "FINISH", credits: 1.5, createdAt: 1767000000000, finishedAt: 1767000060000, outputs: [{ value: "https://example.com/o.png", seed: 42, width: 768, height: 1152, mimeType: "image/png", moderationStatus: "PASSED" }, { value: "", seed: 7, width: 512, height: 512, mimeType: "image/png", moderationStatus: "REVIEWING" }] }] } }) };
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
run5(`curTool = TOOLS.find(t=>t.name==="community_image_edit"); form.prompt="edit this cat"; form.checkpointId="1234567890123456789"; form.resolution="2MP"; form.aspect="auto"; form.steps=25; form.cfg=1; form.sampler="euler"; form.scheduler="simple"; form.seed=""; form.loras=[]; refs=[{},{}]; globalThis.__out = buildInputs();`);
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


// 6. v1.3: inpaint, community aspect/count/advanced, H3 sampler/scheduler,
//    mask validation, Models tab, task control, moderation gating.
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re ? re.test(e.message) : true; } };
const throws5 = (code, re) => { try { vm.runInContext(code, ctx5); return false; } catch (e) { return re ? re.test(e.message) : true; } };

// 6a. community_inpaint inputs.
run5(`curTool = TOOLS.find(t=>t.name==="community_inpaint"); form.prompt="fill this"; form.checkpointId="1234567890123456789"; form.checkpointModelFileId=""; form.width=768; form.height=1344; form.steps=10; form.cfg=1; form.sampler="euler"; form.scheduler="simple"; form.seed=""; form.denoise=0.75; form.maskBlur=4; form.aspect="auto"; form.loras=[]; form.clipSkip=1; form.sdVae=""; form.embeddings=[]; form.hiresFix=null; form.adetailer=[]; form.controlnets=[]; refs=[{},{}]; globalThis.__out = buildInputs();`);
const inp = ctx5.__out;
check("inpaint inputs: [prompt, checkpoint, image obj, mask obj, options]",
  Array.isArray(inp) && inp.length === 5
  && inp[0].value === "fill this" && inp[1].value === "1234567890123456789"
  && inp[2].value.__input === 0 && inp[2].value.shape === "object"
  && inp[3].value.__input === 1 && inp[3].value.shape === "object"
  && inp[4].value.denoisingStrength === 0.75 && inp[4].value.maskBlur === 4
  && inp[4].value.width === 768 && inp[4].value.height === 1344);
run5(`form.aspect="3:2"; globalThis.__out = buildInputs();`);
check("inpaint: non-auto aspect sends aspectRatio instead of width/height",
  ctx5.__out[4].value.aspectRatio === "3:2" && !("width" in ctx5.__out[4].value) && !("height" in ctx5.__out[4].value));
check("inpaint: denoise 0.05 throws, never clamped",
  throws5(`form.aspect="auto"; form.denoise=0.05; buildInputs();`, /Denoising strength must be 0\.1–1\.0/));
check("inpaint: maskBlur 99 throws",
  throws5(`form.denoise=0.75; form.maskBlur=99; buildInputs();`, /Mask blur must be 0–64/));
check("inpaint: 1 ref throws (needs exactly 2)",
  throws5(`form.maskBlur=4; refs=[{}]; buildInputs();`, /source \+ mask/));

// 6b. Community T2I aspect/count/advanced.
run5(`curTool = TOOLS.find(t=>t.name==="community_text2image"); form.prompt="a cat"; form.checkpointId="1234567890123456789"; form.checkpointModelFileId="5555555555555555555"; form.width=1024; form.height=1024; form.aspect="16:9"; form.count=2; form.steps=10; form.cfg=1; form.sampler="euler"; form.scheduler="simple"; form.seed=""; form.shift=1; form.negative=""; form.clipSkip=1; form.sdVae=""; form.embeddings=[]; form.hiresFix=null; form.adetailer=[]; form.controlnets=[]; form.loras=[]; refs=[]; globalThis.__out = buildInputs();`);
const t2i = ctx5.__out;
check("community T2I: aspectRatio + count + checkpointModelFileId",
  t2i.length === 3 && t2i[2].value.aspectRatio === "16:9" && t2i[2].value.count === 2
  && t2i[2].value.checkpointModelFileId === "5555555555555555555" && !("width" in t2i[2].value));
run5(`form.aspect="auto"; globalThis.__out = buildInputs();`);
check("community T2I: aspect auto keeps width/height",
  ctx5.__out[2].value.width === 1024 && ctx5.__out[2].value.height === 1024 && !("aspectRatio" in ctx5.__out[2].value));
run5(`form.clipSkip=3; form.sdVae="vae-x"; form.embeddings=[{modelId:"1234567890123456789", modelFileId:"9876543210987654321"}]; form.hiresFix={upscaler:"4x-UltraSharp", scale:2, secondPassSteps:20, denoisingStrength:0.5}; form.adetailer=[{model:"face_yolov8n", confidence:0.5, steps:20}]; form.controlnets=[{refIndex:0, model:"cn", module:"canny", weight:1, guidanceStart:0, guidanceEnd:1, controlMode:"Balanced", pixelPerfect:true}]; refs=[{},{}]; globalThis.__out = buildInputs();`);
const adv = ctx5.__out[2].value;
check("advanced: clipSkip/sdVae/embeddings/hiresFix/adetailer emitted",
  adv.clipSkip === 3 && adv.sdVae === "vae-x"
  && adv.embeddings.length === 1 && adv.embeddings[0].modelFileId === "9876543210987654321"
  && adv.hiresFix.upscaler === "4x-UltraSharp" && adv.hiresFix.scale === 2
  && adv.adetailer.args.length === 1 && adv.adetailer.args[0].model === "face_yolov8n");
check("advanced: controlnet input is an {__input, shape:object} ref, no invented URL",
  adv.controlnets.length === 1 && adv.controlnets[0].inputImage.__input === 0
  && adv.controlnets[0].inputImage.shape === "object" && !("url" in adv.controlnets[0].inputImage));
check("advanced: hiresFix on img2img throws",
  throws5(`curTool = TOOLS.find(t=>t.name==="community_img2img"); refs=[{}]; buildInputs();`, /hiresFix is only supported on community_text2image/));
check("advanced: 3 adetailer passes throws",
  throws5(`curTool = TOOLS.find(t=>t.name==="community_text2image"); form.hiresFix=null; form.adetailer=[{model:"a"},{model:"b"},{model:"c"}]; refs=[]; buildInputs();`, /at most 2 passes/));
check("advanced: controlnet with bad refIndex throws",
  throws5(`form.adetailer=[]; form.controlnets=[{refIndex:5, model:"cn", module:"canny", weight:1, guidanceStart:0, guidanceEnd:1}]; buildInputs();`, /picked reference image/));

// 6c. community_image_edit aspect/count.
run5(`curTool = TOOLS.find(t=>t.name==="community_image_edit"); form.prompt="edit"; form.checkpointId="1234567890123456789"; form.checkpointModelFileId=""; form.resolution="2MP"; form.aspect="auto"; form.count=3; form.steps=25; form.cfg=1; form.sampler="euler"; form.scheduler="simple"; form.seed=""; form.loras=[]; refs=[{},{}]; globalThis.__out = buildInputs();`);
check("edit: aspect auto -> resolution + count, no aspectRatio",
  ctx5.__out[3].value.resolution === "2MP" && ctx5.__out[3].value.count === 3 && !("aspectRatio" in ctx5.__out[3].value));
run5(`form.aspect="9:16"; globalThis.__out = buildInputs();`);
check("edit: explicit aspect -> aspectRatio, no resolution",
  ctx5.__out[3].value.aspectRatio === "9:16" && !("resolution" in ctx5.__out[3].value));
check("edit blurb: FLUX.2 Klein 4B/9B, 1–3 images, fixed denoise=1",
  /FLUX\.2 Klein 4B\/9B/.test(script) && /1–3 unique images/.test(script) && /fixed denoise=1/.test(script));

// 6d. H3 sampler/scheduler/checkpoint, Standard-only.
run5(`curTool = TOOLS.find(t=>t.name==="text2video_minimax_h3"); form.prompt="a clip"; form.mode="NORMAL"; form.resolution="768p"; form.aspect="16:9"; form.duration="5"; form.steps=15; form.sampler="deis"; form.scheduler="beta"; form.checkpointId="1234567890123456789"; form.checkpointModelFileId="5555555555555555555"; form.loras=[]; refs=[]; globalThis.__out = buildInputs();`);
const h3 = ctx5.__out[1].value;
check("H3 Standard: sampler/scheduler/checkpoint emitted",
  h3.sampler === "deis" && h3.scheduler === "beta" && h3.steps === 15
  && h3.checkpointModelId === "1234567890123456789" && h3.checkpointModelFileId === "5555555555555555555");
run5(`form.mode="FAST"; globalThis.__out = buildInputs();`);
check("H3 FAST: sampler/scheduler/checkpoint omitted",
  !("sampler" in ctx5.__out[1].value) && !("scheduler" in ctx5.__out[1].value) && !("checkpointModelId" in ctx5.__out[1].value));
run5(`form.mode="NORMAL"; form.resolution="1080p"; globalThis.__out = buildInputs();`);
check("H3 1080p: sampler/scheduler/checkpoint omitted",
  !("sampler" in ctx5.__out[1].value) && !("scheduler" in ctx5.__out[1].value) && !("checkpointModelId" in ctx5.__out[1].value));
run5(`form.resolution="768p"; form.sampler="euler_dy"; globalThis.__out = buildInputs();`);
check("H3 Standard: sampler outside the 5×4 list falls back to res_multistep",
  ctx5.__out[1].value.sampler === "res_multistep");
check("H3 5 samplers x 4 schedulers defined",
  run5(`H3_SAMPLERS.length`) === 5 && run5(`H3_SCHEDULERS.length`) === 4
  && run5(`H3_SAMPLERS.includes("res_multistep")`) && run5(`H3_SCHEDULERS.includes("simple")`));

// 6e. Mask header validation (pure, no canvas).
function makeMaskPng(w, h, colorType) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = colorType;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", ihdr), pngChunk("IEND", Buffer.alloc(0))]);
}
const grayMask = new Uint8Array(makeMaskPng(768, 1152, 0));
const grayAlphaMask = new Uint8Array(makeMaskPng(768, 1152, 4));
const rgbMask = new Uint8Array(makeMaskPng(768, 1152, 2));
const palMask = new Uint8Array(makeMaskPng(768, 1152, 3));
const smallMask = new Uint8Array(makeMaskPng(512, 512, 0));
const bigMask = new Uint8Array(makeMaskPng(2049, 2049, 0));
check("mask: grayscale PNG matching source passes",
  run5(`validateMaskHeader(new Uint8Array([${[...grayMask].join(",")}]), 768, 1152).ok`) === true);
check("mask: grayscale+alpha passes header check",
  run5(`validateMaskHeader(new Uint8Array([${[...grayAlphaMask].join(",")}]), 768, 1152).ok`) === true);
check("mask: RGB rejected as not grayscale",
  run5(`validateMaskHeader(new Uint8Array([${[...rgbMask].join(",")}]), 768, 1152).errors.join(" ")`).includes("grayscale"));
check("mask: palette PNG rejected (cannot verify grayscale from header)",
  run5(`validateMaskHeader(new Uint8Array([${[...palMask].join(",")}]), 768, 1152).errors.join(" ")`).includes("palette"));
check("mask: dimension mismatch rejected",
  run5(`validateMaskHeader(new Uint8Array([${[...smallMask].join(",")}]), 768, 1152).errors.join(" ")`).includes("match the source"));
check("mask: >2048px rejected",
  run5(`validateMaskHeader(new Uint8Array([${[...bigMask].join(",")}]), 2049, 2049).errors.join(" ")`).includes("2048"));
check("mask: pngMaskInfo reports colour type + channels",
  run5(`pngMaskInfo(new Uint8Array([${[...grayMask].join(",")}])).colorType`) === 0
  && run5(`pngMaskInfo(new Uint8Array([${[...grayAlphaMask].join(",")}])).channels`) === 2);

// 6f. Model search payload builder.
check("model search: H3 Hybrid -> baseModels, no --type",
  (() => { const p = run5(`buildModelSearchPayload({types:["H3 Hybrid"]})`); return Array.isArray(p.baseModels) && p.baseModels[0] === "MINIMAX_H3_COMFY" && !("modelTypes" in p); })());
check("model search: CHECKPOINT + LORA types uppercased",
  (() => { const p = run5(`buildModelSearchPayload({types:["checkpoint","lora"]})`); return JSON.stringify(p.modelTypes) === '["CHECKPOINT","LORA"]'; })());
check("model search: downloads sort rejected (not valid)",
  throws5(`buildModelSearchPayload({sort:"downloads"})`, /not a valid sort/));
check("model search: sort lowercased + query length enforced",
  run5(`buildModelSearchPayload({sort:"most_run"}).sort`) === "MOST_RUN"
  && throws5(`buildModelSearchPayload({query:"x".repeat(65)})`, /64 characters/));
check("model type normalize: case-insensitive, kind routing",
  run5(`normalizeModelType("checkpoint")`) === "CHECKPOINT"
  && run5(`modelKind({type:"lora"})`) === "lora"
  && run5(`modelKind({type:"EMBEDDING"})`) === "embedding"
  && run5(`modelKind({type:"Checkpoint"})`) === "checkpoint");

// 6g. useModel routing — LoRA/Embedding never land in checkpointId.
run5(`curTool = TOOLS.find(t=>t.name==="community_text2image"); form.checkpointId="sentinel"; form.checkpointModelFileId=""; form.loras=[]; form.embeddings=[];`);
check("useModel: LoRA goes to the LoRA list, checkpointId untouched",
  run5(`useModel({modelId:"1234567890123456789", type:"LoRA", name:"Test LoRA"})`) .includes("LoRA")
  && run5(`form.loras.length`) === 1 && run5(`form.loras[0].modelId`) === "1234567890123456789"
  && run5(`form.checkpointId`) === "sentinel");
check("useModel: duplicate LoRA rejected",
  throws5(`useModel({modelId:"1234567890123456789", type:"LoRA"})`, /Already selected/));
check("useModel: Embedding goes to the embeddings list (T2I only)",
  run5(`useModel({modelId:"1234567890123456790", type:"EMBEDDING", name:"Test Emb"})`).includes("Embedding")
  && run5(`form.embeddings.length`) === 1);
check("useModel: Embedding on a non-community tool throws",
  throws5(`curTool = TOOLS.find(t=>t.name==="text2image_qwen_image_21_turbo"); useModel({modelId:"1234567890123456791", type:"EMBEDDING"})`, /only work on community_text2image/));
run5(`curTool = TOOLS.find(t=>t.name==="community_text2image");`);
check("useModel: Checkpoint sets checkpointId + explicit fileId",
  run5(`useModel({modelId:"1234567890123456792", type:"CHECKPOINT", name:"Test CKPT", requiresExplicitFileId:true, files:[{modelFileId:"9999999999999999999"}]})`).includes("Checkpoint")
  && run5(`form.checkpointId`) === "1234567890123456792"
  && run5(`form.checkpointModelFileId`) === "9999999999999999999");

// 6h. Mocked fetch: model search/detail, cancel, list, query.
run5(`setSite("tensor"); setKey("tensor", "ak_tensor_testkey123");`);
fetchMode = "ok";
run5(`modelSearchState.query="illustrious"; modelSearchState.types=["H3 Hybrid"]; modelSearchState.sort="MOST_RUN";`);
await run5(`searchModels(false)`);
check("model search (mocked): H3 Hybrid payload + 1 result",
  lastFetch.body.baseModels && lastFetch.body.baseModels[0] === "MINIMAX_H3_COMFY" && !("modelTypes" in lastFetch.body)
  && lastFetch.body.sort === "MOST_RUN" && run5(`modelSearchState.totalCount`) === "1");
await run5(`loadModelDetail({modelId:"1111111111111111111", projectId:"2222222222222222222"})`);
check("model detail (mocked): projectId used, detail cached",
  lastFetch.body.projectId === "2222222222222222222"
  && run5(`modelDetailCache.name`) === "Test Checkpoint" && run5(`modelDetailCache.requiresExplicitFileId`) === true);
const cancelRes = await run5(`cancelTask("1234567890123456789")`);
check("cancel (mocked): CANCELED + credits refunded, idempotent shape",
  cancelRes.status === "CANCELED" && cancelRes.alreadyCanceled === false && cancelRes.creditsRefunded === true);
check("cancel: non-numeric task id throws",
  throws5(`buildCancelPayload("abc")`, /positive integer/));
check("list tasks: bad status throws",
  throws5(`buildListTasksPayload({status:"bogus"})`, /Unsupported task status/));
await run5(`loadTaskList(false)`);
check("list tasks (mocked): loads without error, no next page",
  run5(`taskListCursor`) === "");
const qTask = await run5(`loadTaskDetail("1234567890123456789")`);
check("task detail (mocked): credits + timestamps + outputs",
  qTask.credits === 1.5 && qTask.createdAt === 1767000000000
  && run5(`parseTaskOutputs(${JSON.stringify(qTask)}).length`) === 2);

// 6i. Moderation gating + markup.
check("moderation: REVIEWING/BLOCKED label, PASSED has none, empty URL kept",
  run5(`moderationLabel("REVIEWING")`) === "Under review"
  && run5(`moderationLabel("BLOCKED")`) === "Blocked"
  && run5(`moderationLabel("PASSED")`) === null
  && run5(`parseTaskOutputs({outputs:[{value:"", moderationStatus:"REVIEWING"}]})[0].url`) === "");
check("gallery: REVIEWING/BLOCKED outputs render no download link",
  /moderationStatus==="REVIEWING"/.test(script) && /moderationStatus==="BLOCKED"/.test(script)
  && /Under review/.test(script) && /never render a download link/i.test(script));
check("markup: Models tab (3rd tab) + recent tasks + job box present",
  /id="viewTabModels"/.test(html) && /id="modelsSec"/.test(html) && /id="taskList"/.test(html)
  && /id="jobBox"/.test(html) && /id="modelSort"/.test(html));
check("markup: header says 37 tools, sort has no downloads option",
  /37 tools/.test(html) && !/<option value="downloads"/.test(html));
check("runJob: REVIEWING outputs keep polling, cancel button present",
  /waiting for moderation review/.test(script) && /cancelJobBtn/.test(script) && /task\/cancel/.test(script));

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\nAll static-version checks passed.");
