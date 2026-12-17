// PNG metadata reader — TensorArt / ComfyUI / A1111 generation data.
//
// TensorArt PNG outputs embed two tEXt chunks (verified 2026-12-16 on the
// user's real files):
//   generation_data — JSON: prompt, negativePrompt, size, steps, cfgScale,
//     seed ("-1" = random was requested), clipSkip, baseModel (checkpoint
//     modelId/modelFileId/modelFileName/baseModel family/hash), models[]
//     (LoRAs with modelId/modelFileId/weight/baseModel/hash), sdVae,
//     ksamplerName, schedule, guidance, displayPrompt, modelSamplingShift.
//     The JSON may have trailing data after the first value (a NUL byte in
//     the verified files), so it is parsed tolerantly: first JSON value wins.
//   prompt — ComfyUI workflow JSON: CLIPTextEncode(Remote) text, KSampler
//     (cfg/steps/seed — the ACTUAL seed used, even when generation_data
//     says "-1" — sampler/scheduler/ensd/denoise), EmptyLatentImage size,
//     LoraLoader strengths, VAELoader name, checkpoint loader name.
// Some PNGs have no text chunks at all (verified: the Dec 16 bathroom
// file). Those report hasMetadata=false and every field stays null — the
// UI labels them "not recorded" and keeps any manually recorded metadata.
//
// NOTE: client/src/pngMetadata.ts is a byte-identical copy (the client
// parses uploaded files for instant preview; the server re-parses the
// stored bytes authoritatively). Keep the two in sync.

export interface PngLora {
  name: string;
  modelId: string | null;
  modelFileId: string | null;
  weight: number | null;
  baseModel: string | null;
  hash: string | null;
  fileName: string | null;
}

export interface PngTextChunk {
  keyword: string;
  type: string; // tEXt | iTXt | zTXt
  text: string;
}

export interface PngMetadata {
  isPng: boolean;
  /** Any text chunk / pasted generation data was found at all. */
  hasMetadata: boolean;
  /** Generation fields (prompt/model/sampler/…) were extracted. */
  hasGenerationData: boolean;
  source: "png" | "pasted";
  width: number | null;
  height: number | null;
  prompt: string | null;
  negative: string | null;
  /** Workflow zeroed the negative conditioning (no negative prompt used). */
  negativeZeroed: boolean;
  displayPrompt: string | null;
  checkpointName: string | null;
  checkpointId: string | null;
  checkpointFileId: string | null;
  checkpointHash: string | null;
  /** Base model family, e.g. KREA_2. */
  baseModel: string | null;
  loras: PngLora[];
  steps: number | null;
  cfg: number | null;
  /** Actual seed used (workflow KSampler seed wins over a "-1" request). */
  seed: string | null;
  /** Seed as requested in generation_data ("-1" means random). */
  requestedSeed: string | null;
  sampler: string | null;
  scheduler: string | null;
  clipSkip: number | null;
  ensd: number | null;
  vae: string | null;
  workflowVae: string | null;
  guidance: number | null;
  shift: number | null;
  denoise: number | null;
  count: number | null;
  chunks: { keyword: string; type: string }[];
  otherText: PngTextChunk[];
  rawGenerationData: string | null;
  rawPromptWorkflow: string | null;
  checkedAt: string;
}

export function emptyPngMetadata(source: "png" | "pasted"): PngMetadata {
  return {
    isPng: false, hasMetadata: false, hasGenerationData: false, source,
    width: null, height: null, prompt: null, negative: null,
    negativeZeroed: false, displayPrompt: null,
    checkpointName: null, checkpointId: null, checkpointFileId: null,
    checkpointHash: null, baseModel: null, loras: [],
    steps: null, cfg: null, seed: null, requestedSeed: null,
    sampler: null, scheduler: null, clipSkip: null, ensd: null,
    vae: null, workflowVae: null, guidance: null, shift: null,
    denoise: null, count: null, chunks: [], otherText: [],
    rawGenerationData: null, rawPromptWorkflow: null,
    checkedAt: new Date().toISOString(),
  };
}

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? v as Record<string, unknown> : null;
const asString = (v: unknown): string | null =>
  typeof v === "string" && v !== "" ? v
    : typeof v === "number" && Number.isFinite(v) ? String(v) : null;
