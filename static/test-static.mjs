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

// 2. Tool catalog: 35 tools, 7 quote-required, no presets.
const toolNames = [...script.matchAll(/name:"([a-z0-9_]+)"/g)].map((m) => m[1]);
const tools = [...new Set(toolNames)];
check("35 tools in catalog (" + tools.length + ")", tools.length === 35);
check("Qwen Turbo T2I + Turbo Edit present",
  tools.includes("text2image_qwen_image_21_turbo") && tools.includes("image_edit_qwen_image_21_turbo"));
check("7 quote-required tools", (script.match(/quote:true/g) || []).length === 7);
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
check("no live credentials in static file", !/ak_tensor_[A-Za-z0-9]{8,}/.test(script) && !/645954010620120176/.test(script));

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log("\nAll static-version checks passed.");