const asNumber = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) {
    return Number(v);
  }
  return null;
};
const seedString = (v: unknown): string | null => {
  const s = asString(v)?.trim();
  return s && /^-?\d+$/.test(s) ? s : null;
};

/**
 * Tolerant JSON parse: extract the FIRST JSON value and ignore any
 * trailing data (TensorArt's generation_data ends with a NUL byte; other
 * tools append junk). Returns null when no JSON value is present.
 */
export function parseFirstJson(text: string): unknown {
  const start = text.search(/[{[]/);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(text.slice(start, i + 1)); }
        catch { return null; }
      }
    }
  }
  // Unterminated (truncated) — try the whole remainder once.
  try { return JSON.parse(text.slice(start).replace(/\0.*$/s, "")); }
  catch { return null; }
}

function loraFromModel(m: Record<string, unknown>): PngLora {
  return {
    name: asString(m.name) ?? asString(m.modelFileName) ?? asString(m.label)
      ?? "LoRA",
    modelId: asString(m.modelId),
    modelFileId: asString(m.modelFileId),
    weight: asNumber(m.weight) ?? asNumber(m.strength_model)
      ?? asNumber(m.strength),
    baseModel: asString(m.baseModel),
    hash: asString(m.hash),
    fileName: asString(m.modelFileName) ?? asString(m.lora_name),
  };
}

/** generation_data JSON (TensorArt) and other flat generation JSON. */
function applyGenerationJson(meta: PngMetadata, raw: unknown): void {
  const g = asRecord(raw);
  if (!g) return;
  meta.prompt ??= asString(g.prompt) ?? asString(g.displayPrompt);
  meta.displayPrompt ??= asString(g.displayPrompt);
  meta.negative ??= asString(g.negativePrompt) ?? asString(g.negative)
    ?? asString(g.uc);
  meta.width ??= asNumber(g.width);
  meta.height ??= asNumber(g.height);
  meta.count ??= asNumber(g.imageCount) ?? asNumber(g.count)
    ?? asNumber(g.batch_size);
  meta.steps ??= asNumber(g.steps);
  meta.cfg ??= asNumber(g.cfgScale) ?? asNumber(g.cfg) ?? asNumber(g.scale);
  meta.requestedSeed ??= seedString(g.seed);
  meta.clipSkip ??= asNumber(g.clipSkip) ?? asNumber(g.clip_skip);
  meta.ensd ??= asNumber(g.ensd) ?? asNumber(g.ENSD);
  meta.vae ??= asString(g.sdVae) ?? asString(g.vae) ?? asString(g.VAE);
  meta.sampler ??= asString(g.ksamplerName) ?? asString(g.sampler)
    ?? asString(g.sampler_name);
  meta.scheduler ??= asString(g.schedule) ?? asString(g.scheduler);
  meta.guidance ??= asNumber(g.guidance);
  meta.shift ??= asNumber(g.modelSamplingShift) ?? asNumber(g.shift);
  meta.denoise ??= asNumber(g.denoisingStrength) ?? asNumber(g.denoise);

  const base = g.baseModel;
  const baseRec = asRecord(base);
  if (baseRec) {
    meta.checkpointName ??= asString(baseRec.modelFileName)
      ?? asString(baseRec.name) ?? asString(baseRec.label);
    meta.checkpointId ??= asString(baseRec.modelId);
    meta.checkpointFileId ??= asString(baseRec.modelFileId);
    meta.checkpointHash ??= asString(baseRec.hash);
    meta.baseModel ??= asString(baseRec.baseModel);
  } else if (typeof base === "string" && base) {
    // Some exports flatten baseModel to a name string.
    if (/^[A-Z0-9_]+$/.test(base)) meta.baseModel ??= base;
    else meta.checkpointName ??= base;
  }
  meta.checkpointName ??= asString(g.model) ?? asString(g.checkpoint)
    ?? asString(g.checkpointName);
  meta.checkpointId ??= asString(g.checkpointId) ?? asString(g.modelId);

  const models = Array.isArray(g.models) ? g.models : [];
  for (const entry of models) {
    const m = asRecord(entry);
    if (!m) continue;
    const type = asString(m.type)?.toUpperCase() ?? "";
    if (type === "LORA" || type === "") {
      if (type === "LORA") meta.loras.push(loraFromModel(m));
    } else if (type.includes("BASE") || type.includes("CHECKPOINT")) {
      meta.checkpointName ??= asString(m.modelFileName) ?? asString(m.label);
      meta.checkpointId ??= asString(m.modelId);
      meta.checkpointFileId ??= asString(m.modelFileId);
      meta.checkpointHash ??= asString(m.hash);
      meta.baseModel ??= asString(m.baseModel);
    }
  }
  const loras = Array.isArray(g.loras) ? g.loras : [];
  for (const entry of loras) {
    const m = asRecord(entry);
    if (m) meta.loras.push(loraFromModel(m));
  }
}

type WorkflowNode = { class_type?: string; inputs?: Record<string, unknown> };

function isWorkflow(v: unknown): v is Record<string, WorkflowNode> {
  const rec = asRecord(v);
  if (!rec) return false;
  return Object.values(rec).some((n) => {
    const node = asRecord(n);
    return !!node && typeof node.class_type === "string";
  });
}

/** ComfyUI workflow JSON (the PNG "prompt" chunk). */
function applyWorkflow(meta: PngMetadata, raw: unknown): void {
  if (!isWorkflow(raw)) return;
  const nodes = raw;
  const nodeOf = (link: unknown): WorkflowNode | null => {
    if (Array.isArray(link) && link.length > 0) {
      const id = String(link[0]);
      return nodes[id] ?? null;
    }
    return null;
  };
  // Resolve a conditioning link to its CLIP text, following zero-out and
  // combine nodes. Returns {text} or {zeroed:true}.
  const conditioningText = (
    link: unknown, depth: number,
  ): { text: string | null; zeroed: boolean } => {
    if (depth > 6) return { text: null, zeroed: false };
    const node = nodeOf(link);
    if (!node) return { text: null, zeroed: false };
    const inputs = node.inputs ?? {};
    const cls = node.class_type ?? "";
    if (cls.includes("ConditioningZeroOut")) return { text: null, zeroed: true };
    if (typeof inputs.text === "string" && cls.includes("CLIPTextEncode")) {
      return { text: inputs.text, zeroed: false };
    }
    if (cls.includes("ConditioningCombine") || cls.includes("ConditioningConcat")) {
      return conditioningText(inputs.conditioning_1 ?? inputs.conditioning, depth + 1);
    }
    if (inputs.conditioning) return conditioningText(inputs.conditioning, depth + 1);
    if (inputs.positive) return conditioningText(inputs.positive, depth + 1);
    return { text: null, zeroed: false };
  };

  const hadGenerationLoras = meta.loras.length > 0;
  for (const node of Object.values(nodes)) {
    const cls = node.class_type ?? "";
    const inputs = node.inputs ?? {};
    if (cls === "KSampler" || cls === "KSamplerAdvanced"
      || cls.includes("SamplerCustom")) {
      meta.steps ??= asNumber(inputs.steps);
      meta.cfg ??= asNumber(inputs.cfg);
      meta.sampler ??= asString(inputs.sampler_name);
      meta.scheduler ??= asString(inputs.scheduler);
      meta.denoise ??= asNumber(inputs.denoise);
      meta.ensd ??= asNumber(inputs.ensd);
      const seed = seedString(inputs.seed) ?? seedString(inputs.noise_seed);
      // The workflow seed is the seed actually used — it wins over a
      // requested "-1" (random) in generation_data.
      if (seed && seed !== "-1") meta.seed ??= seed;
      const pos = conditioningText(inputs.positive, 0);
      if (pos.text) meta.prompt ??= pos.text;
      const neg = conditioningText(inputs.negative, 0);
      if (neg.text) meta.negative ??= neg.text;
      if (neg.zeroed) meta.negativeZeroed = true;
    } else if (cls === "EmptyLatentImage" || cls === "EmptySD3LatentImage") {
      meta.width ??= asNumber(inputs.width);
      meta.height ??= asNumber(inputs.height);
      meta.count ??= asNumber(inputs.batch_size);
    } else if (cls.includes("LoraLoader")) {
      const name = asString(inputs.lora_name);
      const weight = asNumber(inputs.strength_model)
        ?? asNumber(inputs.strength_clip);
      // Only add workflow LoRAs when generation_data gave none (its
      // entries carry the real model IDs; workflow names are file names).
      if (name && !hadGenerationLoras) {
        meta.loras.push({
          name, modelId: null, modelFileId: null, weight,
          baseModel: null, hash: null, fileName: name,
        });
      }
    } else if (cls.includes("VAELoader")) {
      meta.workflowVae ??= asString(inputs.vae_name);
    } else if (cls.includes("CheckpointLoader")) {
      meta.checkpointName ??= asString(inputs.ckpt_name);
    } else if (cls.includes("CLIPSetLastLayer")) {
      const stop = asNumber(inputs.stop_at_clip_layer);
      if (stop != null) meta.clipSkip ??= Math.abs(stop);
    }
  }
  // No KSampler link resolved a prompt: take the first CLIP text encode.
  if (!meta.prompt) {
    for (const node of Object.values(nodes)) {
      if ((node.class_type ?? "").includes("CLIPTextEncode")
        && typeof node.inputs?.text === "string" && node.inputs.text) {
        meta.prompt = node.inputs.text;
        break;
      }
    }
  }
}

/** A1111 "parameters" text (also NovelAI Description/Comment handled by caller). */
function applyA1111(meta: PngMetadata, text: string): void {
  const negMarker = "\nNegative prompt:";
  const stepsMarker = /\nSteps:\s/;
  let promptPart = text;
  let rest = "";
  const negIdx = text.indexOf(negMarker);
  const stepsMatch = text.match(stepsMarker);
  if (negIdx >= 0) {
    promptPart = text.slice(0, negIdx);
    const after = text.slice(negIdx + negMarker.length);
    const m = after.match(stepsMarker);
    if (m?.index != null) {
      meta.negative ??= after.slice(0, m.index).trim() || null;
      rest = after.slice(m.index + 1);
    } else {
      meta.negative ??= after.trim() || null;
    }
  } else if (stepsMatch?.index != null) {
    promptPart = text.slice(0, stepsMatch.index);
    rest = text.slice(stepsMatch.index + 1);
  }
  if (promptPart.trim()) meta.prompt ??= promptPart.trim();
  if (!rest) return;
  const field = (label: string): string | null => {
    const m = rest.match(new RegExp(`(?:^|,\\s*)${label}:\\s*([^,]*)`));
    return m?.[1]?.trim() || null;
  };
  meta.steps ??= asNumber(field("Steps"));
  meta.sampler ??= field("Sampler");
  meta.scheduler ??= field("Schedule type");
  meta.cfg ??= asNumber(field("CFG scale"));
  meta.seed ??= seedString(field("Seed"));
  meta.clipSkip ??= asNumber(field("Clip skip"));
  meta.ensd ??= asNumber(field("ENSD"));
  meta.vae ??= field("VAE");
  meta.checkpointName ??= field("Model");
  meta.checkpointHash ??= field("Model hash");
  meta.denoise ??= asNumber(field("Denoising strength"));
  const size = field("Size")?.match(/(\d+)\s*x\s*(\d+)/);
  if (size) {
    meta.width ??= Number(size[1]);
    meta.height ??= Number(size[2]);
  }
}

function finalize(meta: PngMetadata): PngMetadata {
  // Requested seed becomes the seed when no actual workflow seed exists
  // and it is a real (non-negative) seed. "-1" stays random/empty.
  if (!meta.seed && meta.requestedSeed && meta.requestedSeed !== "-1") {
    meta.seed = meta.requestedSeed;
  }
  meta.hasGenerationData = !!(
    meta.prompt || meta.checkpointName || meta.checkpointId
    || meta.loras.length || meta.steps != null || meta.sampler
    || meta.seed || meta.rawGenerationData || meta.rawPromptWorkflow);
  if (meta.hasGenerationData) meta.hasMetadata = true;
  return meta;
}

const MAX_RAW = 20_000;
const cap = (s: string) => (s.length > MAX_RAW ? s.slice(0, MAX_RAW) : s);

/** Extract generation fields from decoded PNG text chunks. */
export function metadataFromTextChunks(
  chunks: PngTextChunk[], width: number | null, height: number | null,
): PngMetadata {
  const meta = emptyPngMetadata("png");
  meta.isPng = true;
  meta.width = width;
  meta.height = height;
  meta.chunks = chunks.map((c) => ({ keyword: c.keyword, type: c.type }));
  meta.hasMetadata = chunks.some((c) => c.text.trim() !== "");

  // generation_data first (richest), then the workflow, then the rest.
  const gen = chunks.find((c) => c.keyword === "generation_data");
  if (gen) {
    meta.rawGenerationData = cap(gen.text.replace(/\0+$/, ""));
    applyGenerationJson(meta, parseFirstJson(gen.text));
  }
  const workflow = chunks.find((c) => c.keyword === "prompt");
  if (workflow) {
    const parsed = parseFirstJson(workflow.text);
    if (isWorkflow(parsed)) {
      meta.rawPromptWorkflow = cap(workflow.text.replace(/\0+$/, ""));
      applyWorkflow(meta, parsed);
    } else if (workflow.text.trim()) {
      meta.prompt ??= workflow.text.trim();
    }
  }
  for (const chunk of chunks) {
    if (chunk === gen || chunk === workflow) continue;
    const key = chunk.keyword.toLowerCase();
    if (key === "parameters") {
      applyA1111(meta, chunk.text);
    } else if (key === "description") {
      meta.prompt ??= chunk.text.trim() || null;
    } else if (key === "comment") {
      const parsed = parseFirstJson(chunk.text);
      if (parsed) applyGenerationJson(meta, parsed);
      else meta.otherText.push({ ...chunk, text: cap(chunk.text) });
    } else if (key === "negative_prompt" || key === "negative") {
      meta.negative ??= chunk.text.trim() || null;
    } else if (key === "workflow") {
      const parsed = parseFirstJson(chunk.text);
      if (isWorkflow(parsed)) {
        meta.rawPromptWorkflow ??= cap(chunk.text.replace(/\0+$/, ""));
        applyWorkflow(meta, parsed);
      } else meta.otherText.push({ ...chunk, text: cap(chunk.text) });
    } else if (chunk.text.trim()) {
      meta.otherText.push({ ...chunk, text: cap(chunk.text) });
    }
  }
  return finalize(meta);
}

/**
 * Parse pasted generation data: a generation_data JSON, a ComfyUI
 * workflow JSON, an A1111 parameters block, or a plain prompt.
 */
export function parsePastedGenerationData(text: string): PngMetadata {
  const meta = emptyPngMetadata("pasted");
  const trimmed = text.trim();
  if (!trimmed) return meta;
  meta.hasMetadata = true;
  const parsed = parseFirstJson(trimmed);
  if (isWorkflow(parsed)) {
    meta.rawPromptWorkflow = cap(trimmed);
    applyWorkflow(meta, parsed);
  } else if (asRecord(parsed)) {
    meta.rawGenerationData = cap(trimmed);
    applyGenerationJson(meta, parsed);
    // A wrapper like {"generation_data": {...}} or {"prompt": {...workflow}}.
    const rec = asRecord(parsed)!;
    const innerGen = asRecord(rec.generation_data);
    if (innerGen) applyGenerationJson(meta, innerGen);
    if (isWorkflow(rec.prompt)) applyWorkflow(meta, rec.prompt);
  } else if (/\nSteps:\s/.test(trimmed) || trimmed.includes("Negative prompt:")) {
    applyA1111(meta, trimmed);
  } else {
    meta.prompt = trimmed;
  }
  return finalize(meta);
}

// ---- PNG chunk decoding -------------------------------------------------

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function decodeText(bytes: Uint8Array): string {
  // tEXt is nominally Latin-1, but TensorArt writes UTF-8 JSON into it.
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return decodeLatin1(bytes);
  }
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const DS = (globalThis as {
      DecompressionStream?: typeof DecompressionStream;
    }).DecompressionStream;
    if (!DS) return null;
    // zTXt / compressed iTXt use zlib (RFC 1950) = "deflate" here.
    const stream = new Blob([new Uint8Array(bytes).buffer as ArrayBuffer]).stream()
      .pipeThrough(new DS("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

async function decodeChunk(
  type: string, data: Uint8Array,
): Promise<PngTextChunk | null> {
  const nul = data.indexOf(0);
  if (nul < 0) return null;
  const keyword = decodeLatin1(data.subarray(0, nul));
  if (type === "tEXt") {
    return { keyword, type, text: decodeText(data.subarray(nul + 1)) };
  }
  if (type === "zTXt") {
    // keyword \0 compression-method(1) compressed-text
    const inflated = await inflate(data.subarray(nul + 2));
    return inflated
      ? { keyword, type, text: decodeText(inflated) }
      : { keyword, type, text: "" };
  }
  if (type === "iTXt") {
    // keyword \0 compFlag(1) compMethod(1) language \0 translated \0 text
    let pos = nul + 1;
    const compFlag = data[pos] ?? 0;
    pos += 2;
    const langEnd = data.indexOf(0, pos);
    if (langEnd < 0) return null;
    const transEnd = data.indexOf(0, langEnd + 1);
    if (transEnd < 0) return null;
    const raw = data.subarray(transEnd + 1);
    if (compFlag === 1) {
      const inflated = await inflate(raw);
      return inflated
        ? { keyword, type, text: decodeText(inflated) }
        : { keyword, type, text: "" };
    }
    return { keyword, type, text: decodeText(raw) };
  }
  return null;
}

/**
 * Parse a PNG file's text chunks (tEXt / iTXt / zTXt) into generation
 * metadata. Non-PNG bytes and PNGs without text chunks return
 * hasMetadata=false with every field null — never invented values.
 */
export async function parsePngMetadata(
  bytes: Uint8Array,
): Promise<PngMetadata> {
  const meta = emptyPngMetadata("png");
  if (bytes.length < 8
    || !PNG_SIGNATURE.every((b, i) => bytes[i] === b)) {
    return meta; // not a PNG
  }
  meta.isPng = true;
  let width: number | null = null;
  let height: number | null = null;
  const chunks: PngTextChunk[] = [];
  let offset = 8;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = decodeLatin1(bytes.subarray(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = Math.min(dataStart + length, bytes.length);
    if (type === "IHDR" && length >= 8) {
      width = view.getUint32(dataStart);
      height = view.getUint32(dataStart + 4);
    } else if (type === "tEXt" || type === "iTXt" || type === "zTXt") {
      const chunk = await decodeChunk(type, bytes.subarray(dataStart, dataEnd));
      if (chunk) chunks.push(chunk);
    }
    if (type === "IEND") break;
    offset = dataStart + length + 4; // data + CRC
  }
  const result = metadataFromTextChunks(chunks, width, height);
  result.checkedAt = meta.checkedAt;
  return result;
}
