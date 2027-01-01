import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, bytesToBase64 } from "@hatch/space-sdk/client";
import { ClipboardPaste, Eye, FileSearch, Folder, Pencil, Trash2, Search } from "lucide-react";
import {
  TaArrowUp, TaAspectCustom, TaAspectLandscape, TaAspectPortrait, TaAspectSquare,
  TaBolt, TaCaption, TaCheck, TaChevronDown, TaChevronLeft,
  TaChevronRight, TaChevronUp, TaClose, TaCopy, TaDownload, TaGrid,
  TaHeadphones, TaHelp, TaImage, TaList, TaPlay, TaPlus, TaPlusCircle,
  TaRemix, TaShuffle, TaSparkle, TaSpinner, TaStar, TaSync, TaUpload, TaWand,
} from "./taIcons";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import {
  parsePngMetadata, parsePastedGenerationData, type PngMetadata,
} from "./pngMetadata";
import taLogo from "./assets/ta-logo.svg";
import { FullscreenImageViewer } from "./fullscreenViewer";
import {
TOOLS, GROUPS, DEFAULT_FORM, SITES, SITE_ORDER,
COMMUNITY_SAMPLERS, COMMUNITY_SCHEDULERS, QWEN_SAMPLERS, QWEN_SCHEDULERS,
H3_SAMPLERS, H3_SCHEDULERS, COMMUNITY_ASPECTS,
buildInputs, refTag, fmtCredits,
MAX_LORAS_IMAGE, MAX_LORAS_VIDEO, h3EffectiveSteps, h3FixedStepsNote,
  h3StepsAdjustable, normalizeH3Form, H3_STEPS_DEFAULT, H3_STEPS_MIN, H3_STEPS_MAX,
type FormState, type Group, type LoraRow, type RefFile, type Site, type ToolDef,
type EmbeddingRow, type HiresFixConfig, type ADetailerPass, type ControlNetEntry,
} from "./tools";
import { ModelsTab } from "./ModelsTab";

const FIELDS = actionFields<typeof Actions>();

type State = ApiResponse<typeof api, "getState">;
type Output = State["outputs"][number];
type Job = State["jobs"][number];

/** One row of the read-only recent-tasks list (list_tasks.py output). */
type RecentTask = {
  taskId?: string; toolName?: string; tool?: string; status?: string;
  credits?: number | string; createdAtMs?: number | string;
  finishedAtMs?: number | string; failCode?: string; failMessage?: string;
  moderationStatus?: string;
};

const uid = () => Math.random().toString(36).slice(2, 10);

// Enhance / Caption icons: real TensorArt artwork (taIcons.tsx) in the
// same dark tile — TaWand (tensor.art-64.svg, teal as on tensor.art) for
// Enhance Prompt, TaCaption (tensor.art-63.svg) for Image Captioning.
function WandIcon({ size = 22 }: { size?: number }) {
  return <TaWand size={size} className="text-[#65e4de]" />;
}
function CaptionIcon({ size = 22 }: { size?: number }) {
  return <TaCaption size={size} className="text-white/85" />;
}
const iconTileClass =
  "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-sky-500/50 bg-[#0b1226] shadow-[0_0_10px_rgba(56,189,248,0.25)] disabled:opacity-50";

/** Downscale an image (object/blob/artifact URL) to JPEG base64 for captioning. */
async function imageUrlToJpegBase64(url: string): Promise<string> {
  const blob = await (await fetch(url)).blob();
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, 1568 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx2d = canvas.getContext("2d");
  if (!ctx2d) throw new Error("Could not read that image in this browser.");
  ctx2d.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.9).split(",")[1] ?? "";
}
const fmtSize = (n: number) => n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

// ---- WebP gallery previews ----
// Every preview surface (grid, list, detail, reference picker, metadata
// view) shows a stored WebP derivative (max 1280px) for faster loading;
// the original PNG/full file is only fetched for Download, Remix
// references, PNG-metadata reads and the full-screen View viewer. Outputs without a preview yet show
// the original until the background converter below stores one.
const previewSrc = (o: Output) => o.previewUrl ?? o.url;
// Preview <img>s load eagerly, never loading="lazy": on mobile the gallery
// starts CSS-hidden behind the Workspace tab, and lazy images inside a
// display:none container often never trigger their load in webviews when
// the tab is shown — blank tiles, while the lightbox (eager, same URL)
// shows the image on tap. Previews are small WebPs, so eager is cheap.
// If a preview still fails to load, fall back once to the original file
// so the tile is never blank while the image exists.
const previewFallback = (o: Output) => (e: SyntheticEvent<HTMLImageElement>) => {
  const img = e.currentTarget;
  if (o.previewUrl && img.dataset.fallback !== "1") {
    img.dataset.fallback = "1";
    img.src = o.url;
  }
};
const PREVIEW_MAX_PX = 1280;
const PREVIEW_QUALITY = 0.82;

function canvasToWebp(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      // Some browsers silently fall back to PNG — only accept real WebP.
      (b) => resolve(b && b.type === "image/webp" ? b : null),
      "image/webp", PREVIEW_QUALITY);
  });
}

function scaledCanvas(w: number, h: number): HTMLCanvasElement {
  const scale = Math.min(1, PREVIEW_MAX_PX / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  return canvas;
}

/** WebP preview of an image blob, or a WebP poster frame of a video blob. */
async function makeWebpPreview(blob: Blob, kind: string): Promise<Blob | null> {
  try {
    if (kind === "video") {
      const url = URL.createObjectURL(blob);
      try {
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.preload = "auto";
        video.src = url;
        await new Promise<void>((resolve, reject) => {
          video.onloadeddata = () => resolve();
          video.onerror = () => reject(new Error("video load failed"));
        });
        const target = Math.min(0.5, (video.duration || 1) / 2);
        if (target > 0) {
          await new Promise<void>((resolve) => {
            video.onseeked = () => resolve();
            video.currentTime = target;
            setTimeout(resolve, 3000);
          });
        }
        if (!video.videoWidth || !video.videoHeight) return null;
        const canvas = scaledCanvas(video.videoWidth, video.videoHeight);
        const ctx2d = canvas.getContext("2d");
        if (!ctx2d) return null;
        ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);
        return await canvasToWebp(canvas);
      } finally { URL.revokeObjectURL(url); }
    }
    const bitmap = await createImageBitmap(blob);
    try {
      const canvas = scaledCanvas(bitmap.width, bitmap.height);
      const ctx2d = canvas.getContext("2d");
      if (!ctx2d) return null;
      ctx2d.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return await canvasToWebp(canvas);
    } finally { bitmap.close(); }
  } catch { return null; }
}

const blobToBase64 = async (blob: Blob) =>
  bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
const fmtDate = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

type ImportedMeta = {
  importedHistory?: boolean; sourceFile?: string; model?: string;
  width?: number; height?: number; steps?: number | null; stepsNote?: string | null;
  cfg?: number | null; seed?: string | null; sampler?: string | null; scheduler?: string | null;
  loras?: { name: string; weight?: number }[]; note?: string;
};
const importedMeta = (o: Output): ImportedMeta | null => {
  try {
    const m = JSON.parse(o.formJson) as ImportedMeta;
    return m.importedHistory ? m : null;
  } catch { return null; }
};
// ---- Original prompt / metadata (exactly as the user typed it) ----
// The API receives a normalized copy (newlines -> spaces, quotes ->
// apostrophes, backslashes -> slashes; see server cleanValue), but the
// gallery must show and copy the original text. It is stored in formJson
// as originalPrompt/originalNegative and in form.prompt/form.negative.
type OutputMeta = {
  prompt: string;
  negative: string;
  negativeApplies: boolean;
  form: Partial<FormState> | null;
  imported: ImportedMeta | null;
  png: PngMetadata | null;
};

/** PNG-embedded metadata stored on an output, if it has been read. */
function pngMetaOf(o: Output): PngMetadata | null {
  try {
    const parsed = JSON.parse(o.formJson) as { pngMetadata?: PngMetadata };
    return parsed.pngMetadata ?? null;
  } catch { return null; }
}

/**
 * Effective Remix form: recorded form, with the image's own PNG metadata
 * (actual checkpoint/LoRAs/size/steps/CFG/seed/sampler) filling in.
 */
function formWithPng(
  form: Partial<FormState> | null, png: PngMetadata | null,
): Partial<FormState> | null {
  if (!png?.hasGenerationData) return form;
  const base: Partial<FormState> = { ...(form ?? {}) };
  if (png.checkpointId) base.checkpointId = png.checkpointId;
  if (png.checkpointName && !base.checkpointName) {
    base.checkpointName = png.checkpointName;
  }
  if (png.width) base.width = png.width;
  if (png.height) base.height = png.height;
  if (png.steps != null) base.steps = png.steps;
  if (png.cfg != null) base.cfg = png.cfg;
  if (png.sampler) base.sampler = png.sampler;
  if (png.scheduler) base.scheduler = png.scheduler;
  if (png.seed) base.seed = png.seed;
  if (png.shift != null) base.shift = png.shift;
  const metaLoras = png.loras.filter((l) => l.modelId);
  if (metaLoras.length) {
    base.loras = metaLoras.map((l) => ({
      modelId: l.modelId!,
      name: base.loras?.find((e) => e.modelId === l.modelId)?.name || l.name,
      weight: l.weight ?? 0.8,
    }));
  }
  return base;
}

function parseOutputMeta(o: Output): OutputMeta {
  let parsed: Record<string, unknown> = {};
  try { parsed = JSON.parse(o.formJson) as Record<string, unknown>; } catch { parsed = {}; }
  const form = (parsed.form && typeof parsed.form === "object"
    ? parsed.form
    : typeof parsed.prompt === "string" ? parsed : null) as Partial<FormState> | null;
  const prompt = typeof parsed.originalPrompt === "string" ? parsed.originalPrompt
    : typeof form?.prompt === "string" ? form.prompt : o.prompt;
  const negative = typeof parsed.originalNegative === "string" ? parsed.originalNegative
    : typeof form?.negative === "string" ? form.negative
    : typeof parsed.negative === "string" ? parsed.negative : "";
  const png = (parsed.pngMetadata as PngMetadata | undefined) ?? null;
  const toolDef = TOOLS.find((t) => t.name === o.toolName);
  const negativeApplies = (!!toolDef
    && ((toolDef.variant === "community" && toolDef.name !== "community_image_edit") || !!toolDef.options?.negative))
    || !!png?.negative;
  return {
    prompt: prompt || png?.prompt || "",
    negative: negative || png?.negative || "",
    negativeApplies,
    form: formWithPng(form, png),
    imported: importedMeta(o),
    png,
  };
}

/**
 * Seed behaviour: empty = random (the default everywhere). A non-empty
 * digit string is a fixed seed. Remix copies the previous generation's
 * fixed seed into the Workspace, where the seed option shows
 * "Use fixed seed '<number>'" until the user clears it back to random.
 * Generations run with an empty seed have no recorded seed (the API picks
 * one internally and does not return it), so their remix stays random.
 */
function normalizeSeed(raw: unknown): string {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) return String(raw);
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) return raw.trim();
  return "";
}

/** Fixed seed recorded for an output, across every stored formJson shape. */
function seedOfOutput(o: Output): string {
  const meta = parseOutputMeta(o);
  const fromForm = normalizeSeed(meta.form?.seed);
  if (fromForm) return fromForm;
  const fromImported = normalizeSeed(meta.imported?.seed);
  if (fromImported) return fromImported;
  const fromPng = normalizeSeed(meta.png?.seed);
  if (fromPng) return fromPng;
  try {
    const parsed = JSON.parse(o.formJson) as Record<string, unknown>;
    return normalizeSeed(parsed.seed);
  } catch { return ""; }
}


// ---- Gallery filters (date / model / prompt / mode / LoRA / size / seed) ----
type DateRangeFilter = {
  startDate: string; // yyyy-mm-dd, local
  endDate: string;   // yyyy-mm-dd, local (same as start = one specific day)
  startTime: string; // HH:MM or "" = start of day
  endTime: string;   // HH:MM or "" = end of day
};
const dateKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parseDateKey = (key: string) => {
  const [y = 1970, m = 1, d = 1] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const fmtDateKey = (key: string) =>
  parseDateKey(key).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
const dateRangeLabel = (r: DateRangeFilter) => {
  const times = r.startTime || r.endTime
    ? ` ${r.startTime || "00:00"}–${r.endTime || "23:59"}` : "";
  return r.startDate === r.endDate
    ? `${fmtDateKey(r.startDate)}${times}`
    : `${fmtDateKey(r.startDate)} – ${fmtDateKey(r.endDate)}${times}`;
};
/** Inclusive [from, to] epoch bounds for a date-range filter, local time. */
function dateRangeBounds(r: DateRangeFilter): [number, number] {
  const from = parseDateKey(r.startDate);
  const [sh = 0, sm = 0] = (r.startTime || "00:00").split(":").map(Number);
  from.setHours(sh, sm, 0, 0);
  const to = parseDateKey(r.endDate);
  if (r.endTime) {
    const [eh = 23, em = 59] = r.endTime.split(":").map(Number);
    to.setHours(eh, em, 59, 999);
  } else to.setHours(23, 59, 59, 999);
  return [from.getTime(), to.getTime()];
}

type OutputFilterInfo = {
  model: string; mode: string; loras: string[]; size: string;
  prompt: string; negative: string; seed: string;
};
/** Filterable fields for one output, from its recorded metadata only. */
function outputFilterInfo(o: Output): OutputFilterInfo {
  const meta = parseOutputMeta(o);
  const f = meta.form;
  const imp = meta.imported;
  const toolDef = TOOLS.find((t) => t.name === o.toolName);
  const model = imp?.model || meta.png?.checkpointName
    || (toolDef?.variant === "community"
      ? (f?.checkpointName || f?.checkpointId || o.toolLabel)
      : o.toolLabel)
    || "Unknown model";
  const mode = toolDef?.group
    ?? (imp ? "Imported" : "Uploaded / other");
  const loraNames = new Set<string>();
  for (const l of meta.png?.loras ?? []) if (l.name) loraNames.add(l.name);
  for (const l of imp?.loras ?? []) if (l.name) loraNames.add(l.name);
  if (toolDef?.variant === "community" || toolDef?.variant === "qwenEdit") {
    for (const l of f?.loras ?? []) {
      if (l.name || l.modelId) loraNames.add(l.name || `LoRA ${l.modelId}`);
    }
  }
  const width = imp?.width ?? meta.png?.width ?? f?.width;
  const height = imp?.height ?? meta.png?.height ?? f?.height;
  let size = "";
  if (toolDef?.variant === "smart" && f) size = `${f.aspect ?? ""} · ${f.size ?? ""}`.trim();
  else if (toolDef?.variant === "h3" && f) size = `${f.resolution ?? ""} · ${f.aspect ?? ""}`.trim();
  else if (toolDef?.variant === "videoSimple" && f?.ratio) size = String(f.ratio);
  else if (toolDef?.name === "community_image_edit" && f) size = String(f.resolution ?? "");
  else if (width && height) size = `${width}×${height}`;
  return {
    model, mode, loras: [...loraNames], size,
    prompt: meta.prompt, negative: meta.negative,
    seed: normalizeSeed(f?.seed) || normalizeSeed(imp?.seed)
      || normalizeSeed(meta.png?.seed),
  };
}

/**
 * Exact aspect ratio of an output's preview, from recorded metadata, so
 * tile/list previews reserve their true shape before the file loads and
 * then show the whole image — portrait tall, landscape wide, never
 * cropped to a fixed tile. Only sources that actually describe the
 * output size are trusted: imported/PNG dimensions, the requested
 * width×height of community/preset tools, and the aspect/ratio select
 * of smart/H3/video/garment tools. Anything else (edit keeps the
 * reference ratio, "auto"/"Keep", utilities) returns undefined and the
 * loaded image's intrinsic ratio drives the height. Previews also use
 * object-contain, so even a slightly-off recorded size can never crop
 * or stretch the image.
 */
function outputAspectRatio(o: Output): string | undefined {
  const meta = parseOutputMeta(o);
  const w = meta.imported?.width ?? meta.png?.width;
  const h = meta.imported?.height ?? meta.png?.height;
  if (w && h) return `${w} / ${h}`;
  const f = meta.form;
  if (!f) return undefined;
  const toolDef = TOOLS.find((t) => t.name === o.toolName);
  const variant = toolDef?.variant;
  // community_image_edit records no width/height — its size is the
  // resolution budget, not a canvas the preview can trust.
  if ((variant === "community" || variant === "presetWH")
    && toolDef?.name !== "community_image_edit" && f.width && f.height)
    return `${f.width} / ${f.height}`;
  const ratioText = variant === "garment" ? f.garmentSize
    : variant === "videoSimple" || variant === "wallpaper" ? f.ratio
    : variant === "smart" || variant === "h3" ? f.aspect
    : undefined;
  const m = ratioText?.match(/^(\d+)\s*[:x]\s*(\d+)/);
  return m ? `${m[1]} / ${m[2]}` : undefined;
}

/**
 * Performance rule: PNG chunks are parsed ONLY when needed — recorded
 * metadata (job/import) is sufficient and is never re-read from the file.
 * A read is needed when nothing is cached yet and prompt, model, or seed
 * is missing from the recorded data. Once read, the result is cached in
 * formJson.pngMetadata and this returns false forever after.
 */
function pngMetadataNeeded(o: Output): boolean {
  if (o.kind !== "image") return false;
  const isPng = o.contentType === "image/png"
    || o.filename.toLowerCase().endsWith(".png");
  if (!isPng || pngMetaOf(o)) return false;
  const meta = parseOutputMeta(o);
  const hasModel = !!(meta.form?.checkpointId || meta.imported?.model
    || (o.toolName && o.toolName !== "uploaded_image"
      && o.toolName !== "imported_history"));
  return !meta.prompt || !hasModel || !seedOfOutput(o);
}

const toolSupportsSeed = (t: ToolDef) =>
  t.variant === "community" || t.variant === "qwenEdit" || !!t.options?.seed;

// Aspect Ratio presets + Custom. Custom is a real selectable option: it
// restores the last custom (non-preset) width×height from the saved
// configuration, falling back to 768×1344 when none has been used yet.
const ASPECT_PRESETS = [
  { label: "Portrait", w: 768, h: 1152, icon: TaAspectPortrait },
  { label: "Landscape", w: 1152, h: 768, icon: TaAspectLandscape },
  { label: "Square", w: 1024, h: 1024, icon: TaAspectSquare },
];
const FALLBACK_CUSTOM_SIZE = { width: 768, height: 1344 };
const isAspectPreset = (w: number, h: number) =>
  ASPECT_PRESETS.some((p) => p.w === w && p.h === h);
/** A remembered custom size, or null when missing/invalid/a preset size. */
function rememberedCustomSize(
  w: unknown, h: unknown,
): { width: number; height: number } | null {
  if (typeof w !== "number" || typeof h !== "number"
    || !Number.isFinite(w) || !Number.isFinite(h)) return null;
  const width = Math.min(2048, Math.max(64, Math.round(w)));
  const height = Math.min(2048, Math.max(64, Math.round(h)));
  return isAspectPreset(width, height) ? null : { width, height };
}

/** Original prompt for a job/output row, preferring formJson over the row. */
function originalPromptOf(rowPrompt: string, formJson: string): string {
  try {
    const parsed = JSON.parse(formJson) as Record<string, unknown>;
    if (typeof parsed.originalPrompt === "string") return parsed.originalPrompt;
    const form = parsed.form as Partial<FormState> | undefined;
    if (typeof form?.prompt === "string") return form.prompt;
    if (typeof parsed.prompt === "string") return parsed.prompt;
  } catch { /* fall through */ }
  return rowPrompt;
}

const nr = (v: string | number | null | undefined) =>
  v == null || v === "" ? "not recorded" : String(v);

/** PNG-embedded metadata lines for the detail view / copy text. */
function pngMetadataLines(o: Output, png: PngMetadata | null): string[] {
  const isPng = o.contentType === "image/png"
    || o.filename.toLowerCase().endsWith(".png");
  if (!png) {
    return isPng
      ? ["", "PNG metadata: not read yet — tap Read metadata to check this file's embedded generation data."]
      : [];
  }
  if (!png.hasMetadata) {
    return ["", png.source === "pasted"
      ? "Pasted generation data: nothing could be read from it."
      : "PNG metadata: none in this file (no text chunks) — showing the recorded/manual metadata above; anything missing is not recorded."];
  }
  if (!png.hasGenerationData) {
    return ["", `PNG metadata: text chunks found (${png.chunks.map((c) => `${c.keyword} ${c.type}`).join(", ")}) but no generation data in them — showing the recorded/manual metadata above.`];
  }
  const lines: string[] = ["", png.source === "pasted"
    ? "Pasted generation data:"
    : `PNG metadata (embedded in file${png.chunks.length ? `: ${png.chunks.map((c) => `${c.keyword} ${c.type}`).join(", ")}` : ""}):`];
  lines.push(`Checkpoint: ${nr(png.checkpointName)}${png.checkpointId ? ` · ID ${png.checkpointId}` : ""}`);
  lines.push(`Base model: ${nr(png.baseModel)}`);
  lines.push(png.loras.length
    ? `LoRAs: ${png.loras.map((l) => `${l.name}${l.modelId ? ` · ID ${l.modelId}` : ""}${l.weight != null ? ` @${l.weight}` : ""}`).join(", ")}`
    : "LoRAs: none recorded");
  lines.push(`Size: ${png.width && png.height ? `${png.width}×${png.height}` : "not recorded"}`);
  lines.push(`Steps: ${nr(png.steps)} · CFG: ${nr(png.cfg)}`);
  lines.push(`Seed: ${nr(png.seed)}${png.requestedSeed ? ` · requested ${png.requestedSeed}${png.requestedSeed === "-1" ? " (random)" : ""}` : ""}`);
  lines.push(`Sampler: ${nr(png.sampler)} · Scheduler: ${nr(png.scheduler)}`);
  lines.push(`Clip skip: ${nr(png.clipSkip)} · ENSD: ${nr(png.ensd)}`);
  lines.push(`VAE: ${nr(png.vae)}${png.workflowVae && png.workflowVae !== png.vae ? ` · workflow VAE ${png.workflowVae}` : ""}`);
  if (png.guidance != null) lines.push(`Guidance: ${png.guidance}`);
  if (png.shift != null) lines.push(`Sampling shift: ${png.shift}`);
  if (png.negativeZeroed && !png.negative) {
    lines.push("Negative prompt: none (workflow zeroed the negative conditioning)");
  }
  for (const other of png.otherText) {
    lines.push(`${other.keyword}: ${other.text.slice(0, 300)}`);
  }
  return lines;
}

/** Human-readable generation data, with prompt/negative verbatim on top. */
function metadataText(o: Output, folderName: string | null): string {
  const meta = parseOutputMeta(o);
  const f = meta.form;
  const imp = meta.imported;
  const toolDef = TOOLS.find((t) => t.name === o.toolName);
  const lines: string[] = [];
  lines.push("Prompt:", meta.prompt || "(no prompt recorded)", "");
  if (meta.negativeApplies || meta.negative) {
    lines.push("Negative prompt:", meta.negative || "(none)", "");
  }
  lines.push(`Model: ${o.toolLabel} (${o.toolName})`);
  if (imp?.model) lines.push(`Checkpoint / model: ${imp.model}`);
  else if (f?.checkpointName || f?.checkpointId) {
    if (toolDef?.variant === "community") {
      lines.push(`Checkpoint: ${f.checkpointName || "(unnamed)"}${f.checkpointId ? ` · ID ${f.checkpointId}` : ""}`);
    }
  }
  const loras = meta.png?.loras.length
    ? (f?.loras ?? []).filter((l) => l.modelId || l.name)
      .map((l) => `${l.name || "LoRA"}${l.modelId ? ` · ID ${l.modelId}` : ""} @${l.weight}`)
    : imp?.loras?.length
      ? imp.loras.map((l) => `${l.name}${l.weight != null ? ` @${l.weight}` : ""}`)
      : (f?.loras ?? []).filter((l) => l.modelId || l.name)
        .map((l) => `${l.name || "LoRA"}${l.modelId ? ` · ID ${l.modelId}` : ""} @${l.weight}`);
  if (loras.length) lines.push(`LoRAs: ${loras.join(", ")}`);
  const width = imp?.width ?? meta.png?.width ?? f?.width;
  const height = imp?.height ?? meta.png?.height ?? f?.height;
  if (width && height && toolDef?.variant !== "smart" && toolDef?.variant !== "h3"
    && toolDef?.variant !== "videoSimple" && toolDef?.name !== "community_image_edit") {
    lines.push(`Size: ${width}×${height}`);
  }
  if (toolDef?.variant === "smart" && f) lines.push(`Aspect: ${f.aspect ?? ""} · Size: ${f.size ?? ""}`);
  if (toolDef?.variant === "h3" && f) {
    lines.push(`Mode: ${f.mode ?? ""} · Resolution: ${f.resolution ?? ""} · Aspect: ${f.aspect ?? ""} · Duration: ${f.duration ?? ""}s`);
  }
  if (toolDef?.variant === "videoSimple" && f) {
    const parts = (toolDef.selects ?? []).map((s) => `${s.label}: ${String(f[s.key] ?? "")}`);
    if (parts.length) lines.push(parts.join(" · "));
  }
  if ((toolDef?.variant === "qwenEdit" || toolDef?.name === "community_image_edit") && f) lines.push(`Image size budget: ${f.resolution ?? ""}`);
  const sampler = imp?.sampler ?? meta.png?.sampler ?? f?.sampler;
  const scheduler = imp?.scheduler ?? meta.png?.scheduler ?? f?.scheduler;
  if (sampler && (imp || toolDef?.variant === "community" || toolDef?.variant === "qwenEdit" || toolDef?.options?.sampler)) {
    lines.push(`Sampler: ${sampler}${scheduler ? ` · Scheduler: ${scheduler}` : ""}`);
  }
  const steps = imp?.steps ?? meta.png?.steps
    ?? (toolDef?.variant === "h3" && f ? h3EffectiveSteps(toolDef.name, f as FormState) : f?.steps);
  if (steps != null && (imp || toolDef?.variant === "community" || toolDef?.variant === "qwenEdit" || toolDef?.variant === "h3")) {
    lines.push(`Steps: ${steps}`);
  } else if (imp?.stepsNote) lines.push(`Steps: ${imp.stepsNote}`);
  const cfg = imp?.cfg ?? meta.png?.cfg ?? f?.cfg;
  if (cfg != null && (imp || toolDef?.variant === "community" || toolDef?.variant === "qwenEdit")) {
    lines.push(`CFG: ${cfg}`);
  }
  const seed = imp?.seed ?? meta.png?.seed ?? f?.seed;
  if (seed) lines.push(`Seed: ${seed}`);
  if (meta.png?.requestedSeed === "-1" && meta.png.seed) {
    lines.push(`Requested seed: -1 (random) — actual seed above is from the workflow`);
  }
  if (toolDef?.name === "community_img2img" && f?.denoise != null) {
    lines.push(`Denoising strength: ${f.denoise}`);
  }
  if (f?.shift != null && (toolDef?.variant === "community" || toolDef?.options?.shift)) {
    lines.push(`Sampling shift: ${f.shift}`);
  }
  if (f?.count && f.count > 1) lines.push(`Count: ${f.count}`);
  if (o.credits != null) lines.push(`Credits: ${fmtCredits(o.credits)}`);
  if (o.actualCredits != null) lines.push(`Credits actually charged: ${fmtCredits(o.actualCredits)}`);
  if (o.moderationStatus) {
    lines.push(`Moderation: ${o.moderationStatus}${o.moderationStatus === "BLOCKED" ? " — output withheld, no download" : o.moderationStatus === "REVIEWING" ? " — still under review, download withheld" : ""}`);
  }
  if (o.failCode || o.failMessage) {
    lines.push(`Failed: ${[o.failCode, o.failSubCode].filter(Boolean).join(" / ")}${o.failMessage ? ` — ${o.failMessage}` : ""}`);
  }
  if (o.requestedDurationSeconds != null) lines.push(`Requested duration: ${o.requestedDurationSeconds}s`);
  if (o.createdAtMs != null) lines.push(`Task created: ${new Date(o.createdAtMs).toLocaleString()}`);
  if (o.finishedAtMs != null) lines.push(`Task finished: ${new Date(o.finishedAtMs).toLocaleString()}`);
  if (o.seed) lines.push(`Output seed: ${o.seed}`);
  if (o.width && o.height) lines.push(`Output size: ${o.width}×${o.height}`);
  lines.push(`Created: ${new Date(o.createdAt).toLocaleString()}`);
  lines.push(`File: ${o.filename} · ${fmtSize(o.sizeBytes)}`);
  lines.push(`Folder: ${folderName ?? "Unfiled"}`);
  if (imp) lines.push("Imported history: yes");
  if (imp?.note) lines.push(`Note: ${imp.note}`);
  lines.push(...pngMetadataLines(o, meta.png));
  return lines.join("\n");
}

/** Settings-only lines for the detail view (prompt/negative shown above). */
function settingsText(o: Output, folderName: string | null): string {
  const full = metadataText(o, folderName);
  const marker = full.indexOf("\nModel: ");
  return marker >= 0 ? full.slice(marker + 1) : full;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    throw new Error("no clipboard API");
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch { return false; }
  }
}

// ---- Last configuration (restored on reload, per tool/mode) ----
type LastConfig = {
  v: 1;
  site: Site;
  toolName: string;
  group: Group;
  form: FormState;
  formsByTool: Record<string, FormState>;
  showNegative: boolean;
  showAdvanced: boolean;
  savedAt: number;
};
const LAST_CONFIG_KEY = "ta-studio-last-config-v1";

function sanitizeForm(raw: unknown): FormState {
  const f = (raw && typeof raw === "object" ? raw : {}) as Partial<FormState>;
  const loras = Array.isArray(f.loras)
    ? f.loras.filter((l): l is LoraRow => !!l && typeof l === "object")
      .map((l) => ({
        modelId: typeof l.modelId === "string" ? l.modelId : "",
        name: typeof l.name === "string" ? l.name : "",
        weight: typeof l.weight === "number" && Number.isFinite(l.weight) ? l.weight : 0.8,
      })).slice(0, MAX_LORAS_IMAGE)
    : DEFAULT_FORM.loras;
  // Seed defaults to empty (random); only a recorded digit string is fixed.
  const width = typeof f.width === "number" && Number.isFinite(f.width)
    ? f.width : DEFAULT_FORM.width;
  const height = typeof f.height === "number" && Number.isFinite(f.height)
    ? f.height : DEFAULT_FORM.height;
  // Last custom ratio: a saved configuration already sitting on a custom
  // size is itself the last custom size (covers configs saved before
  // customWidth/customHeight existed); otherwise keep the remembered one
  // so Custom still restores it after a preset was picked.
  const custom = rememberedCustomSize(width, height)
    ?? rememberedCustomSize(f.customWidth, f.customHeight);
  return {
    ...DEFAULT_FORM, ...f, loras, seed: normalizeSeed(f.seed),
    width, height,
    customWidth: custom?.width, customHeight: custom?.height,
  };
}

function parseLastConfig(json: string | null | undefined): LastConfig | null {
  if (!json) return null;
  try {
    const raw = JSON.parse(json) as Partial<LastConfig>;
    const toolDef = TOOLS.find((t) => t.name === raw.toolName) ?? TOOLS[0]!;
    const formsByTool: Record<string, FormState> = {};
    if (raw.formsByTool && typeof raw.formsByTool === "object") {
      for (const [name, form] of Object.entries(raw.formsByTool)) {
        if (!TOOLS.some((t) => t.name === name)) continue;
        const clean = sanitizeForm(form);
        // Saved community img2img/edit/inpaint configs migrate aspect to
        // "auto": a stored "16:9" (the old default) would override the
        // tool's own size and the source aspect — these tools follow the
        // source image, same as fresh selections in selectTool.
        if (["community_img2img", "community_image_edit", "community_inpaint"].includes(name)) {
          clean.aspect = "auto";
        }
        formsByTool[name] = clean;
      }
    }
    for (const t of TOOLS) {
      if (t.variant === "h3" && formsByTool[t.name]) {
        formsByTool[t.name] = normalizeH3Form(formsByTool[t.name]!);
      }
    }
    const restored = sanitizeForm(raw.form ?? formsByTool[toolDef.name]);
    const form = toolDef.variant === "h3" ? normalizeH3Form(restored) : restored;
    formsByTool[toolDef.name] = form;
    return {
      v: 1,
      site: raw.site === "tensorhub" || raw.site === "tusi" ? raw.site : "tensor",
      toolName: toolDef.name,
      group: toolDef.group,
      form,
      formsByTool,
      showNegative: raw.showNegative !== false,
      showAdvanced: raw.showAdvanced === true,
      savedAt: typeof raw.savedAt === "number" ? raw.savedAt : 0,
    };
  } catch { return null; }
}

// ---- Site-scoped last configuration ----
// One saved configuration per site: switching sites restores that
// site's last tool/form instead of overwriting it. The same JSON shape
// is stored locally and in the server kv row, so it survives reloads
// and devices. A pre-change value (a bare LastConfig, no configs map)
// reads as that config's site entry.
type SiteConfigs = {
  v: 1;
  current: Site;
  savedAt: number;
  configs: Partial<Record<Site, LastConfig>>;
};
function parseSiteConfigs(json: string | null | undefined): SiteConfigs | null {
  if (!json) return null;
  try {
    const raw = JSON.parse(json) as Partial<SiteConfigs> & Partial<LastConfig>;
    if (raw.configs && typeof raw.configs === "object") {
      const configs: Partial<Record<Site, LastConfig>> = {};
      for (const [k, v] of Object.entries(raw.configs)) {
        if (k !== "tensor" && k !== "tensorhub" && k !== "tusi") continue;
        const parsed = parseLastConfig(JSON.stringify(v));
        if (parsed) configs[k as Site] = parsed;
      }
      if (!Object.keys(configs).length) return null;
      const current = raw.current === "tensorhub" || raw.current === "tusi" || raw.current === "tensor"
        ? raw.current
        : (Object.keys(configs)[0] as Site);
      return {
        v: 1, current,
        savedAt: typeof raw.savedAt === "number" ? raw.savedAt : 0,
        configs,
      };
    }
    const single = parseLastConfig(json);
    if (!single) return null;
    return { v: 1, current: single.site, savedAt: single.savedAt, configs: { [single.site]: single } };
  } catch { return null; }
}
function loadLocalSiteConfigs(): SiteConfigs | null {
  try { return parseSiteConfigs(localStorage.getItem(LAST_CONFIG_KEY)); }
  catch { return null; }
}
/** Config identity without savedAt, for change detection. */
function siteConfigsKey(m: SiteConfigs): string {
  const configs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m.configs)) {
    if (v) configs[k] = { ...v, savedAt: undefined };
  }
  return JSON.stringify({ v: m.v, current: m.current, configs });
}

/** An output whose moderation is REVIEWING or BLOCKED has no file to
    download (the API returns an empty URL) — never offer it a download. */
function moderationHeld(o: Output): boolean {
  return o.moderationStatus === "REVIEWING" || o.moderationStatus === "BLOCKED";
}

async function downloadOutput(o: Output) {
  if (moderationHeld(o)) return; // defense in depth — buttons hide it too
  const res = await fetch(o.url);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = o.filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function Label({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <span className="flex items-center gap-1 text-sm font-medium text-[var(--text)]">
      {children}
      {hint && <span title={hint} aria-label={hint}><TaHelp size={13} className="text-[var(--dim)]" /></span>}
    </span>
  );
}

function SliderRow({ label, hint, value, min, max, step, onChange, format }: {
  label: string; hint?: string; value: number; min: number; max: number; step: number;
  onChange: (v: number) => void; format?: (v: number) => string;
}) {
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <Label hint={hint}>{label}</Label>
        <input aria-label={label} type="number" className="!w-20 text-right" value={value}
          min={min} max={max} step={step}
          onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v))); }} />
      </div>
      <input aria-label={`${label} slider`} type="range" className="w-full" value={value}
        min={min} max={max} step={step} onChange={(e) => onChange(Number(e.target.value))} />
      {format && <p className="text-xs text-[var(--dim)]">{format(value)}</p>}
    </div>
  );
}

function SelectRow({ label, hint, value, values, onChange }: {
  label: string; hint?: string; value: string; values: string[]; onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <Label hint={hint}>{label}</Label>
      <select aria-label={label} className="mt-1" value={value} onChange={(e) => onChange(e.target.value)}>
        {values.map((v) => <option key={v} value={v}>{v}</option>)}
      </select>
    </label>
  );
}

function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="rounded-2xl bg-[var(--surface)] p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-semibold">{title}</h2>{right}
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

function LoraEditor({ loras, onChange, family, max }: {
  loras: LoraRow[]; onChange: (l: LoraRow[]) => void; family: string; max: number;
}) {
  const patch = (i: number, p: Partial<LoraRow>) =>
    onChange(loras.map((l, j) => (j === i ? { ...l, ...p } : l)));
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <Label hint={`LoRAs must match the ${family} family. Up to ${max} slots here; non-Pro API entitlement is 3, so quoting 4-6 may be rejected until Pro.`}>
          LoRA · {family}
        </Label>
        <span className="text-xs text-[var(--dim)]">{loras.length}/{max}</span>
      </div>
      {loras.map((l, i) => (
        <div key={i} className="rounded-xl bg-[var(--surface2)] p-3 space-y-2">
          <div className="flex items-center gap-2">
            <input aria-label={`LoRA ${i + 1} name`} type="text" placeholder="LoRA name (for your reference)"
              value={l.name} onChange={(e) => patch(i, { name: e.target.value })} />
            <button type="button" aria-label={`Remove LoRA ${i + 1}`} className="shrink-0 rounded-lg p-2 text-[var(--dim)] hover:text-[var(--danger)]"
              onClick={() => onChange(loras.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
          </div>
          <input aria-label={`LoRA ${i + 1} model version ID`} type="text" inputMode="numeric"
            placeholder="Model version ID (64-bit, digits)" value={l.modelId}
            onChange={(e) => patch(i, { modelId: e.target.value.replace(/[^\d]/g, "") })} />
          <input aria-label={`LoRA ${i + 1} model file ID`} type="text" inputMode="numeric"
            placeholder="Model file ID (only for multi-file versions)" value={l.modelFileId ?? ""}
            onChange={(e) => patch(i, { modelFileId: e.target.value.replace(/[^\d]/g, "") || undefined })} />
          <SliderRow label="Weight" hint="LoRA strength, -2 to 2. 0.8 is a safe default."
            value={l.weight} min={-2} max={2} step={0.05} onChange={(v) => patch(i, { weight: v })} />
        </div>
      ))}
      <button type="button" disabled={loras.length >= max}
        className="w-full rounded-xl border border-[var(--border)] py-2 text-sm font-medium disabled:opacity-40"
        onClick={() => onChange([...loras, { modelId: "", name: "", weight: 0.8 }])}>
        Add LoRA
      </button>
      {max > 3 && loras.length > 3 && (
        <p className="text-xs text-amber-300">Heads up: without Pro, the API entitlement is 3 LoRAs — the quote may reject {loras.length} with an entitlement error. Drop to 3 to proceed, or quote anyway to check.</p>
      )}
    </div>
  );
}

/** Embeddings (Textual Inversion) — UNet community T2I/I2I only, 0–6. */
function EmbeddingEditor({ embeddings, onChange }: {
  embeddings: EmbeddingRow[]; onChange: (e: EmbeddingRow[]) => void;
}) {
  const patch = (i: number, p: Partial<EmbeddingRow>) =>
    onChange(embeddings.map((e, j) => (j === i ? { ...e, ...p } : e)));
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <Label hint="Textual Inversion embeddings. UNet families only (SD 1.5 / SDXL / Illustrious / Pony / NoobAI / CosXL / Playground) — other families reject them at quote time.">
          Embeddings
        </Label>
        <span className="text-xs text-[var(--dim)]">{embeddings.length}/6</span>
      </div>
      {embeddings.map((e, i) => (
        <div key={i} className="rounded-xl bg-[var(--surface2)] p-3 space-y-2">
          <div className="flex items-center gap-2">
            <input aria-label={`Embedding ${i + 1} model version ID`} type="text" inputMode="numeric"
              placeholder="Model version ID (64-bit, digits)" value={e.modelId}
              onChange={(ev) => patch(i, { modelId: ev.target.value.replace(/[^\d]/g, "") })} />
            <button type="button" aria-label={`Remove embedding ${i + 1}`} className="shrink-0 rounded-lg p-2 text-[var(--dim)] hover:text-[var(--danger)]"
              onClick={() => onChange(embeddings.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
          </div>
          <input aria-label={`Embedding ${i + 1} model file ID`} type="text" inputMode="numeric"
            placeholder="Model file ID (only for multi-file versions)" value={e.modelFileId ?? ""}
            onChange={(ev) => patch(i, { modelFileId: ev.target.value.replace(/[^\d]/g, "") || undefined })} />
        </div>
      ))}
      <button type="button" disabled={embeddings.length >= 6}
        className="w-full rounded-xl border border-[var(--border)] py-2 text-sm font-medium disabled:opacity-40"
        onClick={() => onChange([...embeddings, { modelId: "" }])}>
        Add embedding
      </button>
    </div>
  );
}

const HIRES_UPSCALERS = ["4x-UltraSharp", "Latent", "4x-AnimeSharp", "4x-FoolhardyRemacri", "ESRGAN_4x", "SwinIR_4x"];

/** Hires.fix — community_text2image only. Upscale credits are in the quote. */
function HiresFixEditor({ value, onChange }: {
  value: HiresFixConfig | null; onChange: (v: HiresFixConfig | null) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <Label hint="Second-pass upscale after the first generation (T2I only). The quote includes the upscale credits — confirm it before generating.">
          Hires.fix
        </Label>
        <button type="button" aria-pressed={!!value}
          className={`rounded-full px-3 py-1 text-xs font-medium ${value ? "bg-sky-500 text-white" : "bg-[var(--surface3)]"}`}
          onClick={() => onChange(value ? null : { upscaler: "4x-UltraSharp", scale: 2, secondPassSteps: 20, denoisingStrength: 0.5 })}>
          {value ? "On" : "Off"}
        </button>
      </div>
      {value && (
        <div className="space-y-3 rounded-xl bg-[var(--surface2)] p-3">
          <SelectRow label="Upscaler" value={HIRES_UPSCALERS.includes(value.upscaler) ? value.upscaler : HIRES_UPSCALERS[0]!}
            values={HIRES_UPSCALERS} onChange={(v) => onChange({ ...value, upscaler: v })} />
          <SliderRow label="Scale" hint="Upscale factor, 1–4."
            value={value.scale} min={1} max={4} step={0.5} onChange={(v) => onChange({ ...value, scale: v })} />
          <SliderRow label="Second-pass steps" hint="1–60."
            value={value.secondPassSteps} min={1} max={60} step={1} onChange={(v) => onChange({ ...value, secondPassSteps: v })} />
          <SliderRow label="Denoising strength" hint="0.1–1.0, default 0.5."
            value={value.denoisingStrength} min={0.1} max={1} step={0.05} onChange={(v) => onChange({ ...value, denoisingStrength: v })} />
        </div>
      )}
    </div>
  );
}

const ADETAILER_MODELS = ["face_yolov8n.pt", "face_yolov8s.pt", "face_yolov8m.pt", "hand_yolov8n.pt", "person_yolov8n.pt", "mediapipe_face_mesh", "mediapipe_face_full"];

/** ADetailer — community T2I & I2I, 1–2 passes. Family rules are enforced
    at quote time (banned on Z-Image / Anima / Qwen-Image-2.1 / MOSS-Image /
    FLUX.3 / MiniMax-H3-Image; KREA_2 caps denoise at 0.25; FLUX.2 uses a
    fixed 20-step face refinement). */
function ADetailerEditor({ passes, onChange, isT2I }: {
  passes: ADetailerPass[]; onChange: (p: ADetailerPass[]) => void; isT2I: boolean;
}) {
  const patch = (i: number, p: Partial<ADetailerPass>) =>
    onChange(passes.map((a, j) => (j === i ? { ...a, ...p } : a)));
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <Label hint="Face/hand detail refinement passes (1–2). On T2I, steps and CFG inherit the main generation settings — overrides are rejected.">
          ADetailer
        </Label>
        <span className="text-xs text-[var(--dim)]">{passes.length}/2</span>
      </div>
      {passes.map((a, i) => (
        <div key={i} className="rounded-xl bg-[var(--surface2)] p-3 space-y-2">
          <div className="flex items-center gap-2">
            <SelectRow label={`Pass ${i + 1} detector`} value={ADETAILER_MODELS.includes(a.model) ? a.model : ADETAILER_MODELS[0]!}
              values={ADETAILER_MODELS} onChange={(v) => patch(i, { model: v })} />
            <button type="button" aria-label={`Remove ADetailer pass ${i + 1}`} className="shrink-0 rounded-lg p-2 text-[var(--dim)] hover:text-[var(--danger)]"
              onClick={() => onChange(passes.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
          </div>
          <input aria-label={`ADetailer pass ${i + 1} prompt`} type="text" placeholder="Pass prompt (optional)"
            value={a.prompt ?? ""} onChange={(e) => patch(i, { prompt: e.target.value || undefined })} />
          <div className="grid grid-cols-2 gap-3">
            <SliderRow label="Confidence" hint="0–1." value={a.confidence ?? 0.5} min={0} max={1} step={0.05}
              onChange={(v) => patch(i, { confidence: v })} />
            <SliderRow label="Denoising" hint="0.1–1.0. KREA_2 enforces ≤ 0.25."
              value={a.denoisingStrength ?? 0.5} min={0.1} max={1} step={0.05}
              onChange={(v) => patch(i, { denoisingStrength: v })} />
          </div>
          {!isT2I && (
            <div className="grid grid-cols-2 gap-3">
              <SliderRow label="Steps" hint="1–60." value={a.steps ?? 20} min={1} max={60} step={1}
                onChange={(v) => patch(i, { steps: v })} />
              <SliderRow label="CFG" hint="Pass CFG scale." value={a.cfgScale ?? 7} min={1} max={30} step={0.5}
                onChange={(v) => patch(i, { cfgScale: v })} />
            </div>
          )}
          {isT2I && <p className="text-xs text-[var(--dim)]">On Text to Image, steps and CFG follow the main generation — overrides are rejected by the API.</p>}
        </div>
      ))}
      <button type="button" disabled={passes.length >= 2}
        className="w-full rounded-xl border border-[var(--border)] py-2 text-sm font-medium disabled:opacity-40"
        onClick={() => onChange([...passes, { model: ADETAILER_MODELS[0]! }])}>
        Add ADetailer pass
      </button>
    </div>
  );
}

const CONTROLNET_MODULES = ["canny", "depth", "openpose", "scribble", "lineart", "softedge", "normalbae", "tile", "inpaint", "shuffle"];

/** ControlNet — community T2I & I2I. The control image is picked from the
    attached references (resolved to its uploaded URL by the bridge, like
    every other image input); a pasted URL works too. */
function ControlNetEditor({ entries, onChange, refs }: {
  entries: ControlNetEntry[]; onChange: (e: ControlNetEntry[]) => void; refs: RefFile[];
}) {
  const patch = (i: number, p: Partial<ControlNetEntry>) =>
    onChange(entries.map((e, j) => (j === i ? { ...e, ...p } : e)));
  const imageRefs = refs.map((r, i) => ({ i, label: `${i + 1} · ${r.filename}` }))
    .filter(({ i }) => refs[i]!.contentType.startsWith("image/"));
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <Label hint="ControlNet guidance from a reference image. Unsupported on FLUX_2, PonyV7, Anima, MOSS-Image and FLUX.3 — the quote rejects those. LoRAs + ControlNets together count against the 3-item non-Pro entitlement.">
          ControlNet
        </Label>
        <span className="text-xs text-[var(--dim)]">{entries.length}</span>
      </div>
      {entries.map((e, i) => (
        <div key={i} className="rounded-xl bg-[var(--surface2)] p-3 space-y-2">
          <div className="flex items-center gap-2">
            <label className="block flex-1">
              <Label hint="Pick an attached reference image, or paste a URL below.">Control image</Label>
              <select aria-label="Control image" className="mt-1"
                value={e.refIndex != null ? String(e.refIndex) : ""}
                onChange={(ev) => patch(i, { refIndex: ev.target.value === "" ? undefined : Number(ev.target.value) })}>
                <option value="">Paste a URL instead</option>
                {imageRefs.map((r) => <option key={r.i} value={String(r.i)}>{r.label}</option>)}
              </select>
            </label>
            <button type="button" aria-label={`Remove ControlNet ${i + 1}`} className="shrink-0 rounded-lg p-2 text-[var(--dim)] hover:text-[var(--danger)]"
              onClick={() => onChange(entries.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
          </div>
          {e.refIndex == null && (
            <input aria-label={`ControlNet ${i + 1} image URL`} type="url" inputMode="url" placeholder="Control image URL"
              value={e.inputImage.url} onChange={(ev) => patch(i, { inputImage: { url: ev.target.value, mimeType: "image/png" } })} />
          )}
          <input aria-label={`ControlNet ${i + 1} model`} type="text" placeholder="ControlNet model (bucket model name)"
            value={e.model} onChange={(ev) => patch(i, { model: ev.target.value })} />
          <SelectRow label="Preprocessor" value={CONTROLNET_MODULES.includes(e.module) ? e.module : CONTROLNET_MODULES[0]!}
            values={CONTROLNET_MODULES} onChange={(v) => patch(i, { module: v })} />
          <div className="grid grid-cols-2 gap-3">
            <SliderRow label="Weight" hint="0–2." value={e.weight} min={0} max={2} step={0.05}
              onChange={(v) => patch(i, { weight: v })} />
            <SelectRow label="Control mode" value={e.controlMode} values={["Balanced", "My prompt is more important", "ControlNet is more important"]}
              onChange={(v) => patch(i, { controlMode: v })} />
            <SliderRow label="Guidance start" hint="0–1." value={e.guidanceStart} min={0} max={1} step={0.05}
              onChange={(v) => patch(i, { guidanceStart: v })} />
            <SliderRow label="Guidance end" hint="0–1." value={e.guidanceEnd} min={0} max={1} step={0.05}
              onChange={(v) => patch(i, { guidanceEnd: v })} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={e.pixelPerfect}
              onChange={(ev) => patch(i, { pixelPerfect: ev.target.checked })} />
            Pixel perfect
          </label>
        </div>
      ))}
      <button type="button"
        className="w-full rounded-xl border border-[var(--border)] py-2 text-sm font-medium disabled:opacity-40"
        onClick={() => onChange([...entries, {
          inputImage: { url: "", mimeType: "image/png" },
          refIndex: imageRefs[0] ? imageRefs[0].i : undefined,
          model: "", module: "canny", weight: 1, guidanceStart: 0, guidanceEnd: 1,
          controlMode: "Balanced", pixelPerfect: true,
        }])}>
        Add ControlNet
      </button>
      {imageRefs.length === 0 && (
        <p className="text-xs text-[var(--dim)]">Attach a reference image first, or paste a control image URL in the entry.</p>
      )}
    </div>
  );
}

type PendingUpload = {
  filename: string; contentType: string; dataBase64: string; previewUrl: string;
};
type MetadataView = {
  title: string;
  previewUrl?: string;
  meta: PngMetadata | null;
  pending?: PendingUpload;
  outputId?: number;
  pasteMode?: boolean;
};

// Date-range picker in the style of the user's screenshot: Select Date /
// Select Time pills on top, dual-month calendar (one month on phones),
// Clear / Confirm at the bottom. One date + Confirm = that specific day;
// two taps = a range. Times are optional (empty = whole day).
function DateRangePicker({ initial, onConfirm, onClose }: {
  initial: DateRangeFilter | null;
  onConfirm: (r: DateRangeFilter | null) => void;
  onClose: () => void;
}) {
  const today = new Date();
  const todayKey = dateKey(today);
  const [start, setStart] = useState<string | null>(initial?.startDate ?? null);
  const [end, setEnd] = useState<string | null>(
    initial && initial.endDate !== initial.startDate ? initial.endDate : null);
  const [startTime, setStartTime] = useState(initial?.startTime ?? "");
  const [endTime, setEndTime] = useState(initial?.endTime ?? "");
  const [base, setBase] = useState(() => {
    const d = initial ? parseDateKey(initial.startDate) : today;
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const shiftBase = (months: number) =>
    setBase((b) => {
      const d = new Date(b.year, b.month + months, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  const pick = (key: string) => {
    if (!start || (start && end)) { setStart(key); setEnd(null); }
    else if (key < start) setStart(key);
    else setEnd(key); // key === start: one specific day
  };
  const preset = (days: number | "month") => {
    if (days === "month") {
      const first = new Date(today.getFullYear(), today.getMonth(), 1);
      setStart(dateKey(first)); setEnd(todayKey);
      setBase({ year: first.getFullYear(), month: first.getMonth() });
    } else {
      const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1));
      setStart(dateKey(from)); setEnd(days === 1 ? null : todayKey);
      setBase({ year: from.getFullYear(), month: from.getMonth() });
    }
  };
  const monthView = (offset: number, extraClass = "") => {
    const first = new Date(base.year, base.month + offset, 1);
    const year = first.getFullYear();
    const month = first.getMonth();
    const startCell = new Date(year, month, 1 - first.getDay());
    const cells = Array.from({ length: 42 }, (_, i) =>
      new Date(startCell.getFullYear(), startCell.getMonth(), startCell.getDate() + i));
    const title = first.toLocaleDateString([], { month: "short", year: "numeric" });
    const navBtn = "flex h-10 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--dim)] hover:bg-white/10 hover:text-white";
    return (
      <div className={`min-w-0 flex-1 ${extraClass}`}>
        <div className="flex items-center">
          <button type="button" aria-label="Previous year" className={navBtn} onClick={() => shiftBase(-12)}>
            <TaChevronLeft size={15} /><TaChevronLeft size={15} className="-ml-2.5" /></button>
          <button type="button" aria-label="Previous month" className={navBtn} onClick={() => shiftBase(-1)}>
            <TaChevronLeft size={15} /></button>
          <span className="flex-1 text-center text-base font-semibold text-white">{title}</span>
          <button type="button" aria-label="Next month" className={navBtn} onClick={() => shiftBase(1)}>
            <TaChevronRight size={15} /></button>
          <button type="button" aria-label="Next year" className={navBtn} onClick={() => shiftBase(12)}>
            <TaChevronRight size={15} /><TaChevronRight size={15} className="-ml-2.5" /></button>
        </div>
        <div className="mt-1 grid grid-cols-7 border-b border-white/10 pb-1 text-center text-sm text-white/85">
          {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => <span key={d} className="py-1">{d}</span>)}
        </div>
        <div className="grid grid-cols-7 text-center">
          {cells.map((d) => {
            const key = dateKey(d);
            const inMonth = d.getMonth() === month;
            const isStart = key === start;
            const isEnd = key === end;
            const inRange = !!start && !!end && key > start && key < end;
            return (
              <button key={key} type="button"
                aria-label={fmtDateKey(key)} aria-pressed={isStart || isEnd}
                className={`relative flex min-h-10 items-center justify-center text-[15px] ${
                  isStart || isEnd
                    ? "rounded-full bg-sky-500 font-semibold text-white"
                    : inRange
                      ? "bg-sky-500/25 text-white"
                      : inMonth ? "text-white/90 hover:bg-white/10" : "text-white/35 hover:bg-white/10"
                }`}
                onClick={() => pick(key)}>
                {d.getDate()}
                {key === todayKey && (
                  <span className={`absolute bottom-1 h-1 w-1 rounded-full ${isStart || isEnd ? "bg-white" : "bg-cyan-400"}`} />
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  };
  const pill = "min-h-11 w-full rounded-full border-0 bg-[#55555a] px-4 py-2.5 text-[15px] text-white placeholder:text-white/60";
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/70 p-2 sm:items-center sm:p-3"
      role="dialog" aria-modal="true" aria-label="Filter by date" onClick={onClose}>
      <div className="max-h-[92dvh] w-full min-w-0 max-w-3xl overflow-y-auto rounded-2xl bg-[#3a3a3e] p-3 pb-safe shadow-xl sm:p-4"
        onClick={(e) => e.stopPropagation()}>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
          <input aria-label="Start date" type="text" readOnly placeholder="Select Date"
            className={pill} value={start ? fmtDateKey(start) : ""} />
          <input aria-label="Start time" type="time" className={pill}
            value={startTime} onChange={(e) => setStartTime(e.target.value)} />
          <input aria-label="End date" type="text" readOnly placeholder="Select Date"
            className={pill} value={end ? fmtDateKey(end) : start ? fmtDateKey(start) : ""} />
          <input aria-label="End time" type="time" className={pill}
            value={endTime} onChange={(e) => setEndTime(e.target.value)} />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {([["Today", 1], ["Last 7 days", 7], ["Last 30 days", 30], ["This month", "month"]] as const).map(([label, days]) => (
            <button key={label} type="button"
              className="min-h-10 rounded-full bg-white/10 px-3 py-2 text-sm text-white/90 hover:bg-white/20"
              onClick={() => preset(days)}>{label}</button>
          ))}
          <span className="flex items-center text-xs text-white/60">
            Tap a start date, then an end date — or Confirm with one date for a specific day. Empty time = whole day.
          </span>
        </div>
        <div className="mt-2 flex flex-col gap-4 sm:flex-row sm:gap-6">
          {monthView(0)}
          {/* Dual month like the screenshot; one month on phones so
              Clear / Confirm stay reachable without scrolling the sheet. */}
          {monthView(1, "hidden sm:block")}
        </div>
        <div className="mt-3 flex items-center justify-end gap-2 border-t border-white/10 pt-3">
          <button type="button"
            className="min-h-11 rounded-full border border-white/40 px-5 py-2 text-[15px] text-white hover:bg-white/10"
            onClick={() => { setStart(null); setEnd(null); setStartTime(""); setEndTime(""); }}>
            Clear</button>
          <button type="button"
            className="min-h-11 rounded-full bg-sky-400 px-5 py-2 text-[15px] font-medium text-white hover:bg-sky-300"
            onClick={() => {
              if (!start) { onConfirm(null); return; }
              onConfirm({
                startDate: start, endDate: end ?? start, startTime, endTime,
              });
            }}>
            Confirm</button>
        </div>
      </div>
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });
  const data = state.data;
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });

  // Restore the last configuration instantly from local storage; the
  // server copy (kv) is reconciled once getState lands, below.
  const [initialConfigs] = useState<SiteConfigs | null>(() => loadLocalSiteConfigs());
  const initialConfig = initialConfigs?.configs[initialConfigs.current] ?? null;
  const [site, setSite] = useState<Site>(initialConfigs?.current ?? "tensor");
  const siteConfigsRef = useRef<Partial<Record<Site, LastConfig>>>(initialConfigs?.configs ?? {});
  const [group, setGroup] = useState<Group>(initialConfig?.group ?? "Text2Img");
  const [toolName, setToolName] = useState(initialConfig?.toolName ?? "community_text2image");
  const tool = TOOLS.find((t) => t.name === toolName) ?? TOOLS[0]!;
  const [form, setForm] = useState<FormState>(initialConfig?.form ?? DEFAULT_FORM);
  const formsByToolRef = useRef<Record<string, FormState>>(initialConfig?.formsByTool ?? {});
  const [configHydrated, setConfigHydrated] = useState(false);
  const configDirtyRef = useRef(false);
  const configRestoredRef = useRef(false);
  const localSavedKeyRef = useRef<string | null>(
    initialConfigs ? siteConfigsKey(initialConfigs) : null);
  const serverSavedKeyRef = useRef<string | null>(initialConfigs ? null : "default");
  const [copiedKey, setCopiedKey] = useState("");
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [refs, setRefs] = useState<RefFile[]>([]);
  // Inpaint mask pre-check (client-side only — the quote is the enforcer):
  // mask must be an opaque grayscale PNG matching the source's exact
  // EXIF-oriented dimensions, ≤ 2048px. Unverifiable files pass silently.
  const [maskError, setMaskError] = useState("");
  useEffect(() => {
    if (tool.name !== "community_inpaint") { setMaskError(""); return; }
    const imageRefs = refs.filter((r) => r.contentType.startsWith("image/"));
    if (imageRefs.length < 2) { setMaskError(""); return; }
    const [src, mask] = imageRefs as [RefFile, RefFile];
    let cancelled = false;
    (async () => {
      try {
        const loadDims = async (r: RefFile) => {
          const blob = r.dataBase64
            ? new Blob([Uint8Array.from(atob(r.dataBase64), (c) => c.charCodeAt(0))], { type: r.contentType })
            : await (await fetch(r.previewUrl)).blob();
          const bmp = await createImageBitmap(blob);
          return { w: bmp.width, h: bmp.height, blob };
        };
        const [s, m] = await Promise.all([loadDims(src), loadDims(mask)]);
        if (cancelled) return;
        if (s.w !== m.w || s.h !== m.h) {
          setMaskError(`Mask is ${m.w}×${m.h} but the source is ${s.w}×${s.h} — the mask must match the source's exact dimensions.`);
          return;
        }
        if (s.w > 2048 || s.h > 2048) {
          setMaskError(`Source is ${s.w}×${s.h} — inpaint images must be ≤ 2048px per side.`);
          return;
        }
        if (mask.contentType !== "image/png") {
          setMaskError("The mask must be a PNG file.");
          return;
        }
        const bytes = new Uint8Array(await m.blob.arrayBuffer());
        const isPng = bytes.length > 29 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
        // PNG IHDR color type is byte 25: 0 = grayscale, 4 = grayscale+alpha.
        if (isPng && bytes[25] !== 0 && bytes[25] !== 4) {
          setMaskError("The mask must be a grayscale PNG (white = repaint, black = keep). Color PNGs are rejected by the API.");
          return;
        }
        setMaskError("");
      } catch { /* unverifiable here — the quote checks it */ }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refs, tool.name]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [quoteJobs, setQuoteJobs] = useState<Job[] | null>(null);
  const [connMsg, setConnMsg] = useState("");
  const [pendingQuotes, setPendingQuotes] = useState<number[]>([]);
  // Header pill: active site + credit balance. The pill body opens the
  // site switcher; the refresh icon re-checks the active site's balance
  // through the agent bridge (read-only, 0 credits). No key is entered
  // here — generation goes through the bridge with the vault key, and
  // routing is validated bridge-side. No date, no username on the pill.
  const [siteModal, setSiteModal] = useState(false);
  type Balance = State["balances"][string];
  const balances = data?.balances ?? {};
  const balance: Balance | null = balances[site] ?? null;
  const [balanceChecking, setBalanceChecking] = useState(false);
  const balanceCheckStartedAt = useRef(0);
  const balanceRequestedSites = useRef<Set<Site>>(new Set());
  async function requestBalance(s: Site) {
    balanceCheckStartedAt.current = Date.now();
    balanceRequestedSites.current.add(s);
    setBalanceChecking(true);
    // The agent saves via saveBalance; the state poll below picks it up.
    // Give up waiting after 90s — the pill keeps the last known balance.
    setTimeout(() => setBalanceChecking(false), 90000);
    try { await api.checkBalance({ site: s }); }
    catch (e) { setBalanceChecking(false); fail(e); }
  }
  // Stop the spinner once the checked balance for the active site lands.
  useEffect(() => {
    if (!balanceChecking) return;
    const b = balances[site];
    if (b && Date.parse(b.checkedAt) >= balanceCheckStartedAt.current) {
      setBalanceChecking(false);
    }
  }, [balances, site, balanceChecking]);
  // First check for the active site once state is known (only when no
  // balance has ever been recorded for it).
  useEffect(() => {
    if (!configHydrated || !data) return;
    if (balances[site] || balanceRequestedSites.current.has(site)) return;
    void requestBalance(site);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configHydrated, data, site]);
  const balanceText = balance?.error
    ? "balance unavailable"
    : balance?.totalAvailableCredits != null
      ? `${fmtCredits(balance.totalAvailableCredits)} credits`
      : "— credits";
  const balanceResetWIB = (epoch: number | null | undefined): string => {
    if (!epoch) return "—";
    return new Date(epoch * 1000).toLocaleString("en-GB", {
      timeZone: "Asia/Jakarta", day: "numeric", month: "short",
      hour: "2-digit", minute: "2-digit",
    }) + " WIB";
  };
  function switchSite(next: Site) {
    if (next === site) { setSiteModal(false); return; }
    configDirtyRef.current = true;
    // Save the outgoing site's configuration before leaving it.
    siteConfigsRef.current = {
      ...siteConfigsRef.current,
      [site]: {
        v: 1, site, toolName, group, form,
        formsByTool: formsByToolRef.current,
        showNegative, showAdvanced, savedAt: Date.now(),
      },
    };
    const saved = siteConfigsRef.current[next];
    setSite(next);
    setSiteModal(false);
    if (saved) {
      formsByToolRef.current = saved.formsByTool;
      setToolName(saved.toolName);
      setGroup(saved.group);
      setForm(saved.form);
      setShowNegative(saved.showNegative);
      setShowAdvanced(saved.showAdvanced);
    }
    setNotice(`Switched to ${SITES[next].label} — re-checking its balance. Generation and quotes now run on ${SITES[next].label}.`);
    void requestBalance(next);
  }
  const [showNegative, setShowNegative] = useState(initialConfig?.showNegative ?? true);
  const [showAdvanced, setShowAdvanced] = useState(initialConfig?.showAdvanced ?? false);
  // Model picker is collapsed by default: only the selected model shows.
  // Expanding reveals the group's model list; picking one collapses it back.
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [logoModal, setLogoModal] = useState(false);
  const [logoIdInput, setLogoIdInput] = useState("");
  const [logoInputError, setLogoInputError] = useState("");
  const [logoBroken, setLogoBroken] = useState(false);
  const [recipeModal, setRecipeModal] = useState(false);
  const [recipeName, setRecipeName] = useState("");
  const [refPicker, setRefPicker] = useState(false);
  const [refUrl, setRefUrl] = useState("");
  const [refUrlError, setRefUrlError] = useState("");
  const [refUrlBusy, setRefUrlBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // Gallery state
  const [filter, setFilter] = useState<"all" | "image" | "video" | "audio">("all");
  const [starredOnly, setStarredOnly] = useState(false);
  const [importedOnly, setImportedOnly] = useState(false);
  const [folderFilter, setFolderFilter] = useState<"all" | "unfiled" | number>("all");
  const [search, setSearch] = useState("");
  // Gallery filters: combine with kind/starred/folder/search above.
  const [showFilters, setShowFilters] = useState(false);
  const [dateRange, setDateRange] = useState<DateRangeFilter | null>(null);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [modelFilter, setModelFilter] = useState("");
  const [modeFilter, setModeFilter] = useState("");
  const [loraFilter, setLoraFilter] = useState("");
  const [sizeFilter, setSizeFilter] = useState("");
  const [seedFilter, setSeedFilter] = useState("");
  const [sortOrder, setSortOrder] = useState<"newest" | "oldest" | "credits" | "filesize">("newest");
  // Gallery view (tiled grid vs list) remembers the last choice on this
  // device and restores it on reload instead of resetting to grid.
  const [layout, setLayout] = useState<"grid" | "list">(() => {
    try { return localStorage.getItem("ta-studio-gallery-layout") === "list" ? "list" : "grid"; }
    catch { return "grid"; }
  });
  useEffect(() => {
    try { localStorage.setItem("ta-studio-gallery-layout", layout); }
    catch { /* private mode etc. — view still works for the session */ }
  }, [layout]);
  // List view: clicking an item opens the TensorArt-style detail card
  // popup (full prompt + details, Close / Copy / Apply; clicking
  // outside closes it).
  const [listCardId, setListCardId] = useState<number | null>(null);
  // TOP button only appears once scrolled well down, so it never sits
  // over the gallery / details card while reading at the top.
  const [showTop, setShowTop] = useState(false);
  const [manage, setManage] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [lightboxId, setLightboxId] = useState<number | null>(null);
  // Full-screen viewer: shows the ORIGINAL full-resolution image (not
  // the WebP proxy) with zoom / rotate / pan / fit / actual size.
  const [viewerId, setViewerId] = useState<number | null>(null);
  const [showFolders, setShowFolders] = useState(false);
  // Gallery toolbar menus: secondary controls live in View / More so the
  // toolbar itself stays one tidy row of main controls.
  // Menu identity and its anchor live in ONE state value, set in a
  // single update: the menu mounts once, already at its final
  // position. Splitting them (anchor, then menu) risked a first paint
  // at a stale anchor followed by a repositioning jump — the flicker
  // at the trigger.
  const [toolbarMenuState, setToolbarMenuState] =
    useState<{ menu: "view" | "more"; top: number; right: number } | null>(null);
  const toolbarMenu = toolbarMenuState?.menu ?? null;
  const setToolbarMenu = (_menu: null) => setToolbarMenuState(null);
  // Menus render position:fixed, anchored to their button and clamped
  // inside the viewport. Absolute positioning inside the gallery column
  // got clipped at the column edge (overflow-y:auto clips horizontally
  // too) whenever the column was narrower than the menu — item text was
  // cut off on the left ("tory", "r generations", …).
  const viewMenuBtnRef = useRef<HTMLButtonElement>(null);
  const moreMenuBtnRef = useRef<HTMLButtonElement>(null);
  const toolbarMenuRef = useRef<HTMLDivElement>(null);
  // Latest anchor, kept in a ref: scroll / resize follow updates it and
  // the menu element's style directly (see below), never via setState.
  const toolbarMenuAnchorRef = useRef<{ top: number; right: number } | null>(null);
  const toggleToolbarMenu = (menu: "view" | "more", btn: HTMLButtonElement) => {
    if (toolbarMenu === menu) { setToolbarMenuState(null); return; }
    const r = btn.getBoundingClientRect();
    toolbarMenuAnchorRef.current = { top: r.bottom + 8, right: r.right };
    setToolbarMenuState({ menu, top: r.bottom + 8, right: r.right });
  };
  const toolbarMenuStyleFor = (anchor: { top: number; right: number } | null) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.max(200, Math.min(288, vw - 16));
    const right = anchor?.right ?? vw - 8;
    const top = Math.min(anchor?.top ?? 8, Math.max(8, vh - 120));
    // Right-aligned to the button, clamped fully inside the viewport.
    const left = Math.min(Math.max(8, right - width), Math.max(8, vw - width - 8));
    return { top, left, width, maxHeight: Math.max(120, vh - top - 8) };
  };
  // Keep the open menu glued to its button across scroll / resize /
  // split-drag, so it never drifts or slides off-screen. The follow
  // writes the menu element's style directly in a rAF: routing it
  // through setState re-rendered the whole app (every gallery tile)
  // on each scroll tick, repainting the menu — visible as flicker /
  // jump while the pointer moved or scrolled outside the open menu.
  // The anchor ref also feeds toolbarMenuStyle, so an unrelated
  // re-render while open recomputes the same position, never a stale
  // one. Escape closes, like clicking outside.
  useEffect(() => {
    if (!toolbarMenu) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const btn = toolbarMenu === "view" ? viewMenuBtnRef.current : moreMenuBtnRef.current;
      const el = toolbarMenuRef.current;
      if (!btn || !el) return;
      const r = btn.getBoundingClientRect();
      const anchor = { top: r.bottom + 8, right: r.right };
      const prev = toolbarMenuAnchorRef.current;
      if (prev && prev.top === anchor.top && prev.right === anchor.right) return;
      toolbarMenuAnchorRef.current = anchor;
      const s = toolbarMenuStyleFor(anchor);
      el.style.top = `${s.top}px`;
      el.style.left = `${s.left}px`;
      el.style.width = `${s.width}px`;
      el.style.maxHeight = `${s.maxHeight}px`;
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(update); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setToolbarMenuState(null);
    };
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("keydown", onKey);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolbarMenu]);
  const toolbarMenuStyle: CSSProperties =
    toolbarMenuStyleFor(toolbarMenuAnchorRef.current ?? toolbarMenuState);
  // Click-away layer for the open menu (rendered below, in the
  // toolbar). The menu itself renders in a portal on document.body,
  // on its own composited layer above the page: nested inside the
  // gallery scroll column, the fixed menu sat in the same layer
  // stack as the backdrop-blur tile hover panels and below the
  // sticky prompt, and hover repaints there flickered it when the
  // pointer moved outside the open menu. The layer covers the
  // gallery / workspace, so hovering outside triggers no tile
  // panels or control hover states beneath the menu; the triggers
  // sit above the layer (z-30), so toggling / switching menus is a
  // direct first press on the button. The hit-test here is a
  // fallback for presses that land on the layer at a trigger's spot.
  const onToolbarBackdropPointerDown = (e: ReactPointerEvent) => {
    const hit = (btn: HTMLButtonElement | null) => {
      if (!btn) return false;
      const r = btn.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right
        && e.clientY >= r.top && e.clientY <= r.bottom;
    };
    if (hit(viewMenuBtnRef.current) && viewMenuBtnRef.current) {
      toggleToolbarMenu("view", viewMenuBtnRef.current);
    } else if (hit(moreMenuBtnRef.current) && moreMenuBtnRef.current) {
      toggleToolbarMenu("more", moreMenuBtnRef.current);
    } else {
      setToolbarMenuState(null);
    }
  };
  const [newFolder, setNewFolder] = useState("");
  const [renameId, setRenameId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState("");
  const [deleteIds, setDeleteIds] = useState<number[] | null>(null);
  const [moveIds, setMoveIds] = useState<number[] | null>(null);
  const galleryRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLDivElement>(null);
  // Mobile top tabs; desktop shows both columns regardless.
  const [mobileTab, setMobileTab] = useState<"workspace" | "gallery" | "models">("workspace");
  // Desktop split: workspace (left) / gallery (right) widths are
  // drag-adjustable, and the workspace + prompt window can be hidden
  // entirely so the gallery takes the full width — a toggle, brought
  // back with the floating "Show workspace" control. Both preferences
  // persist on this device. Mobile is unaffected (tabs, full width).
  const WORKSPACE_MIN = 320;
  const WORKSPACE_DEFAULT = 500;
  const clampWorkspaceWidth = (w: number) => {
    const max = Math.max(WORKSPACE_MIN, Math.min(840, window.innerWidth - 390));
    return Math.round(Math.min(max, Math.max(WORKSPACE_MIN, w)));
  };
  const [workspaceWidth, setWorkspaceWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("ta-studio-workspace-width"));
      return Number.isFinite(saved) && saved > 0 ? saved : WORKSPACE_DEFAULT;
    } catch { return WORKSPACE_DEFAULT; }
  });
  const [workspaceHidden, setWorkspaceHidden] = useState<boolean>(() => {
    try { return localStorage.getItem("ta-studio-workspace-hidden") === "1"; }
    catch { return false; }
  });
  // Separate, narrower collapse: hide only the prompt window, leaving
  // the workspace (models/settings) and gallery in place. Independent
  // of workspaceHidden — each toggles and persists on its own.
  const [promptHidden, setPromptHidden] = useState<boolean>(() => {
    try { return localStorage.getItem("ta-studio-prompt-hidden") === "1"; }
    catch { return false; }
  });
  // Third scope: hide only the parameters + model section (left
  // column), leaving prompt and gallery. "All" (workspaceHidden)
  // hides prompt + parameters/model together; restoring it brings
  // everything back. Each scope toggles and persists on its own.
  const [paramsHidden, setParamsHidden] = useState<boolean>(() => {
    try { return localStorage.getItem("ta-studio-params-hidden") === "1"; }
    catch { return false; }
  });
  // Auto-collapse on scroll (desktop): scrolling the gallery column
  // down shrinks the tall prompt area to a single-line bar (truncated
  // prompt + image count + Generate) so the gallery gets the space.
  // Scrolling back to the very top expands it; tapping the bar expands
  // it and pins it open until the next return to the top.
  //
  // Scroll-glitch fix: the prompt sits in the gallery column's scroll
  // flow (sticky), so collapsing it used to shrink the scrollable
  // height mid-scroll — content jumped, scrollTop fell back under the
  // expand threshold, and it oscillated open/closed while scrolling.
  // Now the collapsed bar keeps a spacer margin equal to the height it
  // gave up, so the document height and every item's position stay
  // exactly put; only the sticky bar's visible height shrinks. Expand
  // only at the very top, collapse well past it (wide hysteresis), and
  // scroll work is rAF-throttled with ref guards so a scroll gesture
  // triggers at most one state change.
  const [promptAutoCollapsed, setPromptAutoCollapsed] = useState(false);
  const [promptSpacer, setPromptSpacer] = useState(0);
  const promptPinnedOpenRef = useRef(false);
  const promptCollapsedRef = useRef(false);
  const promptTallHeightRef = useRef(0);
  const showTopRef = useRef(false);
  const galleryColRef = useRef<HTMLDivElement>(null);
  const expandPrompt = (pin: boolean) => {
    if (pin) promptPinnedOpenRef.current = true;
    promptCollapsedRef.current = false;
    setPromptAutoCollapsed(false);
    setPromptSpacer(0);
  };
  useEffect(() => {
    const el = galleryColRef.current;
    let raf = 0;
    const update = () => {
      raf = 0;
      const colTop = el?.scrollTop ?? 0;
      const scrolled = Math.max(colTop, window.scrollY);
      const show = scrolled > 700 ? true
        : scrolled < 450 ? false : showTopRef.current;
      if (show !== showTopRef.current) {
        showTopRef.current = show;
        setShowTop(show);
      }
      if (!el || window.innerWidth < 1024) return;
      if (colTop <= 8) {
        promptPinnedOpenRef.current = false;
        if (promptCollapsedRef.current) {
          promptCollapsedRef.current = false;
          setPromptAutoCollapsed(false);
          setPromptSpacer(0);
        }
      } else if (colTop > 180 && !promptPinnedOpenRef.current
        && !promptCollapsedRef.current) {
        promptTallHeightRef.current = promptRef.current?.offsetHeight ?? 0;
        promptCollapsedRef.current = true;
        setPromptAutoCollapsed(true);
      }
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    el?.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    update();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      el?.removeEventListener("scroll", onScroll);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  // Measure the collapsed bar before paint and reserve the difference
  // as spacer margin, so collapsing never moves gallery content.
  useLayoutEffect(() => {
    if (!promptAutoCollapsed) return;
    const collapsedH = promptRef.current?.offsetHeight ?? 0;
    const tall = promptTallHeightRef.current;
    if (tall > collapsedH) setPromptSpacer(tall - collapsedH);
  }, [promptAutoCollapsed]);
  const [splitDragging, setSplitDragging] = useState(false);
  const splitDragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem("ta-studio-workspace-width", String(workspaceWidth));
      localStorage.setItem("ta-studio-workspace-hidden", workspaceHidden ? "1" : "0");
      localStorage.setItem("ta-studio-prompt-hidden", promptHidden ? "1" : "0");
      localStorage.setItem("ta-studio-params-hidden", paramsHidden ? "1" : "0");
    } catch { /* private mode etc. — layout still works for the session */ }
  }, [workspaceWidth, workspaceHidden, promptHidden, paramsHidden]);
  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth >= 1024) setWorkspaceWidth((w) => clampWorkspaceWidth(w));
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!splitDragging) return;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
    };
  }, [splitDragging]);
  const [metadataView, setMetadataView] = useState<MetadataView | null>(null);
  const [pasteText, setPasteText] = useState("");
  const [metadataBusy, setMetadataBusy] = useState("");
  const metadataFileInput = useRef<HTMLInputElement>(null);
  const metaAttemptedRef = useRef<Set<number>>(new Set());
  const [autoReadingId, setAutoReadingId] = useState<number | null>(null);
  // WebP previews: outputs saved before previews existed (and each new
  // generation/import) get a WebP derivative generated once in the
  // browser and stored server-side; after that the gallery only loads
  // the small WebP. The original file is fetched here solely to make
  // the preview — Download/Remix/metadata keep using the original.
  const previewAttemptedRef = useRef<Set<number>>(new Set());
  const previewRunningRef = useRef(false);
  useEffect(() => {
    const pending = (data?.outputs ?? []).filter((o) =>
      !o.previewUrl && !previewAttemptedRef.current.has(o.id)
      // Already a small WebP: the original itself is the light preview.
      && !(o.contentType === "image/webp" && o.sizeBytes <= 300_000));
    if (!pending.length || previewRunningRef.current) return;
    previewRunningRef.current = true;
    void (async () => {
      let saved = 0;
      try {
        for (const o of pending) {
          previewAttemptedRef.current.add(o.id);
          try {
            const res = await fetch(o.url);
            if (!res.ok) continue;
            const preview = await makeWebpPreview(await res.blob(), o.kind);
            // Keep the original as preview if WebP would not be smaller.
            if (!preview || (o.kind === "image" && preview.size >= o.sizeBytes)) continue;
            await api.savePreview({
              outputId: o.id, dataBase64: await blobToBase64(preview),
            });
            saved++;
            if (saved % 5 === 0) invalidate();
          } catch { /* keep showing the original; retry next load */ }
        }
      } finally {
        previewRunningRef.current = false;
        // Pick up previews just saved, and any output that arrived
        // while converting (attempted ones are not retried this load).
        invalidate();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.outputs]);
  // Enhance Prompt / Image Captioning: on-demand only — these run solely
  // when the user taps the icon, never on upload, load, or in background.
  const [enhanceBusy, setEnhanceBusy] = useState(false);
  const [enhanceView, setEnhanceView] = useState<{
    original: string; enhanced: string; guideLabel: string;
  } | null>(null);
  const [captionBusyKey, setCaptionBusyKey] = useState("");
  const [captionView, setCaptionView] = useState<{
    previewUrl: string; filename: string; caption: string; guideLabel: string;
  } | null>(null);
  const captionFileInput = useRef<HTMLInputElement>(null);
  // Caption-by-URL sheet: paste, validate+preview, caption on tap.
  const [captionSheet, setCaptionSheet] = useState(false);
  const [captionUrl, setCaptionUrl] = useState("");
  const [captionUrlError, setCaptionUrlError] = useState("");
  const [captionUrlBusy, setCaptionUrlBusy] = useState(false);
  const [captionUrlStatus, setCaptionUrlStatus] = useState("");
  const [captionPreview, setCaptionPreview] = useState<{
    previewUrl: string; filename: string;
  } | null>(null);

  const patch = (p: Partial<FormState>) => {
    configDirtyRef.current = true;
    setForm((f) => {
      const next = { ...f, ...p };
      // Editing Width/Height to a non-preset size makes it the last
      // custom ratio (persisted with the configuration), so tapping
      // Custom later — even after a preset — restores exactly this size.
      if ((p.width !== undefined || p.height !== undefined)
        && !isAspectPreset(next.width, next.height)) {
        next.customWidth = next.width;
        next.customHeight = next.height;
      }
      return next;
    });
  };

  async function copyWithFeedback(key: string, text: string) {
    const ok = await copyText(text);
    setCopiedKey(ok ? key : `error:${key}`);
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopiedKey(""), 2200);
  }
  const costs = useMemo(() => {
    const map: Record<string, number> = {};
    for (const c of data?.connection?.costs ?? []) if (c.cost != null) map[c.name] = c.cost;
    return map;
  }, [data]);
  const estCost = (costs[tool.name] ?? tool.cost) * form.count;

  const active = useMemo(
    () => (data?.jobs ?? []).filter((j) => j.status === "running" || j.status === "quoting"),
    [data]);
  const logo = data?.logo;
  const logoLoading = logo?.status === "loading";
  const quoting = pendingQuotes.length > 0;
  useEffect(() => {
    if (!active.length && !logoLoading && !quoting && !balanceChecking) return;
    const t = setInterval(() => { void state.refetch(); }, 2500);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.length > 0, logoLoading, quoting, balanceChecking]);

  // Balance auto-refresh: when a job reaches done, re-check the active
  // site's balance (0 credits) so the pill reflects what was spent.
  // Jobs already done when the page loads are marked seen, not re-checked.
  const doneJobsRef = useRef<Set<number>>(new Set());
  const doneInitRef = useRef(false);
  useEffect(() => {
    if (!data) return;
    const done = data.jobs.filter((j) => j.status === "done");
    if (!doneInitRef.current) {
      doneInitRef.current = true;
      for (const j of done) doneJobsRef.current.add(j.id);
      return;
    }
    const newly = done.filter((j) => !doneJobsRef.current.has(j.id));
    if (!newly.length) return;
    for (const j of newly) doneJobsRef.current.add(j.id);
    void requestBalance(site);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  // Reconcile the server-saved last configuration once: if it is newer
  // than the local copy (e.g. set on another device) and the user has not
  // touched anything yet, restore it. Otherwise the local copy wins and
  // is pushed to the server by the persist effect below.
  useEffect(() => {
    if (configRestoredRef.current) return;
    if (!data && !state.isError) return;
    configRestoredRef.current = true;
    const server = parseSiteConfigs(data?.lastConfig?.configJson);
    const serverCurrent = server?.configs[server.current] ?? null;
    if (server && serverCurrent && !configDirtyRef.current
      && server.savedAt > (initialConfigs?.savedAt ?? 0)) {
      siteConfigsRef.current = server.configs;
      setSite(server.current);
      formsByToolRef.current = serverCurrent.formsByTool;
      setToolName(serverCurrent.toolName);
      setGroup(serverCurrent.group);
      setForm(serverCurrent.form);
      setShowNegative(serverCurrent.showNegative);
      setShowAdvanced(serverCurrent.showAdvanced);
      const key = siteConfigsKey(server);
      localSavedKeyRef.current = key;
      serverSavedKeyRef.current = key;
      try { localStorage.setItem(LAST_CONFIG_KEY, JSON.stringify(server)); } catch { /* ignore */ }
    } else if (server && serverCurrent && !initialConfigs && !configDirtyRef.current) {
      // No local copy but the server has one with an old/zero timestamp.
      siteConfigsRef.current = server.configs;
      setSite(server.current);
      formsByToolRef.current = serverCurrent.formsByTool;
      setToolName(serverCurrent.toolName);
      setGroup(serverCurrent.group);
      setForm(serverCurrent.form);
      setShowNegative(serverCurrent.showNegative);
      setShowAdvanced(serverCurrent.showAdvanced);
      const key = siteConfigsKey(server);
      localSavedKeyRef.current = key;
      serverSavedKeyRef.current = key;
      try { localStorage.setItem(LAST_CONFIG_KEY, JSON.stringify(server)); } catch { /* ignore */ }
    }
    setConfigHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, state.isError]);

  // Persist every configuration change: local storage immediately (instant
  // restore on reload), server debounced (survives across devices).
  // Stored as a per-site map, so each site keeps its own last config.
  useEffect(() => {
    formsByToolRef.current = { ...formsByToolRef.current, [toolName]: form };
    const config: LastConfig = {
      v: 1, site, toolName, group, form,
      formsByTool: formsByToolRef.current,
      showNegative, showAdvanced, savedAt: Date.now(),
    };
    siteConfigsRef.current = { ...siteConfigsRef.current, [site]: config };
    const map: SiteConfigs = {
      v: 1, current: site, savedAt: config.savedAt, configs: siteConfigsRef.current,
    };
    const key = siteConfigsKey(map);
    if (key !== localSavedKeyRef.current) {
      localSavedKeyRef.current = key;
      try {
        localStorage.setItem(LAST_CONFIG_KEY, JSON.stringify(map));
      } catch { /* storage unavailable; server copy still saves */ }
    }
    if (!configHydrated || key === serverSavedKeyRef.current) return;
    const timer = setTimeout(() => {
      const configJson = JSON.stringify(map);
      void api.saveLastConfig({ configJson })
        .then(() => { serverSavedKeyRef.current = key; })
        .catch(() => { /* local copy kept; next change retries */ });
    }, 600);
    return () => clearTimeout(timer);
  }, [form, toolName, group, showNegative, showAdvanced, configHydrated, site]);

  // Any route that lands on a custom size (Remix, recipe, PNG metadata,
  // a tool default like 768×1344) records it as the last custom ratio,
  // so the Custom option always restores the most recent custom size.
  useEffect(() => {
    if (isAspectPreset(form.width, form.height)) return;
    if (form.customWidth === form.width && form.customHeight === form.height) return;
    setForm((f) => (isAspectPreset(f.width, f.height)
      || (f.customWidth === f.width && f.customHeight === f.height)
      ? f
      : { ...f, customWidth: f.width, customHeight: f.height }));
  }, [form.width, form.height, form.customWidth, form.customHeight]);

  // A landed quote opens the confirm sheet even if this page was reloaded
  // (or the mobile webview restarted) while quoting — the sheet is derived
  // from server state, not only from the tap that requested the quote.
  const shownQuoteIds = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!data || quoteJobs) return;
    // Wait for every quote in a multi-image batch before opening.
    if (pendingQuotes.some((id) =>
      data.jobs.find((j) => j.id === id)?.status === "quoting")) return;
    const quoted = data.jobs.filter(
      (j) => j.status === "quoted" && !shownQuoteIds.current.has(j.id));
    if (!quoted.length) return;
    for (const j of quoted) shownQuoteIds.current.add(j.id);
    setQuoteJobs(quoted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, quoteJobs]);
  useEffect(() => { setLogoBroken(false); }, [logo?.customUrl]);
  const headerLogoSrc = logo?.mode === "custom" && logo.customUrl && !logoBroken
    ? logo.customUrl : taLogo;

  // Open the confirm sheet once every quote requested this session lands.
  // A job still showing as draft (stale state right after creation) or
  // quoting is in flight — keep waiting and polling. Only a quoted job, or
  // a draft/failed/canceled job carrying an error, resolves the wait.
  useEffect(() => {
    if (!pendingQuotes.length || !data) return;
    const jobs = pendingQuotes.map((id) => data.jobs.find((j) => j.id === id));
    const inFlight = jobs.some((j) =>
      !j || j.status === "quoting" || (j.status === "draft" && !j.error));
    if (inFlight) return;
    setPendingQuotes([]);
    const quoted = jobs.filter((j): j is Job => !!j && j.status === "quoted");
    if (quoted.length === pendingQuotes.length) setQuoteJobs(quoted);
    else {
      const failed = jobs.find((j) => j?.error);
      setNotice(failed?.error
        ? `Quote rejected: ${failed.error} Nothing was spent. Adjust and try again — the draft is in the jobs list.`
        : "Quote did not complete. Nothing was spent.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, pendingQuotes.join(",")]);

  const fail = (e: unknown) => setNotice(e instanceof Error ? e.message : String(e));
  const mut = <T,>(fn: (a: T) => Promise<unknown>, ok?: string) => ({
    mutationFn: fn,
    onSuccess: () => { if (ok) setNotice(ok); invalidate(); },
    onError: fail,
  });
  const starMut = useMutation(mut((a: { ids: number[]; starred: boolean }) => api.setStarred(a)));
  const moveMut = useMutation(mut((a: { ids: number[]; folderId: number | null }) => api.moveToFolder(a), "Moved."));
  const deleteMut = useMutation(mut((a: { ids: number[] }) => api.deleteOutputs(a), "Deleted."));
  const folderMut = useMutation(mut((a: { name: string }) => api.createFolder(a), "Folder created."));
  const renameMut = useMutation(mut((a: { id: number; name: string }) => api.renameFolder(a), "Folder renamed."));
  const delFolderMut = useMutation(mut((a: { id: number }) => api.deleteFolder(a), "Folder deleted; outputs kept as unfiled."));
  const logoModeMut = useMutation(mut((a: { mode: "default" | "custom" }) => api.setLogoMode(a)));
  const logoLoadMut = useMutation(mut((a: { customId: string }) => api.loadCustomLogo(a),
    "Loading that TensorArt image as your logo — it appears in the header when it lands."));
  const recipeMut = useMutation(mut((a: { name: string; toolName: string; formJson: string }) => api.saveRecipe(a), "Recipe saved."));
  const delRecipeMut = useMutation(mut((a: { id: number }) => api.deleteRecipe(a), "Recipe deleted."));
  // Shown beside the Import button in the gallery (the general notice
  // lives in the workspace bar, out of sight on the mobile gallery tab).
  const [importNotice, setImportNotice] = useState("");
  const importMut = useMutation({
    mutationFn: () => api.importHistory({}),
    onSuccess: (r) => {
      const toImport = r.total - r.alreadyImported - r.skippedDeleted;
      const deletedNote = r.skippedDeleted > 0
        ? ` ${r.skippedDeleted} deleted generation(s) stay deleted.` : "";
      setImportNotice(toImport > 0
        ? `Importing ${toImport} earlier generation(s) into the gallery — they appear here as Imported history. No credits spent.${deletedNote}`
        : `Nothing new to import.${deletedNote}`);
      invalidate();
    },
    onError: (e: unknown) => {
      setImportNotice(e instanceof Error ? e.message : String(e));
    },
  });
  const jobMut = useMutation(mut(async (a: { kind: "cancel" | "retry" | "delete" | "quote" | "run"; id: number }) => {
    if (a.kind === "cancel") return api.cancelJob({ jobId: a.id });
    if (a.kind === "retry") return api.retryJob({ jobId: a.id });
    if (a.kind === "delete") return api.deleteJob({ jobId: a.id });
    if (a.kind === "quote") return api.quoteJob({ jobId: a.id });
    return api.runJob({ jobId: a.id });
  }));

  function selectTool(t: ToolDef) {
    configDirtyRef.current = true;
    // Picking a model collapses the picker back to only the selected one.
    setModelPickerOpen(false);
    // Keep the outgoing tool's configuration, restore the incoming tool's
    // last configuration if it has one (per mode), otherwise start from
    // the current form with that tool's defaults applied.
    formsByToolRef.current = { ...formsByToolRef.current, [toolName]: form };
    setToolName(t.name);
    setGroup(t.group);
    const saved = formsByToolRef.current[t.name];
    if (saved && t.name !== toolName) {
      setForm(t.variant === "h3" ? normalizeH3Form(saved) : saved);
    } else if (t.name !== toolName) {
      const p: Partial<FormState> = { ...(t.defaults ?? {}) };
      if (t.selects) {
        for (const s of t.selects) if (!t.defaults?.[s.key]) p[s.key] = s.def;
      }
      // Img2Img / Edit / Inpaint start at aspect "auto": Qwen/FLUX.3 edit
      // preserves Image 1's aspect via auto + resolution, and img2img /
      // inpaint follow the source image. A leftover "16:9" default would
      // override the tool's own 768×1344 size and the source aspect.
      if (["community_img2img", "community_image_edit", "community_inpaint"].includes(t.name)) {
        p.aspect = "auto";
      }
      // A mode with no saved configuration starts from its defaults:
      // the prompt carries over, but the seed defaults to empty (random)
      // instead of inheriting another mode's fixed seed — and H3 video
      // starts with its own empty checkpoint instead of inheriting the
      // image checkpoint the previous mode was using.
      setForm((f) => {
        const next = { ...f, ...p, seed: "" };
        if (t.variant === "h3") {
          next.checkpointId = "";
          next.checkpointName = "";
          next.checkpointModelFileId = "";
          return normalizeH3Form(next);
        }
        return next;
      });
    }
    if (t.refs) setRefs((r) => r.slice(0, t.refs!.max));
    setNotice("");
  }

  function resetToDefaults() {
    configDirtyRef.current = true;
    const p: Partial<FormState> = { ...(tool.defaults ?? {}) };
    if (tool.selects) {
      for (const s of tool.selects) if (!tool.defaults?.[s.key]) p[s.key] = s.def;
    }
    const reset: FormState = {
      ...DEFAULT_FORM,
      // Keep the typed prompt/negative so a reset never loses work.
      prompt: form.prompt,
      negative: form.negative,
      loras: tool.variant === "community" ? DEFAULT_FORM.loras : [],
      ...p,
      // Default seed is empty (random), whatever the tool defaults say.
      seed: "",
    };
    formsByToolRef.current = { ...formsByToolRef.current, [toolName]: reset };
    setForm(reset);
    setShowNegative(true);
    setShowAdvanced(false);
    setNotice(`Settings for ${tool.label} reset to defaults (prompt kept, seed empty for random). This becomes the saved configuration for this mode.`);
  }

  async function addFiles(files: FileList | File[]) {
    const max = tool.refs?.max ?? 0;
    const list = Array.from(files).slice(0, Math.max(0, max - refs.length));
    const added: RefFile[] = [];
    for (const f of list) {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = reject;
        r.readAsDataURL(f);
      });
      added.push({
        id: uid(), filename: f.name, contentType: f.type || "application/octet-stream",
        previewUrl: URL.createObjectURL(f),
        dataBase64: dataUrl.split(",")[1] ?? "",
      });
    }
    if (added.length) setRefs((r) => [...r, ...added].slice(0, max));
  }

  // Alternative to direct file upload: paste an image or video URL.
  // Images and direct video files are fetched+validated server-side
  // (magic-byte sniff, size caps); a video page link is extracted with
  // yt-dlp via the agent bridge — on demand only, this tap is the
  // confirmation, nothing downloads in the background.
  const [refUrlStatus, setRefUrlStatus] = useState("");
  async function probeDuration(previewUrl: string): Promise<number | undefined> {
    return new Promise((resolve) => {
      const v = document.createElement("video");
      v.preload = "metadata";
      v.onloadedmetadata = () => resolve(Number.isFinite(v.duration) ? v.duration : undefined);
      v.onerror = () => resolve(undefined);
      v.src = previewUrl;
    });
  }
  async function addFetchedRef(
    r: { filename: string; contentType: string; dataBase64: string },
    url: string, max: number, durationSeconds?: number,
  ) {
    const previewUrl = `data:${r.contentType};base64,${r.dataBase64}`;
    const duration = durationSeconds
      ?? (r.contentType.startsWith("video/") ? await probeDuration(previewUrl) : undefined);
    if (duration && duration > 180) {
      throw new Error(`That video is ${duration.toFixed(1)}s — reference videos are capped at 180s. Paste a shorter clip or upload one directly.`);
    }
    setRefs((prev) => [...prev, {
      id: uid(), filename: r.filename, contentType: r.contentType,
      previewUrl, dataBase64: r.dataBase64, sourceUrl: url,
      ...(duration ? { durationSeconds: duration } : {}),
    }].slice(0, max));
    setRefUrl("");
    setNotice(`${r.contentType.startsWith("video/") ? "Video" : "Image"} added from URL (${r.filename}${duration ? `, ${duration.toFixed(1)}s` : ""}).`);
  }
  // Civitai page links (civitai.com / civitai.red image, model, post)
  // return HTML, not a file, and direct fetches get blocked — resolve
  // them through the Civitai API instead (agent bridge, saved key).
  // Direct CDN files (image.civitai.com/…) try the fast direct fetch
  // first and fall back to the API resolve if that fails to load.
  function civitaiHostKind(url: string): "page" | "cdn" | null {
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (["civitai.com", "www.civitai.com", "civitai.red", "www.civitai.red"].includes(host)) return "page";
      if (host === "image.civitai.com" || host === "image.civitai.red") return "cdn";
    } catch { /* not a URL — normal validation reports it */ }
    return null;
  }
  async function resolveCivitai(
    url: string, want: "image" | "media",
    setStatus: (s: string) => void,
  ): Promise<{ filename: string; contentType: string; dataBase64: string; kind: "image" | "video" }> {
    setStatus("Resolving Civitai link via the Civitai API… this can take a minute.");
    const { token } = await api.startCivitaiResolve({ url, want });
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const s = await api.getCivitaiResolved({ token });
      if (s.status === "error") throw new Error(s.error ?? "Could not resolve that Civitai link.");
      if (s.status === "ready" && s.dataBase64 && s.filename && s.contentType && s.kind) {
        return { filename: s.filename, contentType: s.contentType, dataBase64: s.dataBase64, kind: s.kind };
      }
    }
    throw new Error("Civitai resolve timed out. Paste the link again, or upload the file directly.");
  }
  async function addRefFromUrl() {
    const url = refUrl.trim();
    if (!url) { setRefUrlError("Paste an image or video URL first."); return; }
    const max = tool.refs?.max ?? 0;
    if (!max) { setRefUrlError("This tool takes no reference media."); return; }
    if (refs.length >= max) { setRefUrlError(`Already at the ${max}-reference limit for this tool.`); return; }
    const acceptsVideo = !!tool.refs?.media;
    const path = (() => { try { return new URL(url).pathname.toLowerCase(); } catch { return ""; } })();
    const looksVideo = /\.(mp4|mov|webm|m4v)$/.test(path);
    const looksImage = /\.(png|jpe?g|webp)$/.test(path);
    const civitai = civitaiHostKind(url);
    if (looksVideo && !acceptsVideo && civitai !== "page") {
      setRefUrlError(`${tool.label} takes image input only — paste an image URL, or pick Reference to Video for video input.`);
      return;
    }
    setRefUrlBusy(true);
    setRefUrlError("");
    try {
      if (civitai === "page") {
        // Civitai image/model/post page: resolve via the Civitai API,
        // never fetch the page directly.
        const r = await resolveCivitai(url, acceptsVideo ? "media" : "image", setRefUrlStatus);
        if (r.kind === "video" && !acceptsVideo) {
          throw new Error(`That Civitai link resolves to a video, but ${tool.label} takes image input only — paste a Civitai image/model link, or pick Reference to Video.`);
        }
        await addFetchedRef(r, url, max);
        return;
      }
      if (looksImage || !acceptsVideo) {
        try {
          await addFetchedRef(await api.fetchImageUrl({ url }), url, max);
        } catch (e) {
          if (civitai !== "cdn") throw e;
          // Direct Civitai CDN file failed to load: resolve via API.
          const r = await resolveCivitai(url, "image", setRefUrlStatus);
          if (r.kind !== "image") throw new Error("That Civitai link resolves to a video, not an image.");
          await addFetchedRef(r, url, max);
        }
        return;
      }
      if (looksVideo) {
        try {
          await addFetchedRef(await api.fetchVideoUrl({ url }), url, max);
        } catch (e) {
          if (civitai !== "cdn") throw e;
          const r = await resolveCivitai(url, "media", setRefUrlStatus);
          await addFetchedRef(r, url, max);
        }
        return;
      }
      // No clear extension: try image, then direct video, then extract.
      try {
        await addFetchedRef(await api.fetchImageUrl({ url }), url, max);
        return;
      } catch { /* not an image — fall through to video */ }
      try {
        await addFetchedRef(await api.fetchVideoUrl({ url }), url, max);
        return;
      } catch (e) {
        if (!(e instanceof Error) || !e.message.startsWith("NOT_DIRECT_VIDEO")) throw e;
      }
      setRefUrlStatus("Extracting video from that page (yt-dlp)… this can take a minute.");
      const { token } = await api.startVideoExtract({ url });
      for (let i = 0; i < 100; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const s = await api.getFetchedVideo({ token });
        if (s.status === "error") throw new Error(s.error ?? "Could not extract that video.");
        if (s.status === "ready" && s.dataBase64 && s.filename && s.contentType) {
          await addFetchedRef(
            { filename: s.filename, contentType: s.contentType, dataBase64: s.dataBase64 },
            url, max, s.durationSeconds ?? undefined);
          return;
        }
      }
      throw new Error("Video extraction timed out. Paste a direct .mp4 link or upload the file directly.");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setRefUrlError(msg
        .replace(/^NOT_DIRECT_VIDEO: /, "That URL is not a direct video file. ")
        .replace(/^CIVITAI_LINK: /, "Civitai link: "));
    } finally { setRefUrlBusy(false); setRefUrlStatus(""); }
  }

  function addRefFromOutput(o: Output) {
    const max = tool.refs?.max ?? 0;
    if (!max) { setNotice("This tool takes no reference image. Pick Img2Img, Edit, or a video tool first."); return; }
    if (refs.length >= max) { setNotice(`Already at the ${max}-reference limit for this tool.`); return; }
    setRefs((r) => [...r, {
      id: uid(), filename: o.filename, contentType: o.contentType,
      previewUrl: previewSrc(o), sourceOutputId: o.id,
    }]);
    setRefPicker(false);
    setNotice("Reference added.");
  }

  function insertTag(tag: string) {
    if (!tag) return;
    patch({ prompt: form.prompt ? `${form.prompt.replace(/\s+$/, "")} ${tag} ` : `${tag} ` });
  }

  // On-demand only: runs solely from the Enhance Prompt icon tap. The
  // result is shown for review; the original is replaced only if the
  // user taps Use enhanced.
  async function enhancePrompt() {
    if (!form.prompt.trim()) { setNotice("Write a prompt first, then tap Enhance."); return; }
    if (enhanceBusy) return;
    setEnhanceBusy(true);
    setNotice("");
    try {
      const r = await api.enhancePrompt({
        prompt: form.prompt,
        toolName: tool.name,
        toolLabel: tool.label,
        checkpointName: tool.variant === "community" ? form.checkpointName : "",
        // MiniMax-H3: the official h3-prompt-writing structure needs the
        // requested length and the reference tags in upload order
        // (image tool: first frame = <Picture 1>, last = <Picture 2>).
        ...(tool.variant === "h3" ? {
          durationSeconds: Math.min(15, Math.max(4, Number(form.duration) || 5)),
          references: refs.map((ref, i) => ({
            tag: refTag(tool, ref, refs) || `<Picture ${i + 1}>`,
            kind: ref.contentType.startsWith("video/") ? "video"
              : ref.contentType.startsWith("audio/") ? "audio" : "image",
            filename: ref.filename,
          })),
        } : {}),
      });
      setEnhanceView({ original: form.prompt, enhanced: r.enhanced, guideLabel: r.guideLabel });
    } catch (e) { fail(e); } finally { setEnhanceBusy(false); }
  }

  // On-demand only: runs solely from a Caption icon tap on that one image.
  // The caption enters the prompt field only if the user confirms.
  async function captionImage(previewUrl: string, filename: string, key: string) {
    if (captionBusyKey) return;
    setCaptionBusyKey(key);
    setNotice("");
    try {
      const dataBase64 = await imageUrlToJpegBase64(previewUrl);
      const r = await api.captionImage({
        dataBase64,
        mimeType: "image/jpeg",
        filename,
        toolName: tool.name,
        toolLabel: tool.label,
        checkpointName: tool.variant === "community" ? form.checkpointName : "",
      });
      setCaptionView({ previewUrl, filename, caption: r.caption, guideLabel: r.guideLabel });
    } catch (e) { fail(e); } finally { setCaptionBusyKey(""); }
  }

  // Caption by URL: validate + preview first; captioning itself still
  // runs only when the user taps Caption in the sheet.
  async function fetchCaptionUrl() {
    const url = captionUrl.trim();
    if (!url) { setCaptionUrlError("Paste an image URL first."); return; }
    setCaptionUrlBusy(true);
    setCaptionUrlError("");
    try {
      const civitai = civitaiHostKind(url);
      let r: { filename: string; contentType: string; dataBase64: string };
      if (civitai === "page") {
        // Civitai image/model/post page: resolve via the Civitai API.
        const resolved = await resolveCivitai(url, "image", setCaptionUrlStatus);
        if (resolved.kind !== "image") {
          throw new Error("That Civitai link resolves to a video — captioning needs an image. Paste a Civitai image/model link instead.");
        }
        r = resolved;
      } else {
        try {
          r = await api.fetchImageUrl({ url });
        } catch (e) {
          if (civitai !== "cdn") throw e;
          // Direct Civitai CDN file failed to load: resolve via API.
          const resolved = await resolveCivitai(url, "image", setCaptionUrlStatus);
          if (resolved.kind !== "image") {
            throw new Error("That Civitai link resolves to a video — captioning needs an image.");
          }
          r = resolved;
        }
      }
      setCaptionPreview({
        previewUrl: `data:${r.contentType};base64,${r.dataBase64}`,
        filename: r.filename,
      });
    } catch (e) {
      setCaptionPreview(null);
      const msg = e instanceof Error ? e.message : String(e);
      setCaptionUrlError(msg.replace(/^CIVITAI_LINK: /, "Civitai link: "));
    } finally { setCaptionUrlBusy(false); setCaptionUrlStatus(""); }
  }

  async function generate() {
    setNotice("");
    let inputsJson: string;
    try {
      inputsJson = JSON.stringify(buildInputs(tool, form, refs));
    } catch (e) { fail(e); return; }
    setBusy(tool.quote ? "Getting quote…" : "Submitting…");
    try {
      const copies = tool.hasCount ? 1 : form.count;
      const { jobIds } = await api.createJobs({
        toolName: tool.name, toolLabel: tool.label, kind: tool.kind,
        // Original text exactly as typed, for gallery display/copying.
        // Only the positional inputsJson is normalized for the API.
        prompt: form.prompt,
        formJson: JSON.stringify({
          toolName: tool.name, form, site,
          originalPrompt: form.prompt, originalNegative: form.negative,
        }),
        inputsJsonList: Array.from({ length: copies }, () => inputsJson),
        estimatedCost: costs[tool.name] ?? tool.cost,
        inputs: refs.map((r) => ({
          filename: r.filename, contentType: r.contentType,
          ...(r.dataBase64 ? { dataBase64: r.dataBase64 } : {}),
          ...(r.sourceOutputId ? { sourceOutputId: r.sourceOutputId } : {}),
        })),
      });
      invalidate();
      if (tool.quote) {
        setPendingQuotes(jobIds);
        for (const id of jobIds) await api.quoteJob({ jobId: id });
        invalidate();
        setNotice("Getting your quote from TensorArt — the confirm sheet opens here when it lands. Nothing is spent yet.");
      } else {
        for (const id of jobIds) await api.runJob({ jobId: id });
        invalidate();
        setNotice(`Generating with ${tool.label} — est. ${fmtCredits(estCost)} credits. Results land in the gallery.`);
      }
    } catch (e) { setPendingQuotes([]); fail(e); } finally { setBusy(""); }
  }

  async function confirmQuote() {
    if (!quoteJobs) return;
    setBusy("Submitting…");
    try {
      for (const j of quoteJobs) await api.runJob({ jobId: j.id });
      setNotice("Generating — results land in the gallery when finished.");
      setQuoteJobs(null);
      invalidate();
    } catch (e) { fail(e); } finally { setBusy(""); }
  }

  async function cancelQuote() {
    if (!quoteJobs) return;
    for (const j of quoteJobs) await api.cancelJob({ jobId: j.id }).catch(() => undefined);
    setQuoteJobs(null);
    setNotice("Quote cancelled. Nothing was spent.");
    invalidate();
  }

  function openLogoModal() {
    setLogoIdInput(logo?.customId ?? "");
    setLogoInputError("");
    setLogoModal(true);
  }

  function submitCustomLogo() {
    const raw = logoIdInput.trim();
    // Accept a bare ID or a pasted tensor.art/images/<id> URL (image ID wins over post_id).
    const id = raw.match(/images\/(\d{6,25})/)?.[1]
      ?? raw.match(/^\d{6,25}$/)?.[0]
      ?? raw.match(/post_id=(\d{6,25})/)?.[1]
      ?? raw.match(/(\d{6,25})/)?.[1];
    if (!id) {
      setLogoInputError("Enter a TensorArt image/post ID (digits), or paste its tensor.art/images/… link.");
      return;
    }
    setLogoInputError("");
    setLogoIdInput(id);
    logoLoadMut.mutate({ customId: id });
  }

  async function checkConnection() {
    setConnMsg("Checking… (agent runs the live tool list)");
    try {
      await api.checkConnection({});
      setConnMsg("Check requested — costs refresh here in a moment.");
    } catch (e) {
      setConnMsg(e instanceof Error ? e.message : String(e));
    }
  }

  async function remix(original: Output) {
    let o = original;
    // On demand only: if prompt/model/seed is not stored and the PNG
    // metadata was never read, read it now (once; cached server-side).
    if (pngMetadataNeeded(o)) {
      setNotice("Reading this image's PNG metadata for Remix…");
      try {
        const meta = await readAndCacheMetadata(o);
        let parsed: Record<string, unknown> = {};
        try { parsed = JSON.parse(o.formJson) as Record<string, unknown>; }
        catch { parsed = {}; }
        o = {
          ...o,
          prompt: o.prompt || meta.prompt || "",
          formJson: JSON.stringify({ ...parsed, pngMetadata: meta }),
        };
      } catch { /* remix from recorded metadata instead */ }
    }
    configDirtyRef.current = true;
    const meta = parseOutputMeta(o);
    // Site of the original generation, if recorded: remixing under a
    // different site re-quotes there, with that site's credits and
    // checkpoint availability — warn instead of silently switching.
    let originalSite: string | null = null;
    try {
      const parsed = JSON.parse(o.formJson) as { site?: unknown };
      if (typeof parsed.site === "string" && parsed.site) originalSite = parsed.site;
    } catch { /* no recorded site */ }
    // The previous generation's seed becomes the Workspace seed option:
    // fixed with that exact number, shown as "Use fixed seed '<number>'",
    // until the user clears it back to random. No recorded seed (the
    // generation itself ran random) leaves the seed empty.
    const seed = seedOfOutput(o);
    let toolNameSaved = o.toolName;
    try {
      toolNameSaved = (JSON.parse(o.formJson) as { toolName?: string }).toolName ?? o.toolName;
    } catch { /* keep the row's tool name */ }
    const t = TOOLS.find((x) => x.name === toolNameSaved);
    if (t) { setToolName(t.name); setGroup(t.group); }
    setModelPickerOpen(false);
    setForm({
      ...DEFAULT_FORM,
      ...(meta.form ?? {}),
      prompt: meta.prompt,
      ...(meta.form && typeof meta.form.negative === "string"
        ? { negative: meta.negative }
        : {}),
      seed,
    });
    setLightboxId(null);
    setMobileTab("workspace");
    window.scrollTo({ top: 0, behavior: "smooth" });
    const seedNote = seed
      ? meta.png?.seed === seed && meta.png.requestedSeed === "-1"
        ? `Use fixed seed '${seed}' — the actual seed from the PNG workflow metadata (-1 random was requested). Tap Random seed in Settings to clear it.`
        : t && !toolSupportsSeed(t)
        ? `That generation used fixed seed '${seed}', but ${t.label} has no seed input on the API.`
        : `Use fixed seed '${seed}' — the same seed as that generation. Tap Random seed in Settings to clear it.`
      : "Seed is empty (random) — that generation had no fixed seed recorded.";
    const siteNote = originalSite && originalSite !== site
      ? ` That generation ran on ${SITES[originalSite as Site]?.label ?? originalSite}; re-quoting under ${SITES[site].label} — credits and checkpoint availability may differ.`
      : "";
    setNotice(`Remix loaded: ${o.toolLabel} settings restored. ${seedNote} Reference images are not restored — re-add them if needed.${siteNote}`);
  }

  function applyRecipe(formJson: string, toolNameSaved: string) {
    configDirtyRef.current = true;
    try {
      const parsed = JSON.parse(formJson) as { form?: FormState };
      const t = TOOLS.find((x) => x.name === toolNameSaved);
      if (t) { setToolName(t.name); setGroup(t.group); }
      setModelPickerOpen(false);
      const seed = normalizeSeed(parsed.form?.seed);
      if (parsed.form) setForm({ ...DEFAULT_FORM, ...parsed.form, seed });
      setNotice(seed
        ? `Recipe applied. Use fixed seed '${seed}'.`
        : "Recipe applied. Seed is empty (random).");
    } catch { setNotice("Could not read that recipe."); }
  }

  // ---- PNG metadata: read / paste / upload / apply ----
  function applyPngMetadata(meta: PngMetadata) {
    if (!meta.hasGenerationData) {
      setNotice(meta.hasMetadata
        ? "No generation data could be read from that — nothing was applied."
        : "No PNG metadata in that file — nothing was applied. Recorded/manual metadata is kept as is.");
      return;
    }
    configDirtyRef.current = true;
    const useCommunity = !!meta.checkpointId
      || meta.loras.some((l) => l.modelId);
    if (useCommunity) {
      setToolName("community_text2image");
      setGroup("Text2Img");
      setModelPickerOpen(false);
    }
    const patchForm: Partial<FormState> = {};
    if (meta.prompt) patchForm.prompt = meta.prompt;
    if (meta.negative) patchForm.negative = meta.negative;
    if (meta.checkpointId) patchForm.checkpointId = meta.checkpointId;
    if (meta.checkpointName
      && meta.checkpointId !== form.checkpointId) {
      patchForm.checkpointName = meta.checkpointName;
    }
    if (meta.width) patchForm.width = meta.width;
    if (meta.height) patchForm.height = meta.height;
    if (meta.steps != null) patchForm.steps = meta.steps;
    if (meta.cfg != null) patchForm.cfg = meta.cfg;
    if (meta.sampler) patchForm.sampler = meta.sampler;
    if (meta.scheduler) patchForm.scheduler = meta.scheduler;
    if (meta.shift != null) patchForm.shift = meta.shift;
    if (meta.seed) patchForm.seed = meta.seed;
    else if (meta.requestedSeed === "-1") patchForm.seed = "";
    const metaLoras = meta.loras.filter((l) => l.modelId);
    if (metaLoras.length) {
      patchForm.loras = metaLoras.map((l) => ({
        modelId: l.modelId!,
        name: form.loras.find((e) => e.modelId === l.modelId)?.name || l.name,
        weight: l.weight ?? 0.8,
      }));
    }
    setForm((f) => ({ ...f, ...patchForm }));
    if (meta.negative) setShowNegative(true);
    setMetadataView(null);
    setLightboxId(null);
    setMobileTab("workspace");
    window.scrollTo({ top: 0, behavior: "smooth" });
    const seedNote = meta.seed
      ? `Use fixed seed '${meta.seed}'${meta.requestedSeed === "-1" ? " (the actual seed from the workflow; -1 random was requested)" : ""}.`
      : "Seed is empty (random) — no actual seed was recorded.";
    const refOnly = [
      meta.clipSkip != null ? `clip skip ${meta.clipSkip}` : "",
      meta.ensd != null ? `ENSD ${meta.ensd}` : "",
      meta.vae ? `VAE ${meta.vae}` : "",
    ].filter(Boolean).join(", ");
    setNotice(`Metadata applied to Workspace${useCommunity ? " (Community Checkpoint)" : ""}: ${meta.checkpointName ?? "model not recorded"}${meta.baseModel ? ` · ${meta.baseModel}` : ""}, ${meta.width && meta.height ? `${meta.width}×${meta.height}` : "size not recorded"}, ${meta.steps ?? "steps not recorded"} steps. ${seedNote}${refOnly ? ` For reference only (no API input): ${refOnly}.` : ""}`);
  }

  async function openMetadataFile(file: File) {
    setMetadataBusy("Reading metadata…");
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const meta = await parsePngMetadata(bytes);
      const dataBase64 = bytesToBase64(bytes);
      setPasteText("");
      setMetadataView({
        title: file.name,
        previewUrl: URL.createObjectURL(file),
        meta,
        pending: {
          filename: file.name,
          contentType: file.type || "image/png",
          dataBase64,
          previewUrl: URL.createObjectURL(file),
        },
      });
    } catch (e) { fail(e); } finally { setMetadataBusy(""); }
  }

  /**
   * On-demand read: fetch this one image's file, parse its PNG chunks,
   * and cache the result on the output row. Never called for the whole
   * gallery, and never when recorded/cached metadata is sufficient.
   */
  async function readAndCacheMetadata(o: Output): Promise<PngMetadata> {
    const cached = pngMetaOf(o);
    if (cached) return cached;
    const res = await fetch(o.url);
    if (!res.ok) throw new Error(`Could not load the image file (${res.status}).`);
    const meta = await parsePngMetadata(new Uint8Array(await res.arrayBuffer()));
    await api.saveReadMetadata({
      outputId: o.id, metadataJson: JSON.stringify(meta),
    });
    invalidate();
    return meta;
  }

  async function readGalleryMetadata(o: Output) {
    const cached = pngMetaOf(o);
    if (cached) {
      // Already read once and cached — show it, never re-parse.
      setPasteText("");
      setMetadataView({ title: o.filename, previewUrl: previewSrc(o), meta: cached, outputId: o.id });
      return;
    }
    setMetadataBusy("Reading metadata…");
    setPasteText("");
    setMetadataView({ title: o.filename, previewUrl: previewSrc(o), meta: null, outputId: o.id });
    try {
      const meta = await readAndCacheMetadata(o);
      setMetadataView({ title: o.filename, previewUrl: previewSrc(o), meta, outputId: o.id });
    } catch (e) {
      setMetadataView(null);
      fail(e);
    } finally { setMetadataBusy(""); }
  }

  async function addPendingToGallery() {
    const pending = metadataView?.pending;
    if (!pending) return;
    setMetadataBusy("Adding to gallery…");
    try {
      // WebP preview from the picked file itself, so the gallery never
      // has to load the original just to display it.
      let previewDataBase64: string | undefined;
      try {
        const fileBlob = await (await fetch(pending.previewUrl)).blob();
        const preview = await makeWebpPreview(fileBlob, "image");
        if (preview && preview.size < fileBlob.size) {
          previewDataBase64 = await blobToBase64(preview);
        }
      } catch { /* preview is generated later by the converter instead */ }
      const r = await api.uploadOutput({
        filename: pending.filename,
        contentType: (["image/png", "image/jpeg", "image/webp", "image/gif"]
          .includes(pending.contentType)
          ? pending.contentType : "image/png") as
          "image/png" | "image/jpeg" | "image/webp" | "image/gif",
        dataBase64: pending.dataBase64,
        ...(pasteText.trim() ? { pastedText: pasteText } : {}),
        ...(previewDataBase64 ? { previewDataBase64 } : {}),
      });
      setMetadataView(null);
      setPasteText("");
      setMobileTab("gallery");
      invalidate();
      setNotice(r.hasGenerationData
        ? "Added to the gallery with its embedded PNG metadata — open it for the full detail, or Remix to reuse the settings."
        : "Added to the gallery. This PNG has no embedded metadata, so its generation fields are not recorded — paste generation data on it if you have it.");
    } catch (e) { fail(e); } finally { setMetadataBusy(""); }
  }

  async function savePastedToOutput() {
    const outputId = metadataView?.outputId;
    if (!outputId || !pasteText.trim()) return;
    setMetadataBusy("Saving pasted data…");
    try {
      const r = await api.savePastedMetadata({ outputId, text: pasteText });
      const meta = JSON.parse(r.metadataJson) as PngMetadata;
      setMetadataView((v) => (v ? { ...v, meta, pasteMode: false } : v));
      invalidate();
      setNotice(r.hasGenerationData
        ? "Pasted generation data saved on this image — detail and Remix now use it."
        : "Nothing recognisable in that pasted text — recorded metadata kept as is.");
    } catch (e) { fail(e); } finally { setMetadataBusy(""); }
  }

  // Filter options actually present in the gallery, with counts.
  const filterOptions = useMemo(() => {
    const count = (values: string[]) => {
      const map = new Map<string, number>();
      for (const v of values) if (v) map.set(v, (map.get(v) ?? 0) + 1);
      return [...map.entries()]
        .map(([value, n]) => ({ value, n }))
        .sort((a, b) => b.n - a.n || a.value.localeCompare(b.value));
    };
    const infos = (data?.outputs ?? []).map(outputFilterInfo);
    return {
      models: count(infos.map((i) => i.model)),
      modes: count(infos.map((i) => i.mode)),
      loras: count(infos.flatMap((i) => i.loras)),
      sizes: count(infos.map((i) => i.size)),
    };
  }, [data]);

  const outputs = useMemo(() => {
    let list = data?.outputs ?? [];
    if (filter === "image" || filter === "video") list = list.filter((o) => o.kind === filter);
    if (filter === "audio") list = [];
    if (starredOnly) list = list.filter((o) => o.starred);
    if (importedOnly) list = list.filter((o) => importedMeta(o));
    if (folderFilter === "unfiled") list = list.filter((o) => o.folderId == null);
    if (typeof folderFilter === "number") list = list.filter((o) => o.folderId === folderFilter);
    if (dateRange) {
      const [from, to] = dateRangeBounds(dateRange);
      list = list.filter((o) => {
        const t = new Date(o.createdAt).getTime();
        return t >= from && t <= to;
      });
    }
    if (modelFilter || modeFilter || loraFilter || sizeFilter || seedFilter.trim()) {
      list = list.filter((o) => {
        const info = outputFilterInfo(o);
        if (modelFilter && info.model !== modelFilter) return false;
        if (modeFilter && info.mode !== modeFilter) return false;
        if (loraFilter && !info.loras.includes(loraFilter)) return false;
        if (sizeFilter && info.size !== sizeFilter) return false;
        if (seedFilter.trim() && !info.seed.includes(seedFilter.trim())) return false;
        return true;
      });
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter((o) => {
        const info = outputFilterInfo(o);
        return info.prompt.toLowerCase().includes(q)
          || info.negative.toLowerCase().includes(q)
          || info.model.toLowerCase().includes(q)
          || info.loras.some((l) => l.toLowerCase().includes(q))
          || o.toolLabel.toLowerCase().includes(q)
          || o.filename.toLowerCase().includes(q)
          || o.formJson.toLowerCase().includes(q);
      });
    }
    if (sortOrder !== "newest") {
      list = [...list].sort((a, b) =>
        sortOrder === "oldest"
          ? new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
          : sortOrder === "credits"
            ? (b.credits ?? -1) - (a.credits ?? -1)
            : b.sizeBytes - a.sizeBytes);
    }
    return list;
  }, [data, filter, starredOnly, importedOnly, folderFilter, search,
    dateRange, modelFilter, modeFilter, loraFilter, sizeFilter, seedFilter, sortOrder]);

  const activeFilterChips: { key: string; label: string; clear: () => void }[] = [
    ...(filter !== "all" ? [{ key: "kind", label: filter === "image" ? "Image" : filter === "video" ? "Video" : "Audio", clear: () => setFilter("all") }] : []),
    ...(starredOnly ? [{ key: "starred", label: "Starred", clear: () => setStarredOnly(false) }] : []),
    ...(importedOnly ? [{ key: "imported", label: "Imported history", clear: () => setImportedOnly(false) }] : []),
    ...(folderFilter !== "all" ? [{
      key: "folder",
      label: folderFilter === "unfiled" ? "Unfiled"
        : `Folder: ${data?.folders.find((f) => f.id === folderFilter)?.name ?? folderFilter}`,
      clear: () => setFolderFilter("all"),
    }] : []),
    ...(search.trim() ? [{ key: "prompt", label: `Prompt: “${search.trim()}”`, clear: () => setSearch("") }] : []),
    ...(dateRange ? [{ key: "date", label: `Date: ${dateRangeLabel(dateRange)}`, clear: () => setDateRange(null) }] : []),
    ...(modelFilter ? [{ key: "model", label: `Model: ${modelFilter}`, clear: () => setModelFilter("") }] : []),
    ...(modeFilter ? [{ key: "mode", label: `Mode: ${modeFilter}`, clear: () => setModeFilter("") }] : []),
    ...(loraFilter ? [{ key: "lora", label: `LoRA: ${loraFilter}`, clear: () => setLoraFilter("") }] : []),
    ...(sizeFilter ? [{ key: "size", label: `Size: ${sizeFilter}`, clear: () => setSizeFilter("") }] : []),
    ...(seedFilter.trim() ? [{ key: "seed", label: `Seed: ${seedFilter.trim()}`, clear: () => setSeedFilter("") }] : []),
  ];
  const clearAllFilters = () => {
    setFilter("all"); setStarredOnly(false); setImportedOnly(false);
    setFolderFilter("all"); setSearch(""); setDateRange(null);
    setModelFilter(""); setModeFilter(""); setLoraFilter("");
    setSizeFilter(""); setSeedFilter(""); setSortOrder("newest");
  };

  const activeJobs = (data?.jobs ?? []).filter((j) => j.status !== "done").slice(0, 8);
  const lightbox = lightboxId != null ? (data?.outputs ?? []).find((o) => o.id === lightboxId) : undefined;
  const listCard = listCardId != null ? (data?.outputs ?? []).find((o) => o.id === listCardId) : undefined;
  const viewerOutput = viewerId != null ? (data?.outputs ?? []).find((o) => o.id === viewerId) : undefined;
  const lightboxMeta = lightbox ? parseOutputMeta(lightbox) : null;
  const lightboxFolderName = lightbox?.folderId != null
    ? data?.folders.find((f) => f.id === lightbox.folderId)?.name ?? null
    : null;

  // Opening a detail view with missing prompt/model/seed reads the PNG
  // metadata once (cached after); sufficient recorded metadata is never
  // re-read from the file, and the gallery list never parses anything.
  const detailTarget = lightbox ?? listCard;
  useEffect(() => {
    if (!detailTarget || !pngMetadataNeeded(detailTarget)) return;
    if (metaAttemptedRef.current.has(detailTarget.id)) return;
    metaAttemptedRef.current.add(detailTarget.id);
    setAutoReadingId(detailTarget.id);
    void readAndCacheMetadata(detailTarget)
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => setAutoReadingId(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailTarget?.id, detailTarget?.formJson]);

  // Detail popup open: Escape closes it and the page behind does not
  // scroll (background scroll under a popup reads as glitching).
  useEffect(() => {
    if (listCardId == null && lightboxId == null && viewerId == null) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      // While the full-screen viewer is open it owns Escape (closing
      // only the viewer, leaving any detail popup underneath intact).
      if (e.key === "Escape" && viewerId == null) { setListCardId(null); setLightboxId(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [listCardId, lightboxId, viewerId]);

  // Apply (list-card popup): prompt text ONLY into the Workspace
  // prompt field — model, negative, settings/parameters and tool are
  // left exactly as they are.
  const applyPromptOnly = (o: Output) => {
    const prompt = parseOutputMeta(o).prompt;
    if (!prompt) {
      setNotice("No prompt recorded on this generation — nothing to apply.");
      return;
    }
    patch({ prompt });
    setListCardId(null);
    setPromptHidden(false);
    setWorkspaceHidden(false);
    expandPrompt(true);
    setMobileTab("workspace");
    window.scrollTo({ top: 0, behavior: "smooth" });
    setNotice("Prompt applied to the Workspace prompt field. Model and settings were not changed.");
  };

  const copyButton = (key: string, label: string, text: string) => (
    <button type="button" aria-label={label}
      className={`flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium ${
        copiedKey === key
          ? "bg-emerald-500/25 text-emerald-300"
          : "bg-[var(--surface3)] text-[var(--text)]"}`}
      onClick={() => void copyWithFeedback(key, text)}>
      {copiedKey === key ? <TaCheck size={15} /> : <TaCopy size={15} />}
      {copiedKey === key ? "Copied" : copiedKey === `error:${key}` ? "Copy failed" : "Copy"}
    </button>
  );
  const groupTools = TOOLS.filter((t) => t.group === group);
  const showNegativeField = (tool.variant === "community" && tool.name !== "community_image_edit") || !!tool.options?.negative;
  const negativeNote = tool.name.startsWith("text2image_qwen_image_21")
    ? "Negative prompts do not affect Qwen-Image 2.1 at CFG 1, so this preset has none."
    : tool.variant === "qwenEdit"
      ? "Negative prompts do not affect sampling at CFG 1."
      : "";

  const mediaCounts = {
    image: refs.filter((r) => r.contentType.startsWith("image/")).length,
    video: refs.filter((r) => r.contentType.startsWith("video/")).length,
    audio: refs.filter((r) => r.contentType.startsWith("audio/")).length,
  };

  const refsEditor = tool.refs && (
    <Section title={tool.refs.label} right={<span className="text-xs text-[var(--dim)]">{refs.length}/{tool.refs.max}</span>}>
      {tool.refs.media && (
        <p className="text-xs text-[var(--dim)]">
          Supports JPG, JPEG, PNG, WEBP, MP4, MOV, MP3, WAV · Image {mediaCounts.image}/9 · Video {mediaCounts.video}/3 · Audio {mediaCounts.audio}/3 · All {refs.length}/12
        </p>
      )}
      {tool.variant === "qwenEdit" && (
        <p className="text-xs text-[var(--dim)]">1–10 ordered images (PNG/JPEG/WebP). Refer to them in the prompt as &lt;image1&gt;, &lt;image2&gt;… — tap a tag under an image to insert it. Output keeps Image 1&apos;s aspect ratio, snapped to a 32px grid; the quote confirms the exact canvas size.</p>
      )}
      {tool.name === "community_image_edit" && (
        <p className="text-xs text-[var(--dim)]">1–10 ordered images (PNG/JPEG/WebP). Refer to them in the prompt as &lt;image1&gt;, &lt;image2&gt;… — tap a tag under an image to insert it. Qwen-Image-2.1 and FLUX.3-Image-Klein checkpoints only; FLUX.3 locks sampler euler / scheduler simple. Output keeps Image 1&apos;s aspect ratio at the chosen resolution budget; the quote confirms the exact canvas size.</p>
      )}
      {tool.name === "community_inpaint" && (
        <p className="text-xs text-[var(--dim)]">Exactly 2 images: the source first, then the mask. The mask must be an opaque grayscale PNG matching the source&apos;s exact dimensions (≤ 2048px) — white repaints, black keeps. Supported checkpoints: UNet families, FLUX.1, KREA_2, MOSS-Image, Qwen-Image-2.1. FLUX.2, FLUX.3-Image-Klein and MiniMax-H3-Image are rejected.</p>
      )}
      {tool.name === "image2video_minimax_h3" && (
        <p className="text-xs text-[var(--dim)]">First image = first frame. Add a second for the last frame.</p>
      )}
      <div className="flex flex-wrap gap-2">
        {refs.map((r, i) => {
          const tag = refTag(tool, r, refs);
          return (
            <div key={r.id} className="relative w-24">
              {r.contentType.startsWith("video/") ? (
                <video src={r.previewUrl} className="h-24 w-24 rounded-xl object-cover" muted />
              ) : r.contentType.startsWith("audio/") ? (
                <div className="flex h-24 w-24 items-center justify-center rounded-xl bg-[var(--surface3)]"><TaHeadphones size={28} /></div>
              ) : (
                <img src={r.previewUrl} alt={r.filename} title={r.sourceUrl ?? r.filename} className="h-24 w-24 rounded-xl object-cover" />
              )}
              <button type="button" aria-label={`Remove reference ${i + 1}`}
                className="absolute right-1 top-1 rounded-full bg-black/70 p-1"
                onClick={() => setRefs(refs.filter((x) => x.id !== r.id))}><TaClose size={13} /></button>
              <div className="mt-1 flex items-center justify-between">
                <button type="button" aria-label={`Move reference ${i + 1} earlier`} disabled={i === 0}
                  className="rounded p-1 disabled:opacity-30"
                  onClick={() => { const n = [...refs]; [n[i - 1], n[i]] = [n[i]!, n[i - 1]!]; setRefs(n); }}>
                  <TaChevronLeft size={14} /></button>
                {tag
                  ? <button type="button" title="Insert tag into prompt" className="text-xs text-[var(--accent2)]"
                      onClick={() => insertTag(tag)}>{tag}</button>
                  : <span className="max-w-14 truncate text-xs text-[var(--dim)]" title={r.sourceUrl ?? r.filename}>
                      {r.durationSeconds ? `${r.durationSeconds.toFixed(1)}s · ` : ""}{r.filename}</span>}
                <button type="button" aria-label={`Move reference ${i + 1} later`} disabled={i === refs.length - 1}
                  className="rounded p-1 disabled:opacity-30"
                  onClick={() => { const n = [...refs]; [n[i + 1], n[i]] = [n[i]!, n[i + 1]!]; setRefs(n); }}>
                  <TaChevronRight size={14} /></button>
              </div>
              {tool.name === "community_inpaint" && (
                <p className="mt-1 text-center text-xs font-medium text-[var(--dim)]">
                  {i === 0 ? "Source image" : i === 1 ? "Mask — white repaints" : `Image ${i + 1}`}
                </p>
              )}
              {r.contentType.startsWith("image/") && (
                <button type="button" aria-label={`Caption reference ${i + 1}`}
                  title={`Caption this image as a prompt for ${tool.label}`}
                  disabled={!!captionBusyKey}
                  className="mt-1 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg border border-sky-500/50 bg-[#0b1226] px-1 py-1 text-xs text-sky-300 disabled:opacity-50"
                  onClick={() => void captionImage(r.previewUrl, r.filename, r.id)}>
                  {captionBusyKey === r.id
                    ? <TaSpinner size={15} className="animate-spin" />
                    : <CaptionIcon size={17} />}
                  {captionBusyKey === r.id ? "Captioning…" : "Caption"}
                </button>
              )}
              {r.contentType === "image/png" && (
                <button type="button" className="mt-1 min-h-9 w-full rounded-lg bg-[var(--surface3)] px-1 py-1 text-xs"
                  onClick={async () => {
                    try {
                      const buf = r.dataBase64
                        ? Uint8Array.from(atob(r.dataBase64), (c) => c.charCodeAt(0))
                        : new Uint8Array(await (await fetch(r.previewUrl)).arrayBuffer());
                      const meta = await parsePngMetadata(buf);
                      setPasteText("");
                      setMetadataView({ title: r.filename, previewUrl: r.previewUrl, meta });
                    } catch (e) { fail(e); }
                  }}>
                  Read metadata</button>
              )}
            </div>
          );
        })}
        {refs.length < tool.refs.max && (
          <button type="button"
            className="flex h-24 w-24 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[var(--border)] text-sm text-[var(--dim)]"
            onClick={() => fileInput.current?.click()}>
            <TaPlus size={20} /> Upload
          </button>
        )}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <button type="button" className="min-h-11 flex-1 rounded-xl border border-[var(--border)] px-2 py-2 text-sm"
          onClick={() => fileInput.current?.click()}>
          <TaUpload size={14} className="mr-1 inline" /> Click or drag files here
        </button>
        <button type="button" className="min-h-11 flex-1 rounded-xl border border-[var(--border)] px-2 py-2 text-sm"
          onClick={() => setRefPicker(true)}>Select from gallery</button>
        <button type="button" aria-label="Caption an image"
          title={`Caption an image as a prompt for ${tool.label}`}
          disabled={!!captionBusyKey}
          className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-sky-500/50 bg-[#0b1226] px-2 py-2 text-sm text-sky-300 disabled:opacity-50"
          onClick={() => { setCaptionSheet(true); setCaptionUrlError(""); }}>
          {captionBusyKey === "file"
            ? <TaSpinner size={17} className="animate-spin" />
            : <CaptionIcon size={19} />}
          {captionBusyKey === "file" ? "Captioning…" : "Caption image"}
        </button>
      </div>
      <div>
        <div className="flex gap-2">
          <input {...FIELDS.fetchImageUrl.url} type="url" inputMode="url"
            aria-label={tool.refs.media ? "Image or video URL" : "Image URL"}
            placeholder={tool.refs.media
              ? "…or paste an image / video URL (Civitai links work too)"
              : "…or paste an image URL (Civitai links work too)"}
            className="min-w-0 flex-1"
            value={refUrl} disabled={refUrlBusy || refs.length >= tool.refs.max}
            onChange={(e) => { setRefUrl(e.target.value); setRefUrlError(""); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addRefFromUrl(); } }} />
          <button type="button" disabled={refUrlBusy || refs.length >= tool.refs.max}
            className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-[10px] border border-[var(--border)] px-3 text-sm font-medium disabled:opacity-50"
            onClick={() => void addRefFromUrl()}>
            {refUrlBusy ? <TaSpinner size={15} className="animate-spin" /> : <TaPlus size={15} />}
            {refUrlBusy ? "Fetching…" : "Add from URL"}
          </button>
        </div>
        {refUrlStatus && (
          <p role="status" className="mt-1 text-xs text-sky-300">{refUrlStatus}</p>
        )}
        {refUrlError && (
          <p role="alert" className="mt-1 text-xs text-red-300">{refUrlError}</p>
        )}
      </div>
      <input ref={fileInput} type="file" className="hidden" multiple accept={tool.refs.accept}
        aria-label="Upload reference files"
        onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ""; }} />
{/* caption file picker lives in the prompt card (always mounted) */}
    </Section>
  );

  // Seed option: empty = random (the default). A number = fixed seed,
  // shown in the option itself as "Use fixed seed '<number>'" — this is
  // what Remix sets from the previous generation's seed.
  const fixedSeed = form.seed.trim() !== "";
  const seedOptionClass = (active: boolean) =>
    `rounded-xl px-3 py-2 text-left text-sm ${active
      ? "bg-[#22d3ee] font-medium text-black"
      : "bg-[var(--surface3)] text-[var(--text)]"}`;
  const seedRow = (
    <div>
      <Label hint="Same seed + same settings = same image. Empty = random. Remix sets the previous generation's seed here as a fixed seed.">Seed</Label>
      <div className="mt-1 grid grid-cols-1 gap-2 min-[420px]:grid-cols-2" role="group" aria-label="Seed option">
        <button type="button" aria-pressed={!fixedSeed} className={seedOptionClass(!fixedSeed)}
          onClick={() => patch({ seed: "" })}>
          <span className="flex items-center gap-1.5"><TaShuffle size={16} className="shrink-0" />Random seed</span>
          <span className="block text-xs opacity-80">Empty for random</span>
        </button>
        <button type="button" aria-pressed={fixedSeed} className={seedOptionClass(fixedSeed)}
          onClick={() => {
            if (!fixedSeed) patch({ seed: String(Math.floor(Math.random() * 2 ** 31)) });
          }}>
          {fixedSeed
            ? <>Use fixed seed <span className="break-all">'{form.seed}'</span></>
            : "Use fixed seed"}
          <span className="block text-xs opacity-80">
            {fixedSeed
              ? "Same seed + same settings = same image"
              : "Tap to roll one, or type it below"}
          </span>
        </button>
      </div>
      <div className="mt-2 flex gap-2">
        <input aria-label="Seed" type="text" inputMode="numeric" placeholder="Empty for random"
          className="!w-auto min-w-0 flex-1"
          value={form.seed} onChange={(e) => patch({ seed: e.target.value.replace(/[^\d]/g, "") })} />
        <button type="button" aria-label="Roll a new fixed seed" title="Roll a new fixed seed"
          className="shrink-0 rounded-[10px] border border-[var(--border)] px-3"
          onClick={() => patch({ seed: String(Math.floor(Math.random() * 2 ** 31)) })}>
          <TaShuffle size={16} /></button>
      </div>
      <p className="mt-1 text-xs text-[var(--dim)]" role="status">
        {fixedSeed
          ? `Use fixed seed '${form.seed}' — clear the field or tap Random seed for a random seed.`
          : "Seed is empty, so each generation uses a random seed."}
      </p>
    </div>
  );

  const samplerRows = (samplers: string[], schedulers: string[]) => (
    <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
      <SelectRow label="Sampler" hint="Sampling algorithm. er_sde / euler suit Krea 2 and Qwen; dpmpp_sde_gpu is the Qwen Turbo default; dpmpp_2m suits SDXL."
        value={form.sampler} values={samplers.includes(form.sampler) ? samplers : [form.sampler, ...samplers]}
        onChange={(v) => patch({ sampler: v })} />
      <SelectRow label="Scheduler" hint="Noise schedule. simple for Qwen, linear_quadratic for Qwen Turbo, sgm_uniform for Z-Image."
        value={form.scheduler} values={schedulers.includes(form.scheduler) ? schedulers : [form.scheduler, ...schedulers]}
        onChange={(v) => patch({ scheduler: v })} />
    </div>
  );

  // Custom restores the last custom size (persisted in the configuration);
  // with none remembered yet it loads 768×1344, ready to edit below.
  const customSelected = !isAspectPreset(form.width, form.height);
  const rememberedCustom = rememberedCustomSize(form.customWidth, form.customHeight);
  const customSize = customSelected
    ? { width: form.width, height: form.height }
    : rememberedCustom ?? FALLBACK_CUSTOM_SIZE;
  const sizeRows = (
    <div>
      <Label hint="Output size in pixels. Custom restores your last custom size — edit Width and Height below to change it.">Aspect Ratio</Label>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {ASPECT_PRESETS.map((p) => {
          const AspectIcon = p.icon;
          return (
            <button key={p.label} type="button" aria-pressed={form.width === p.w && form.height === p.h}
              className={`flex flex-col items-center gap-0.5 rounded-xl px-2 py-2.5 text-sm ${form.width === p.w && form.height === p.h ? "bg-[#22d3ee] font-medium text-black" : "bg-[var(--surface3)]"}`}
              onClick={() => patch({ width: p.w, height: p.h })}>
              <AspectIcon size={20} className="shrink-0" />
              <span>{p.label}</span>
              <span className="block text-xs opacity-80">{p.w}×{p.h}</span>
            </button>
          );
        })}
        <button type="button" aria-pressed={customSelected}
          aria-label={`Custom aspect ratio ${customSize.width} by ${customSize.height}`}
          title={customSelected
            ? "Custom size selected — edit Width and Height below"
            : rememberedCustom
              ? `Load your last custom size, ${customSize.width}×${customSize.height}`
              : `Load a custom size, ${customSize.width}×${customSize.height}`}
          className={`flex flex-col items-center gap-0.5 rounded-xl px-2 py-2.5 text-sm ${customSelected ? "bg-[#22d3ee] font-medium text-black" : "bg-[var(--surface3)]"}`}
          onClick={() => patch({
            width: customSize.width, height: customSize.height,
            customWidth: customSize.width, customHeight: customSize.height,
          })}>
          <TaAspectCustom size={20} className="shrink-0" />
          <span>custom</span>
          <span className="block text-xs opacity-80">{customSize.width}×{customSize.height}</span>
        </button>
      </div>
      <p className="mt-1 text-xs text-[var(--dim)]" role="status">
        {customSelected
          ? `Custom ${form.width}×${form.height} selected — adjust Width and Height below; this size is remembered for next time.`
          : rememberedCustom
            ? `Custom loads ${customSize.width}×${customSize.height} (your last custom size) — tap it, then adjust Width and Height below.`
            : `Custom loads ${customSize.width}×${customSize.height} — tap it, then adjust Width and Height below.`}
      </p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <SliderRow label="Width" value={form.width} min={64} max={2048} step={32}
          onChange={(v) => patch({ width: v })} />
        <SliderRow label="Height" value={form.height} min={64} max={2048} step={32}
          onChange={(v) => patch({ height: v })} />
      </div>
    </div>
  );

  // One Generate button + count select, rendered in the prompt card on
  // desktop and in the fixed bottom bar on mobile (one is always hidden).
  const countSelect = (
    <select aria-label={tool.kind === "video" ? "Number of videos" : "Number of images"}
      className="min-h-12 !w-auto shrink-0" value={form.count}
      onChange={(e) => patch({ count: Number(e.target.value) })}>
      {[1, 2, 3, 4].map((n) => (
        <option key={n} value={n}>{n} {tool.kind === "video" ? "video" : "image"}{n > 1 ? "s" : ""}</option>
      ))}
    </select>
  );
  const generateBtn = (
    <button type="button" disabled={!!busy || quoting}
      className="generate-btn flex min-h-12 min-w-0 flex-1 items-center justify-center gap-2 rounded-full px-3 py-3 text-base"
      onClick={() => void generate()}>
      {(busy || quoting) ? <TaSpinner size={18} className="shrink-0 animate-spin" /> : <TaBolt size={18} className="shrink-0" />}
      <span className="truncate">
        {busy || (quoting
          ? "Getting quote…"
          : tool.quote
            ? `Get quote · est. ${fmtCredits(estCost)}`
            : `Generate · ${fmtCredits(estCost)} credits`)}
      </span>
    </button>
  );

  const enhanceBtn = (
    <div className="flex shrink-0 flex-col gap-2">
      <button type="button" aria-label="Enhance prompt" title={`Enhance prompt for ${tool.label}`}
        className={iconTileClass} disabled={enhanceBusy}
        onClick={() => void enhancePrompt()}>
        {enhanceBusy ? <TaSpinner size={20} className="animate-spin text-sky-400" /> : <WandIcon />}
      </button>
      <button type="button" aria-label="Caption an image into a prompt"
        title={`Caption an image as a prompt for ${tool.label}`}
        className={iconTileClass} disabled={!!captionBusyKey}
        onClick={() => { setCaptionSheet(true); setCaptionUrlError(""); }}>
        {captionBusyKey === "file"
          ? <TaSpinner size={20} className="animate-spin text-sky-400" />
          : <CaptionIcon />}
      </button>
    </div>
  );

  const promptBar = (
      <section className="rounded-2xl bg-[var(--surface)] p-4">
        {tool.variant === "smart" ? (
          <div className="space-y-3">
            <div className="flex items-start gap-2">
              <textarea {...FIELDS.createJobs.prompt} aria-label="Prompt" rows={3} placeholder="Describe the image…"
                className="min-w-0 flex-1"
                value={form.prompt} onChange={(e) => patch({ prompt: e.target.value })} />
              {enhanceBtn}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-[var(--surface3)] px-3 py-1.5 text-sm">{tool.label}</span>
              {tool.selects?.map((s) => (
                <select key={s.key} aria-label={s.label} className="!w-auto rounded-full"
                  value={String(form[s.key])}
                  onChange={(e) => patch({ [s.key]: e.target.value } as Partial<FormState>)}>
                  {s.values.map((v) => <option key={v} value={v}>{s.key === "size" ? `${v} · ${form.aspect}` : v}</option>)}
                </select>
              ))}
              <span className="ml-auto flex items-center gap-1 text-sm text-[var(--dim)]">
                <TaBolt size={14} /> {fmtCredits(estCost)}
              </span>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {!["refOnly", "wallpaper"].includes(tool.variant) && (
              <div className="flex items-start gap-2">
                <textarea {...FIELDS.createJobs.prompt} aria-label="Prompt" rows={4}
                  className="min-w-0 flex-1"
                  placeholder={tool.kind === "video"
                    ? "Describe the scene and motion…"
                    : "Describe the image… (subject, outfit, pose, framing, style, background)"}
                  value={form.prompt} onChange={(e) => patch({ prompt: e.target.value })} />
                {enhanceBtn}
              </div>
            )}
            {negativeNote && <p className="text-xs text-[var(--dim)]">{negativeNote}</p>}
            {showNegativeField && (
              <div>
                <button type="button" aria-pressed={showNegative}
                  className={`text-sm font-medium ${showNegative ? "text-sky-400" : "text-[var(--dim)]"}`}
                  onClick={() => setShowNegative(!showNegative)}>
                  Negative {showNegative ? "on" : "off"}
                </button>
                {showNegative && (
                  <textarea aria-label="Negative prompt" rows={2} className="mt-1"
                    placeholder="What to avoid…"
                    value={form.negative} onChange={(e) => patch({ negative: e.target.value })} />
                )}
              </div>
            )}
          </div>
        )}
        {/* Desktop: Generate lives in the prompt card. Mobile: fixed bottom bar. */}
        <div className="mt-3 hidden flex-wrap items-center gap-2 lg:flex">
          {countSelect}
          {generateBtn}
        </div>
        <p className="mt-2 text-xs text-[var(--dim)]">
          {tool.quote
            ? "Quote first — exact credits are confirmed by you before any spend. Changing anything after quoting needs a new quote."
            : "Tapping Generate confirms the estimated cost above."}
        </p>
        {notice && <p role="status" className="mt-2 rounded-xl bg-[var(--surface2)] p-3 text-sm">{notice}</p>}
        <input ref={captionFileInput} type="file" className="hidden" accept="image/png,image/jpeg,image/webp"
          aria-label="Choose an image to caption"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) { setCaptionSheet(false); void captionImage(URL.createObjectURL(f), f.name, "file"); }
          }} />
      </section>
  );

  const headerBlock = (
      <header className="order-1 flex min-w-0 flex-wrap items-center gap-2 px-3 pt-3">
        <button type="button" aria-label="Change header logo" title="Change header logo"
          className="relative shrink-0 rounded-xl" onClick={openLogoModal}>
          <img src={headerLogoSrc} alt="TensorArt logo"
            className="h-10 w-10 rounded-xl bg-black object-cover"
            onError={() => setLogoBroken(true)} />
          {logoLoading && (
            <span className="absolute inset-0 flex items-center justify-center rounded-xl bg-black/60">
              <TaSpinner size={16} className="animate-spin text-white" />
            </span>
          )}
        </button>
        <div className="min-w-[92px] flex-1">
          <p className="whitespace-nowrap font-semibold leading-tight">TA Studio</p>
          <p className="hidden text-xs text-[var(--dim)] sm:block">Image & video generation · {TOOLS.length} API tools</p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 rounded-full bg-blue-600 text-white">
          <button type="button" title="Tap to change site — TensorArt, TensorHub or Tusi"
            aria-label={`Site: ${SITES[site].label}, ${balanceText}. Tap to change site.`}
            className="flex items-center gap-1 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold"
            onClick={() => setSiteModal(true)}>
            <TaBolt size={14} /> {SITES[site].label} <span className="text-xs font-normal opacity-80">· {balanceText}</span>
          </button>
          <button type="button" title="Re-check balance"
            aria-label={`Re-check ${SITES[site].label} balance`}
            disabled={balanceChecking}
            className="rounded-full p-1.5 hover:bg-white/20 disabled:opacity-50"
            onClick={(e) => { e.stopPropagation(); void requestBalance(site); }}>
            {balanceChecking ? <TaSpinner size={13} className="animate-spin" /> : <TaSync size={13} />}
          </button>
        </div>
      </header>
  );

  const panelBody = (
    <div className={`order-4 min-w-0 space-y-3 p-3 ${mobileTab === "gallery" || mobileTab === "models" ? "hidden lg:block" : ""}`}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); if (tool.refs) void addFiles(e.dataTransfer.files); }}>
      {/* Group tabs */}
      <nav aria-label="Generation type" className="grid grid-cols-3 gap-1 rounded-2xl bg-[var(--surface)] p-1.5 sm:flex sm:flex-wrap">
        {GROUPS.map((g) => (
          <button key={g} type="button" aria-pressed={group === g}
            className={`min-h-11 flex-1 whitespace-nowrap rounded-xl px-2 py-2.5 text-sm font-medium ${group === g ? "bg-[var(--surface3)] text-white underline decoration-sky-400 decoration-2 underline-offset-4" : "text-[var(--dim)]"}`}
            onClick={() => {
              setGroup(g);
              const first = TOOLS.find((t) => t.group === g);
              if (first && first.group !== tool.group) selectTool(first);
            }}>{g}</button>
        ))}
      </nav>

      {/* Tool picker — collapsible: collapsed shows only the selected
          model; expanding lists the group's models, and picking one
          collapses it back (selectTool closes the picker). */}
      <Section title="Model" right={groupTools.length > 1 ? (
        <button type="button" aria-expanded={modelPickerOpen} aria-controls="model-picker-list"
          className="flex items-center gap-1 text-sm font-medium text-[var(--accent2)]"
          onClick={() => setModelPickerOpen(!modelPickerOpen)}>
          {modelPickerOpen ? "Collapse" : "Change model"}
          {modelPickerOpen ? <TaChevronUp size={16} /> : <TaChevronDown size={16} />}
        </button>
      ) : undefined}>
        <div id="model-picker-list" className="flex flex-wrap items-center gap-2">
          {modelPickerOpen && groupTools.length > 1 ? (
            groupTools.map((t) => (
              <button key={t.name} type="button" aria-pressed={tool.name === t.name}
                aria-label={`Select model ${t.label}`}
                className={`min-h-11 rounded-full px-3 py-2 text-sm ${tool.name === t.name ? "bg-sky-500 text-white" : "bg-[var(--surface3)] text-[var(--dim)]"}`}
                onClick={() => selectTool(t)}>
                {t.label} · <TaBolt size={12} className="inline" />{fmtCredits(costs[t.name] ?? t.cost)}
              </button>
            ))
          ) : (
            <>
              <button type="button"
                aria-expanded={groupTools.length > 1 ? false : undefined}
                aria-controls={groupTools.length > 1 ? "model-picker-list" : undefined}
                aria-label={groupTools.length > 1
                  ? `Selected model: ${tool.label}. Tap to change model`
                  : `Selected model: ${tool.label}`}
                className="flex min-h-11 items-center gap-1.5 rounded-full bg-sky-500 px-3 py-2 text-sm text-white"
                onClick={() => { if (groupTools.length > 1) setModelPickerOpen(true); }}>
                {tool.label} · <TaBolt size={12} />{fmtCredits(costs[tool.name] ?? tool.cost)}
                {groupTools.length > 1 && <TaChevronDown size={16} />}
              </button>
              {groupTools.length > 1 && (
                <span className="text-xs text-[var(--dim)]">
                  {groupTools.length} models in {group} — tap to change
                </span>
              )}
            </>
          )}
        </div>
        <p className="text-sm text-[var(--dim)]">{tool.blurb}</p>
        <p className="text-xs text-[var(--dim)]">
          {tool.quote
            ? "Quote-first: you confirm the exact credits before anything is spent."
            : `Preset tool: Generate runs at the estimated cost shown (${fmtCredits(costs[tool.name] ?? tool.cost)} credits each).`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-sm" onClick={checkConnection}>
            Check connection
          </button>
          <button type="button" className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-sm" onClick={openLogoModal}>
            Logo settings
          </button>
          <button type="button" className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-sm" onClick={resetToDefaults}>
            Reset to defaults
          </button>
          {connMsg && <span className="text-xs text-[var(--dim)]" role="status">{connMsg}</span>}
          {data?.connection && (
            <span className="text-xs text-[var(--dim)]">
              Connected · {data.connection.toolCount} tools · checked {fmtDate(data.connection.checkedAt)}
            </span>
          )}
        </div>
        {(data?.recipes.length ?? 0) > 0 && (
          <div className="flex flex-wrap gap-2">
            {data!.recipes.map((r) => (
              <span key={r.id} className="flex items-center gap-1 rounded-full bg-[var(--surface3)] py-1 pl-3 pr-1 text-sm">
                <button type="button" onClick={() => applyRecipe(r.formJson, r.toolName)}>{r.name}</button>
                <button type="button" aria-label={`Delete recipe ${r.name}`} className="rounded-full p-1 text-[var(--dim)]"
                  onClick={() => delRecipeMut.mutate({ id: r.id })}><TaClose size={13} /></button>
              </span>
            ))}
          </div>
        )}
        <p className="text-xs text-[var(--dim)]">
          Your last configuration for each mode (model, LoRAs, size, sampler, steps, CFG, seed, prompt…) is saved automatically and restored on reload.
        </p>
        <button type="button" className="text-sm text-[var(--accent2)]" onClick={() => setRecipeModal(true)}>
          Save current setup as recipe
        </button>
      </Section>

      {tool.variant === "community" && (
        <Section title="Checkpoint">
          <div>
            <Label hint="64-bit model version ID from the checkpoint page on tensor.art. Must be a CHECKPOINT, not a LoRA.">
              Checkpoint model version ID
            </Label>
            <input aria-label="Checkpoint model version ID" type="text" inputMode="numeric" className="mt-1"
              value={form.checkpointId}
              onChange={(e) => patch({ checkpointId: e.target.value.replace(/[^\d]/g, "") })} />
            <input {...FIELDS.enhancePrompt.checkpointName} aria-label="Checkpoint name" type="text" className="mt-2" placeholder="Checkpoint name (your label)"
              value={form.checkpointName} onChange={(e) => patch({ checkpointName: e.target.value })} />
            <input aria-label="Checkpoint model file ID" type="text" inputMode="numeric" className="mt-2"
              placeholder="Model file ID (only for multi-file checkpoints)"
              value={form.checkpointModelFileId}
              onChange={(e) => patch({ checkpointModelFileId: e.target.value.replace(/[^\d]/g, "") })} />
            <p className="mt-1 text-xs text-[var(--dim)]">
              Paste a checkpoint's version ID to switch models — the quote confirms the resolved name before you spend.
              Or pick one in the Models tab — search, inspect trigger words and files, then "Use this checkpoint".
            </p>
            <button type="button" className="mt-2 rounded-xl border border-[var(--border)] px-3 py-1.5 text-sm"
              onClick={() => setMobileTab("models")}>
              Browse models
            </button>
          </div>
          <LoraEditor loras={form.loras} onChange={(loras) => patch({ loras })}
            family="checkpoint family" max={MAX_LORAS_IMAGE} />
        </Section>
      )}

      {refsEditor}

      {tool.variant === "community" && (
        <Section title="Settings">
          {tool.name === "community_img2img" && (
            <SliderRow label="Denoising Strength" hint="0.1 keeps the source almost unchanged, 1.0 redraws it fully. 0.65 is the reference default."
              value={form.denoise} min={0.1} max={1} step={0.01} onChange={(v) => patch({ denoise: v })} />
          )}
          {tool.name === "community_inpaint" && (
            <>
              <SliderRow label="Denoising Strength" hint="0.1 keeps the source almost unchanged, 1.0 redraws the masked area fully. Default 0.75."
                value={form.denoise} min={0.1} max={1} step={0.01} onChange={(v) => patch({ denoise: v })} />
              <SliderRow label="Mask Blur" hint="Feathering of the mask edge, 1–64 (default 4). 0 is only allowed on MOSS-Image; Qwen-Image-2.1 rejects maskBlur entirely."
                value={form.maskBlur} min={0} max={64} step={1} onChange={(v) => patch({ maskBlur: v })} />
              {maskError && <p role="alert" className="text-xs text-red-300">{maskError}</p>}
            </>
          )}
          {tool.name === "community_image_edit" && (
            <SelectRow label="Aspect ratio" hint="Explicit ratios are supported on FLUX.2 Klein only. Qwen-Image-2.1 and FLUX.3-Image-Klein keep Image 1's aspect ratio — leave this on auto and pick a size budget below."
              value={COMMUNITY_ASPECTS.includes(form.aspect) ? form.aspect : "auto"}
              values={COMMUNITY_ASPECTS}
              onChange={(v) => patch({ aspect: v })} />
          )}
          {tool.name === "community_image_edit" ? (
            <div>
              <Label hint="Pixel budget. Output keeps the first reference image's aspect ratio, snapped to a 32px grid.">
                Image size budget
              </Label>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {[{ v: "1MP", d: "~1024×1024" }, { v: "2MP", d: "~1448×1448" }, { v: "4MP", d: "~2048×2048" }].map((o) => (
                  <button key={o.v} type="button" aria-pressed={form.resolution === o.v}
                    className={`rounded-xl px-2 py-2 text-sm ${form.resolution === o.v ? "bg-sky-500 text-white" : "bg-[var(--surface3)]"}`}
                    onClick={() => patch({ resolution: o.v })}>
                    {o.v}<span className="block text-xs opacity-80">{o.d}</span>
                  </button>
                ))}
              </div>
              <p className="mt-1 text-xs text-[var(--dim)]">FLUX.3-Image-Klein checkpoints lock sampler euler / scheduler simple — the quote rejects other values. FLUX.2 Klein takes 1–3 unique images with fixed denoise 1 (Distilled: 4 steps / CFG 1 / no negative; Base: 20 steps / CFG 3.5).</p>
            </div>
          ) : (
            <>
              {(tool.name === "community_text2image" || tool.name === "community_img2img" || tool.name === "community_inpaint") && (
                <SelectRow label="Aspect ratio" hint="A set ratio replaces Width/Height (they are ignored). 'auto' keeps the Width/Height below — on img2img/inpaint, auto follows the source image."
                  value={COMMUNITY_ASPECTS.includes(form.aspect) ? form.aspect : "auto"}
                  values={COMMUNITY_ASPECTS}
                  onChange={(v) => patch({ aspect: v })} />
              )}
              {sizeRows}
              {form.aspect && form.aspect !== "auto" && (
                <p className="text-xs text-[var(--dim)]">Aspect ratio {form.aspect} is set, so Width/Height are ignored — the quote confirms the exact canvas size.</p>
              )}
            </>
          )}
          {tool.name === "community_image_edit"
            ? samplerRows(QWEN_SAMPLERS, COMMUNITY_SCHEDULERS)
            : samplerRows(COMMUNITY_SAMPLERS, COMMUNITY_SCHEDULERS)}
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            <SliderRow label="Sampling Steps" hint="More steps = more detail, slower, pricier. 8–10 for Krea 2 turbo-style checkpoints."
              value={form.steps} min={1} max={60} step={1} onChange={(v) => patch({ steps: v })} />
            <SliderRow label="CFG Scale" hint="How strictly to follow the prompt. 1 for distilled models (Krea 2, Qwen), 5–8 for SDXL."
              value={form.cfg} min={1} max={30} step={0.5} onChange={(v) => patch({ cfg: v })} />
          </div>
          {seedRow}
          <p className="text-xs text-[var(--dim)]">
            Count is set in the prompt bar (1–4 images per generation). Non-VIP entitlement is 2, and Qwen-Image-2.1 / FLUX.3-Image-Klein / USO / HunyuanImage2_1 cap at 1 — the quote rejects more, nothing is spent.
          </p>
          {(tool.name === "community_text2image" || tool.name === "community_img2img") && (
            <>
              <button type="button" className="text-sm font-medium" aria-expanded={showAdvanced}
                onClick={() => setShowAdvanced(!showAdvanced)}>
                Advanced Settings {showAdvanced ? "▾" : "▸"}
              </button>
              {showAdvanced && (
                <div className="space-y-3">
                  <SliderRow label="Sampling shift" hint="Model sampling shift for KREA_2 (0–3, default 1.15) / Anima (1–10)."
                    value={form.shift} min={0} max={3} step={0.05} onChange={(v) => patch({ shift: v })} />
                  <SliderRow label="Clip Skip" hint="1–12. UNet families only — DiT families reject anything above 1 at quote time."
                    value={form.clipSkip} min={1} max={12} step={1} onChange={(v) => patch({ clipSkip: v })} />
                  <div>
                    <Label hint="Explicit VAE, family-whitelisted (SD 1.5/2.x or SDXL/Illustrious/NoobAI/Pony/Playground/CosXL). An invalid VAE or a DiT/PonyV7 checkpoint is rejected at quote time.">
                      VAE (sdVae)
                    </Label>
                    <input aria-label="VAE" type="text" className="mt-1" placeholder="VAE name (leave empty for the checkpoint default)"
                      value={form.sdVae} onChange={(e) => patch({ sdVae: e.target.value })} />
                  </div>
                  <EmbeddingEditor embeddings={form.embeddings} onChange={(embeddings) => patch({ embeddings })} />
                  {tool.name === "community_text2image" && (
                    <HiresFixEditor value={form.hiresFix} onChange={(hiresFix) => patch({ hiresFix })} />
                  )}
                  <ADetailerEditor passes={form.adetailer} onChange={(adetailer) => patch({ adetailer })}
                    isT2I={tool.name === "community_text2image"} />
                  <ControlNetEditor entries={form.controlnets} onChange={(controlnets) => patch({ controlnets })} refs={refs} />
                </div>
              )}
            </>
          )}
        </Section>
      )}

      {tool.variant === "presetWH" && (
        <Section title="Settings">
          {sizeRows}
          {tool.options?.sampler && samplerRows(tool.options.sampler, tool.options.scheduler ?? [])}
          {tool.options?.shift && (
            <SliderRow label={tool.options.shift === "moss" ? "MOSS sampling shift" : "Sampling shift"}
              hint={tool.options.shift === "moss" ? "1–10, default 5." : "0–3. Krea 2 default recipe uses 1.15."}
              value={form.shift} min={tool.options.shift === "moss" ? 1 : 0}
              max={tool.options.shift === "moss" ? 10 : 3} step={0.05}
              onChange={(v) => patch({ shift: v })} />
          )}
          {tool.options?.seed && seedRow}
          {!tool.options && <p className="text-xs text-[var(--dim)]">Sampling is locked for this model (euler / simple).</p>}
        </Section>
      )}

      {tool.variant === "qwenEdit" && (
        <Section title="Settings">
          <div>
            <Label hint="Pixel budget. Output keeps the first reference image's aspect ratio, snapped to a 32px grid.">
              Image size budget
            </Label>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {[{ v: "1MP", d: "~1024×1024" }, { v: "2MP", d: "~1448×1448" }, { v: "4MP", d: "~2048×2048" }].map((o) => (
                <button key={o.v} type="button" aria-pressed={form.resolution === o.v}
                  className={`rounded-xl px-2 py-2 text-sm ${form.resolution === o.v ? "bg-sky-500 text-white" : "bg-[var(--surface3)]"}`}
                  onClick={() => patch({ resolution: o.v })}>
                  {o.v}<span className="block text-xs opacity-80">{o.d}</span>
                </button>
              ))}
            </div>
            <p className="mt-1 text-xs text-[var(--dim)]">{tool.label} · steps 1–60 · CFG 1–4 · 1 PNG. Higher budget and steps cost more — the quote shows the exact price and canvas size before anything is spent.</p>
          </div>
          {samplerRows(QWEN_SAMPLERS, QWEN_SCHEDULERS)}
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            <SliderRow label="Sampling Steps" hint={tool.name.endsWith("_turbo") ? "Turbo default 8 steps (1–60)." : "API default 25. With a turbo LoRA, 5–6 steps is enough."}
              value={form.steps} min={1} max={60} step={1} onChange={(v) => patch({ steps: v })} />
            <SliderRow label="CFG Scale" hint="1–4. Negative prompts do not affect sampling at CFG 1."
              value={form.cfg} min={1} max={4} step={0.25} onChange={(v) => patch({ cfg: v })} />
          </div>
          {seedRow}
          <LoraEditor loras={form.loras} onChange={(loras) => patch({ loras })}
            family="Qwen-Image-2.1" max={MAX_LORAS_IMAGE} />
        </Section>
      )}

      {tool.variant === "h3" && (
        <Section title="Video settings">
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            <SelectRow label="Mode" hint="NORMAL: steps adjustable (default 15). FAST: fixed low steps, cheaper. PIKA_FLEX: fixed 6 steps, 5–15s."
              value={form.mode} values={["NORMAL", "FAST", "PIKA_FLEX"]}
              onChange={(v) => {
                if (v !== "NORMAL" && form.resolution === "1080p") {
                  patch({ mode: v, resolution: "768p",
                    duration: v === "PIKA_FLEX" && Number(form.duration) < 5 ? "5" : form.duration });
                  setNotice("1080p cannot combine with FAST or PIKA_FLEX, so resolution dropped to 768p.");
                } else if (v === "PIKA_FLEX" && Number(form.duration) < 5) {
                  patch({ mode: v, duration: "5" });
                  setNotice("PIKA_FLEX needs 5–15s, so duration was set to 5s.");
                } else patch({ mode: v });
              }} />
            <SelectRow label="Resolution" hint="1080p uses a fixed 10-step recipe and cannot combine with FAST or PIKA_FLEX."
              value={form.resolution} values={["480p", "768p", "1080p"]}
              onChange={(v) => {
                if (v === "1080p" && form.mode !== "NORMAL") {
                  patch({ resolution: v, mode: "NORMAL" });
                  setNotice("1080p cannot combine with FAST or PIKA_FLEX, so mode switched to NORMAL (fixed 10 steps).");
                } else patch({ resolution: v });
              }} />
            <SelectRow label="Aspect ratio" value={form.aspect}
              values={["16:9", "9:16", "2:3", "3:4", "1:1", "4:3", "3:2", "21:9"]}
              onChange={(v) => patch({ aspect: v })} />
            <SelectRow label="Duration" hint="Whole seconds. PIKA_FLEX needs 5–15s; other modes 4–15s."
              value={form.duration} values={["4", "5", "6", "7", "8", "9", "10", "12", "15"]}
              onChange={(v) => patch({ duration: v })} />
          </div>
          {h3StepsAdjustable(form) ? (
            <SliderRow label="Steps"
              hint={`Sampling steps in NORMAL ${form.resolution}: ${H3_STEPS_MIN}–${H3_STEPS_MAX}, default ${H3_STEPS_DEFAULT}. More steps = slower, pricier — the quote shows the exact cost.`}
              value={h3EffectiveSteps(tool.name, form)} min={H3_STEPS_MIN} max={H3_STEPS_MAX} step={1}
              onChange={(v) => patch({ steps: v })} />
          ) : (
            <div>
              <div className="flex items-center justify-between gap-2">
                <Label hint="This mode runs a fixed step count on the API, so there is nothing to adjust. Switch to NORMAL 480p/768p for adjustable steps (1–25, default 15).">Steps</Label>
                <span className="text-sm font-semibold">{h3EffectiveSteps(tool.name, form)}</span>
              </div>
              <p className="mt-1 text-xs text-[var(--dim)]">
                Steps {h3EffectiveSteps(tool.name, form)} — {h3FixedStepsNote(tool.name, form)}.
                24 FPS · CFG 1 · no seed input on the API.
              </p>
            </div>
          )}
          {h3StepsAdjustable(form) ? (
            <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
              <SelectRow label="Sampler" hint="Standard NORMAL 480p/768p only. res_multistep is the default."
                value={H3_SAMPLERS.includes(form.sampler) ? form.sampler : "res_multistep"}
                values={H3_SAMPLERS} onChange={(v) => patch({ sampler: v })} />
              <SelectRow label="Scheduler" hint="Standard NORMAL 480p/768p only. simple is the default."
                value={H3_SCHEDULERS.includes(form.scheduler) ? form.scheduler : "simple"}
                values={H3_SCHEDULERS} onChange={(v) => patch({ scheduler: v })} />
            </div>
          ) : (
            <p className="text-xs text-[var(--dim)]">
              Sampler and scheduler are locked by this fixed recipe — switch to NORMAL 480p/768p to choose (sampler res_multistep / euler / dpmpp_2m / deis / euler_ancestral, scheduler simple / sgm_uniform / beta / normal).
            </p>
          )}
          <div>
            <Label hint="Optional: switch from the official H3 model to any published self-hosted MiniMax-H3 community / Hybrid checkpoint (64-bit version ID). Standard NORMAL 480p/768p only — fixed recipes reject custom checkpoints. Changing it requires a fresh quote.">
              Custom checkpoint (optional)
            </Label>
            <input aria-label="H3 custom checkpoint model version ID" type="text" inputMode="numeric" className="mt-1"
              placeholder="Checkpoint version ID (64-bit, digits) — empty = official H3 model"
              value={form.checkpointId} disabled={!h3StepsAdjustable(form)}
              onChange={(e) => patch({ checkpointId: e.target.value.replace(/[^\d]/g, "") })} />
            <input aria-label="H3 custom checkpoint model file ID" type="text" inputMode="numeric" className="mt-2"
              placeholder="Model file ID (only for multi-file checkpoints)"
              value={form.checkpointModelFileId} disabled={!h3StepsAdjustable(form)}
              onChange={(e) => patch({ checkpointModelFileId: e.target.value.replace(/[^\d]/g, "") })} />
            {form.checkpointId && !h3StepsAdjustable(form) && (
              <p role="alert" className="mt-1 text-xs text-amber-300">
                Checkpoint {form.checkpointId} is saved for this mode but not compatible with {form.mode}{form.resolution === "1080p" ? " 1080p" : ""} — fixed recipes reject custom checkpoints. It stays saved (nothing is cleared); switch to NORMAL 480p/768p to use it.
              </p>
            )}
            {h3StepsAdjustable(form) && (
              <p className="mt-1 text-xs text-[var(--dim)]">
                Leave empty for the official H3 model. Or pick a Hybrid checkpoint in the Models tab.
              </p>
            )}
          </div>
          <LoraEditor loras={form.loras} onChange={(loras) => patch({ loras })}
            family="MiniMax H3 style" max={MAX_LORAS_VIDEO} />
        </Section>
      )}

      {(tool.variant === "videoSimple" || tool.variant === "wallpaper") && tool.selects && (
        <Section title="Video settings">
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            {tool.selects.map((s) => (
              <SelectRow key={s.key} label={s.label}
                value={String(form[s.key])} values={s.values}
                onChange={(v) => patch({ [s.key]: v } as Partial<FormState>)} />
            ))}
          </div>
          <div>
            <div className="flex items-center justify-between gap-2">
              <Label hint="Checked against the live TensorArt tool list: this tool has no steps input, so sampling steps cannot be set here. MiniMax-H3 video tools are the ones with adjustable/fixed steps.">Steps</Label>
              <span className="text-sm font-semibold">Fixed by model</span>
            </div>
            <p className="mt-1 text-xs text-[var(--dim)]">
              No steps parameter on this API tool — sampling is fixed by the model.
            </p>
          </div>
          {tool.variant === "wallpaper" && (
            <p className="text-xs text-[var(--dim)]">Ratio codes: 1 = 9:16, 2 = 16:9, 3 = 1:1.</p>
          )}
        </Section>
      )}

      {tool.variant === "extend" && (
        <Section title="Extend amount (px)">
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            {([["extendLeft", "Left"], ["extendTop", "Top"], ["extendRight", "Right"], ["extendBottom", "Bottom"], ["feather", "Feathering"]] as const).map(([key, label]) => (
              <label key={key} className="block">
                <Label>{label}</Label>
                <input aria-label={`Extend ${label}`} type="number" className="mt-1" min={0}
                  value={form[key]} onChange={(e) => patch({ [key]: e.target.value } as Partial<FormState>)} />
              </label>
            ))}
          </div>
        </Section>
      )}

      {tool.variant === "garment" && (
        <Section title="Garment settings">
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            <label className="block"><Label>Image size</Label>
              <input aria-label="Garment image size" type="text" className="mt-1" value={form.garmentSize}
                onChange={(e) => patch({ garmentSize: e.target.value })} /></label>
            <label className="block"><Label>Quality</Label>
              <input aria-label="Garment quality" type="text" className="mt-1" value={form.garmentQuality}
                onChange={(e) => patch({ garmentQuality: e.target.value })} /></label>
          </div>
          <p className="text-xs text-[var(--dim)]">This tool's size/quality values are not documented in the API list — if the task is rejected, the error will say why.</p>
        </Section>
      )}

      {/* Jobs */}
      {activeJobs.length > 0 && (
        <Section title="Jobs">
          {activeJobs.map((j) => (
            <div key={j.id} className="rounded-xl bg-[var(--surface2)] p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{j.toolLabel}</span>
                <span className={`rounded-full px-2 py-0.5 text-xs ${
                  j.status === "running" || j.status === "quoting" ? "bg-sky-500/20 text-sky-300"
                  : j.status === "quoted" ? "bg-amber-500/20 text-amber-300"
                  : j.status === "failed" ? "bg-red-500/20 text-red-300"
                  : "bg-[var(--surface3)] text-[var(--dim)]"}`}>
                  {j.status}{j.taskStatus ? ` · ${j.taskStatus}` : ""}
                </span>
                {j.quoteCredits != null && <span className="text-xs text-[var(--dim)]">{fmtCredits(j.quoteCredits)} credits</span>}
                <span className="text-xs text-[var(--dim)]">{fmtDate(j.createdAt)}</span>
              </div>
              {j.prompt && <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-[var(--dim)]">{originalPromptOf(j.prompt, j.formJson)}</p>}
              {j.error && <p className="mt-1 text-red-300">{j.error}</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                {j.status === "quoted" && (
                  <button type="button" className="generate-btn rounded-lg px-3 py-1.5 text-sm"
                    onClick={() => setQuoteJobs([j])}>
                    Confirm {j.quoteCredits != null ? fmtCredits(j.quoteCredits) : ""} credits & generate
                  </button>
                )}
                {j.status === "draft" && (
                  <button type="button" className="rounded-lg bg-[var(--surface3)] px-3 py-1.5"
                    onClick={() => {
                      const needsQuote = TOOLS.find((t) => t.name === j.toolName)?.quote;
                      if (needsQuote) {
                        setPendingQuotes([j.id]);
                        setNotice("Getting your quote from TensorArt — the confirm sheet opens here when it lands. Nothing is spent yet.");
                      }
                      jobMut.mutate({ kind: needsQuote ? "quote" : "run", id: j.id });
                    }}>
                    {TOOLS.find((t) => t.name === j.toolName)?.quote ? "Get quote" : "Run"}
                  </button>
                )}
                {(j.status === "failed" || j.status === "canceled") && (
                  <button type="button" className="rounded-lg bg-[var(--surface3)] px-3 py-1.5"
                    onClick={() => jobMut.mutate({ kind: "retry", id: j.id })}>Retry</button>
                )}
                {j.status !== "running" && j.status !== "canceled" && (
                  <button type="button" className="rounded-lg bg-[var(--surface3)] px-3 py-1.5"
                    onClick={() => jobMut.mutate({ kind: "cancel", id: j.id })}>Cancel</button>
                )}
                {j.status === "running" && j.taskId && (
                  <button type="button" className="rounded-lg bg-[var(--surface3)] px-3 py-1.5"
                    title="Cancel the TensorArt task itself — refunds pre-charged credits if it was still queued. Idempotent: safe to tap again."
                    onClick={() => void (async () => {
                      try {
                        await api.cancelJobTask({ taskId: j.taskId! });
                        setNotice(`Cancel requested for task ${j.taskId} — credits refund if it was still queued. The result appears under Recent tasks.`);
                        invalidate();
                      } catch (e) { fail(e); }
                    })()}>
                    Cancel task (refund)
                  </button>
                )}
                <button type="button" aria-label={`Delete job ${j.id}`} className="rounded-lg bg-[var(--surface3)] px-3 py-1.5 text-[var(--dim)]"
                  onClick={() => jobMut.mutate({ kind: "delete", id: j.id })}><Trash2 size={14} /></button>
              </div>
            </div>
          ))}
        </Section>
      )}
      <Section title="Recent tasks" right={(
        <button type="button" className="text-sm font-medium text-[var(--accent2)]"
          onClick={() => void (async () => {
            try { await api.listTasks({ site, limit: 20 }); invalidate(); }
            catch (e) { fail(e); }
          })}>
          Refresh
        </button>
      )}>
        {data?.cancelTaskResult && (
          <p role="status" className="text-sm">
            Last cancel: task {data.cancelTaskResult.taskId} — {data.cancelTaskResult.status}
            {data.cancelTaskResult.alreadyCanceled ? " (already canceled)" : ""}
            {data.cancelTaskResult.creditsRefunded ? " · credits refunded" : ""}
            {" · "}{fmtDate(data.cancelTaskResult.updatedAt)}
          </p>
        )}
        {data?.cancelTaskResult?.error && (
          <p role="status" className="text-sm text-red-300">Last cancel failed: {data.cancelTaskResult.error}</p>
        )}
        {data?.listTasksResult?.error && (
          <p className="text-sm text-red-300">{data.listTasksResult.error}</p>
        )}
        {data?.listTasksResult ? (
          data.listTasksResult.tasks.length === 0 ? (
            <p className="text-sm text-[var(--dim)]">No recent OpenAPI tasks found. Tap Refresh to load them (read-only, 0 credits).</p>
          ) : (
            <div className="space-y-2">
              {(data.listTasksResult.tasks as RecentTask[]).map((t, i) => (
                <div key={t.taskId ?? i} className="rounded-xl bg-[var(--surface2)] p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{t.toolName ?? t.tool ?? "Task"}</span>
                    <span className="rounded-full bg-[var(--surface3)] px-2 py-0.5 text-xs">{t.status ?? "—"}</span>
                    {t.credits != null && <span className="text-xs text-[var(--dim)]">{fmtCredits(Number(t.credits))} credits charged</span>}
                    {t.createdAtMs != null && <span className="text-xs text-[var(--dim)]">{fmtDate(new Date(Number(t.createdAtMs)).toISOString())}</span>}
                  </div>
                  <p className="mt-1 break-all font-mono text-xs text-[var(--dim)]">{t.taskId}</p>
                  {t.failMessage && <p className="mt-1 text-red-300">{t.failCode ? `${t.failCode}: ` : ""}{t.failMessage}</p>}
                  {t.moderationStatus && t.moderationStatus !== "PASSED" && (
                    <p className="mt-1 text-amber-300">Moderation: {t.moderationStatus} — outputs are withheld until review passes.</p>
                  )}
                </div>
              ))}
              {data.listTasksResult.hasMore && (
                <p className="text-xs text-[var(--dim)]">More tasks exist — filter by tool or status in a future refresh.</p>
              )}
            </div>
          )
        ) : (
          <p className="text-sm text-[var(--dim)]">Tap Refresh to load recent OpenAPI tasks (read-only, 0 credits).</p>
        )}
      </Section>
      <p className="px-1 pb-2 text-center text-xs text-[var(--dim)]">Computing services provided by TensorArt API</p>
    </div>
  );

  const toggleSelect = (id: number) =>
    setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  // Tile-style details line + action row, shared by the tile card and the
  // expanded mobile list item so both show exactly the same thing. Remix is
  // icon-only here, matching the surrounding icons; the blue Remix button
  // lives in detail view.
  // View (eye) button: opens the full-screen viewer with the real
  // full-resolution original, not the WebP proxy preview. It lives in
  // an action row / toolbar beside the other icons; in desktop tile
  // mode that row is the translucent hover panel over the image
  // bottom, while on mobile it sits below the image.
  const viewButton = (o: Output, className: string, label?: string) => (
    <button type="button" aria-label={`View ${o.filename} full screen`}
      title="View full screen — original image, zoom / rotate"
      className={className}
      onClick={(e) => { e.stopPropagation(); setViewerId(o.id); }}>
      <Eye size={label ? 15 : 18} />{label}
    </button>
  );

  const outputDetails = (o: Output) => (
    <div className="hidden px-2.5 pt-2 lg:block">
      <span className="block text-xs leading-snug text-white/80">
        {o.toolLabel}{o.credits != null ? ` · ${fmtCredits(o.credits)} cr` : ""} · {fmtDate(o.createdAt)}{pngMetaOf(o)?.hasGenerationData ? " · PNG metadata" : ""}{importedMeta(o) ? <span className="hidden lg:inline"> · Imported history</span> : null}{o.moderationStatus && o.moderationStatus !== "PASSED" ? ` · ${o.moderationStatus === "BLOCKED" ? "Blocked" : "Under review"}` : ""}
      </span>
    </div>
  );

  const outputActions = (o: Output) => (
    <div className="flex items-center gap-0.5 px-1 pb-1">
      {moderationHeld(o) ? (
        <span className="flex h-10 min-w-0 flex-1 items-center justify-center rounded-lg text-xs text-amber-300">
          {o.moderationStatus === "BLOCKED" ? "Blocked" : "Under review"}
        </span>
      ) : (
        <button type="button" aria-label={`Download ${o.filename}`} className="flex h-10 min-w-0 flex-1 items-center justify-center rounded-lg hover:bg-white/15"
          onClick={() => void downloadOutput(o)}><TaDownload size={16} /></button>
      )}
      {o.kind === "image" && !manage && viewButton(o,
        "flex h-10 min-w-0 flex-1 items-center justify-center rounded-lg hover:bg-white/15")}
      <button type="button" aria-label={`${o.starred ? "Unstar" : "Star"} ${o.filename}`} className="flex h-10 min-w-0 flex-1 items-center justify-center rounded-lg hover:bg-white/15"
        onClick={() => starMut.mutate({ ids: [o.id], starred: !o.starred })}>
        <TaStar size={16} className={o.starred ? "text-amber-400" : ""} /></button>
      <button type="button" aria-label={`Remix ${o.filename}`} title="Remix" className="flex h-10 min-w-0 flex-1 items-center justify-center rounded-lg hover:bg-white/15"
        onClick={() => void remix(o)}><TaRemix size={16} /></button>
      <button type="button" aria-label={`Move ${o.filename} to folder`} className="flex h-10 min-w-0 flex-1 items-center justify-center rounded-lg hover:bg-white/15"
        onClick={() => setMoveIds([o.id])}><Folder size={16} /></button>
      <button type="button" aria-label={`Delete ${o.filename}`} className="flex h-10 min-w-0 flex-1 items-center justify-center rounded-lg hover:bg-white/15"
        onClick={() => setDeleteIds([o.id])}><Trash2 size={16} /></button>
    </div>
  );

  const outputCard = (o: Output) => (
    <article key={o.id} className="group relative overflow-hidden rounded-2xl bg-[var(--surface)]">
      <div className="relative">
      <button type="button" className="block w-full text-left [min-height:0]" aria-label={`Open ${o.filename}`}
        onClick={() => (manage ? toggleSelect(o.id) : setLightboxId(o.id))}>
        {o.kind === "video" ? (
          <span className="relative block">
            {o.previewUrl
              ? <img src={o.previewUrl} alt={o.prompt || o.filename} className="block h-auto w-full bg-[var(--surface2)] object-contain" style={{ aspectRatio: outputAspectRatio(o) }} decoding="async" />
              : <video src={o.url} className="block h-auto w-full bg-[var(--surface2)]" style={{ aspectRatio: outputAspectRatio(o) }} muted preload="metadata" />}
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="rounded-full bg-black/60 p-3"><TaPlay size={22} /></span>
            </span>
          </span>
        ) : (
          <img src={previewSrc(o)} alt={o.prompt || o.filename} className="block h-auto w-full bg-[var(--surface2)] object-contain" style={{ aspectRatio: outputAspectRatio(o) }} decoding="async" onError={previewFallback(o)} />
        )}
      </button>
      </div>
      {manage && (
        <span className={`absolute left-2 top-2 flex h-7 w-7 items-center justify-center rounded-full border-2 ${
          selected.has(o.id) ? "border-sky-400 bg-sky-500 text-white" : "border-white/60 bg-black/40"}`}>
          {selected.has(o.id) && <TaCheck size={16} />}
        </span>
      )}
      {/* Mobile tile: star / imported badge on the preview. */}
      {o.starred && <TaStar size={18} className="absolute right-2 top-2 z-10 text-amber-400 lg:hidden" />}
      {!manage && importedMeta(o) && (
        <span className="absolute left-2 top-2 z-10 rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-amber-200 lg:hidden">
          Imported history
        </span>
      )}
      {/* Compact hover panel is desktop-only: details + download /
          view (eye) / star / remix / folder / delete on a translucent
          dark background over the image bottom, revealed on hover or
          keyboard focus, with no reserved row or gap below the tile.
          Mobile has no hover, so there the action row sits below the
          image in normal flow — nothing overlays or obscures it. */}
      <div className="relative z-10 border-t border-[var(--border)] bg-[var(--surface)] pt-1 text-white lg:absolute lg:inset-x-0 lg:bottom-0 lg:border-white/10 lg:bg-black/55 lg:pt-0 lg:backdrop-blur-md lg:pointer-events-none lg:opacity-0 lg:transition-opacity lg:duration-150 lg:group-hover:pointer-events-auto lg:group-hover:opacity-100 lg:group-focus-within:pointer-events-auto lg:group-focus-within:opacity-100">
        {outputDetails(o)}
        {outputActions(o)}
      </div>
    </article>
  );

  // Mobile: prompt sits right under the header (order-2), settings and
  // gallery stack below it. Desktop: sticky at the top of the gallery column.
  const promptWrap = (
    <div ref={promptRef}
      style={{ "--prompt-spacer": `${promptSpacer}px` } as CSSProperties}
      className={`order-3 min-w-0 scroll-mt-3 px-3 pt-2 lg:sticky lg:top-0 lg:z-30 lg:mb-[var(--prompt-spacer,0px)] lg:bg-[var(--bg)] lg:pb-3 lg:pt-3 ${mobileTab === "gallery" || mobileTab === "models" ? "hidden" : ""} ${workspaceHidden || promptHidden ? "lg:hidden" : "lg:block"}`}>
      {/* Auto-collapsed on scroll (desktop): single-line bar — truncated
          prompt, image count, Generate. Tap the prompt to expand again. */}
      {promptAutoCollapsed && (
        <div className="hidden items-center gap-2 rounded-2xl bg-[var(--surface)] p-2 lg:flex">
          <button type="button" aria-label="Expand prompt" aria-expanded={false}
            title="Expand the prompt area"
            className="flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-xl px-3 text-left text-sm hover:bg-[var(--surface2)]"
            onClick={() => expandPrompt(true)}>
            <TaChevronDown size={16} className="shrink-0 text-sky-400" />
            <span className="min-w-0 truncate">
              {form.prompt.trim() || "Describe the image…"}
            </span>
          </button>
          {countSelect}
          <div className="flex w-56 shrink-0">{generateBtn}</div>
        </div>
      )}
      <div className={promptAutoCollapsed ? "lg:hidden" : ""}>{promptBar}</div>
    </div>
  );

  const gallery = (
    <div ref={galleryRef} className={`order-5 min-w-0 scroll-mt-3 px-3 pb-24 pt-3 lg:pb-20 ${workspaceHidden ? "lg:pt-16" : ""} ${mobileTab === "workspace" || mobileTab === "models" ? "hidden lg:block" : ""}`}>
      {/* Tidy toolbar: main controls only in the row — kind tabs,
          starred, list/grid, search, Filter. Everything else is grouped
          into View (desktop collapse scopes) and More (manage, reload,
          assets, imported history, import / metadata tools). Date lives
          inside Filter. */}
      <div className="relative flex flex-wrap items-center gap-2">
        <div className="flex rounded-full bg-[var(--surface)] p-1" role="tablist" aria-label="Gallery filter">
          {([["all", "All"], ["video", "Video"], ["image", "Image"], ["audio", "Audio"]] as const).map(([v, label]) => (
            <button key={v} type="button" role="tab" aria-selected={filter === v}
              className={`min-h-10 rounded-full px-3 py-2 text-sm ${filter === v ? "bg-[var(--surface3)] font-medium text-white" : "text-[var(--dim)]"}`}
              onClick={() => setFilter(v)}>{label}</button>
          ))}
        </div>
        <button type="button" aria-pressed={starredOnly} title="Starred only" aria-label="Starred only"
          className={`rounded-full p-2 ${starredOnly ? "bg-amber-500/20 text-amber-300" : "bg-[var(--surface)] text-[var(--dim)]"}`}
          onClick={() => setStarredOnly(!starredOnly)}><TaStar size={17} /></button>
        <div className="flex rounded-full bg-[var(--surface)] p-1">
          <button type="button" aria-label="List view" aria-pressed={layout === "list"}
            className={`rounded-full p-1.5 ${layout === "list" ? "bg-[var(--surface3)]" : "text-[var(--dim)]"}`}
            onClick={() => setLayout("list")}><TaList size={17} /></button>
          <button type="button" aria-label="Grid view" aria-pressed={layout === "grid"}
            className={`rounded-full p-1.5 ${layout === "grid" ? "bg-[var(--surface3)]" : "text-[var(--dim)]"}`}
            onClick={() => setLayout("grid")}><TaGrid size={17} /></button>
        </div>
        <input aria-label="Search outputs" type="text" placeholder="Search prompt or model…"
          className="min-w-[140px] flex-1 basis-36" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="button" aria-expanded={showFilters}
          className={`flex min-h-10 items-center gap-1.5 rounded-full px-3 py-2 text-sm ${showFilters || activeFilterChips.length ? "bg-sky-500 font-medium text-white" : "bg-[var(--surface)]"}`}
          onClick={() => { setShowFilters(!showFilters); setToolbarMenu(null); }}>
          Filter{activeFilterChips.length > 0 && (
            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-white/25 px-1 text-xs font-semibold">
              {activeFilterChips.length}</span>)}
          <TaChevronDown size={14} className={showFilters ? "rotate-180" : ""} /></button>
        {manage && (
          <button type="button" aria-pressed={true}
            className="rounded-full bg-sky-500 px-3 py-2 text-sm font-medium text-white"
            onClick={() => { setManage(false); setSelected(new Set()); }}>Manage</button>
        )}
        {/* Desktop collapse scopes, grouped under View. */}
        {!workspaceHidden && (
          <div className="relative hidden lg:block">
            <button ref={viewMenuBtnRef} type="button" aria-label="Gallery view options" aria-haspopup="menu"
              aria-expanded={toolbarMenu === "view"}
              className="relative z-30 flex min-h-10 items-center gap-1 rounded-full bg-[var(--surface)] px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              onClick={(e) => toggleToolbarMenu("view", e.currentTarget)}>
              View <TaChevronDown size={14} className={`transition-transform duration-150 ease-out ${toolbarMenu === "view" ? "rotate-180" : ""}`} /></button>
            {toolbarMenu === "view" && createPortal(
              <div ref={toolbarMenuRef} role="menu" aria-label="Gallery view options" style={toolbarMenuStyle}
                className="toolbar-menu fixed z-[70] overflow-y-auto overscroll-contain rounded-2xl border border-[var(--border)] bg-[var(--surface2)] p-1.5 shadow-xl">
                {promptHidden ? (
                  <button type="button" role="menuitem" aria-label="Show prompt" aria-expanded={false}
                    title="Show the prompt window again"
                    className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface3)] disabled:opacity-50"
                    onClick={() => { setPromptHidden(false); setToolbarMenu(null); }}>
                    <TaChevronDown size={15} className="shrink-0 text-sky-400" /> Show prompt</button>
                ) : (
                  <button type="button" role="menuitem" aria-label="Collapse prompt only" aria-expanded={true}
                    title="Hide only the prompt window — workspace and gallery stay"
                    className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface3)] disabled:opacity-50"
                    onClick={() => { setPromptHidden(true); setToolbarMenu(null); }}>
                    <TaChevronUp size={15} className="shrink-0" /> Collapse prompt</button>
                )}
                {paramsHidden ? (
                  <button type="button" role="menuitem" aria-label="Show parameters and model" aria-expanded={false}
                    title="Show the parameters and model section again"
                    className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface3)] disabled:opacity-50"
                    onClick={() => { setParamsHidden(false); setToolbarMenu(null); }}>
                    <TaChevronRight size={15} className="shrink-0 text-sky-400" /> Show parameters</button>
                ) : (
                  <button type="button" role="menuitem" aria-label="Collapse parameters and model" aria-expanded={true}
                    title="Hide only the parameters and model section — prompt and gallery stay"
                    className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface3)] disabled:opacity-50"
                    onClick={() => { setParamsHidden(true); setToolbarMenu(null); }}>
                    <TaChevronLeft size={15} className="shrink-0" /> Collapse parameters</button>
                )}
                <button type="button" role="menuitem" aria-label="Collapse all" aria-expanded={true}
                  title="Hide prompt, parameters and model — gallery takes the full width"
                  className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface3)] disabled:opacity-50"
                  onClick={() => { setWorkspaceHidden(true); setToolbarMenu(null); }}>
                  <TaChevronRight size={15} className="shrink-0" /> Collapse all</button>
              </div>, document.body)}
          </div>
        )}
        {/* Secondary actions, grouped under More. */}
        <div className="relative">
          <button ref={moreMenuBtnRef} type="button" aria-label="More gallery actions" aria-haspopup="menu"
            aria-expanded={toolbarMenu === "more"}
            className="relative z-30 flex min-h-10 items-center gap-1 rounded-full bg-[var(--surface)] px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            onClick={(e) => toggleToolbarMenu("more", e.currentTarget)}>
            More <TaChevronDown size={14} className={`transition-transform duration-150 ease-out ${toolbarMenu === "more" ? "rotate-180" : ""}`} /></button>
          {toolbarMenu === "more" && createPortal(
            <div ref={toolbarMenuRef} role="menu" aria-label="More gallery actions" style={toolbarMenuStyle}
              className="toolbar-menu fixed z-[70] overflow-y-auto overscroll-contain rounded-2xl border border-[var(--border)] bg-[var(--surface2)] p-1.5 shadow-xl">
              <button type="button" role="menuitem" aria-pressed={manage}
                className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface3)] disabled:opacity-50"
                onClick={() => { setManage(!manage); setSelected(new Set()); setToolbarMenu(null); }}>
                <TaCheck size={15} className="shrink-0" /> Manage{manage ? " (on)" : ""}</button>
              <button type="button" role="menuitem"
                className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface3)] disabled:opacity-50"
                onClick={() => { void state.refetch(); setNotice("Gallery reloaded."); setToolbarMenu(null); }}>
                <TaSync size={15} className="shrink-0" /> Reload</button>
              <button type="button" role="menuitem" aria-expanded={showFolders}
                className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface3)] disabled:opacity-50"
                onClick={() => { setShowFolders(!showFolders); setToolbarMenu(null); }}>
                <Folder size={15} className="shrink-0" /> Assets{showFolders ? " (open)" : ""}</button>
              <button type="button" role="menuitem" aria-pressed={importedOnly}
                className={`flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface3)] ${importedOnly ? "font-medium text-amber-200" : ""}`}
                onClick={() => { setImportedOnly(!importedOnly); setToolbarMenu(null); }}>
                <TaImage size={15} className="shrink-0" /> Imported history{importedOnly ? " (on)" : ""}</button>
              <div aria-hidden="true" className="mx-2 my-1.5 h-px bg-[var(--border)]" />
              <button type="button" role="menuitem" disabled={importMut.isPending}
                className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface3)] disabled:opacity-50"
                onClick={() => { importMut.mutate(undefined as never); setToolbarMenu(null); }}>
                {importMut.isPending ? <TaSpinner size={15} className="shrink-0 animate-spin" /> : <TaDownload size={15} className="shrink-0" />}
                Import earlier generations</button>
              <button type="button" role="menuitem" disabled={!!metadataBusy}
                className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface3)] disabled:opacity-50"
                onClick={() => { metadataFileInput.current?.click(); setToolbarMenu(null); }}>
                <FileSearch size={15} className="shrink-0" /> Read PNG metadata / upload</button>
              <button type="button" role="menuitem"
                className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface3)] disabled:opacity-50"
                onClick={() => { setPasteText(""); setMetadataView({ title: "Paste generation data", meta: null, pasteMode: true }); setToolbarMenu(null); }}>
                <ClipboardPaste size={15} className="shrink-0" /> Paste generation data</button>
            </div>, document.body)}
        </div>
        {/* Inert click-away layer: plain div, no hover / focus /
            active styles of its own, closes on pointerdown. It sits
            below the triggers (z-30) so toggling / switching menus
            is a direct press, and above the gallery / workspace so
            hovering outside the menu triggers no tile hover panels
            or control repaints under it. The menu itself is
            portalled to document.body on its own layer (above), so
            nothing that does repaint beneath — e.g. the sticky
            prompt, z-30 — can flicker it. */}
        {toolbarMenu && (
          <div role="button" aria-label="Close gallery menu" tabIndex={-1}
            className="fixed inset-0 z-20 cursor-default touch-none bg-transparent outline-none"
            onPointerDown={onToolbarBackdropPointerDown} />
        )}
        <input ref={metadataFileInput} type="file" className="hidden"
          accept="image/png,image/jpeg,image/webp,image/gif"
          aria-label="Upload an image to read its PNG metadata"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void openMetadataFile(f);
            e.target.value = "";
          }} />
      </div>
      {data?.history && (data.history.importedCount > 0 || data.history.missing.length > 0 || data.history.deletedCount > 0) && (
        <p className="mt-2 text-xs text-[var(--dim)]" role="status">
          Imported {data.history.importedCount}/{data.history.total}
          {data.history.deletedCount > 0
            ? ` · ${data.history.deletedCount} deleted (import won't bring them back)` : ""}
          {data.history.missing.length > 0
            ? ` · skipped (missing): ${data.history.missing.join(", ")}`
            : data.history.checkedAt ? " · none missing" : ""}
        </p>
      )}
      {importNotice && (
        <p className="mt-2 rounded-xl bg-[var(--surface2)] p-3 text-sm" role="status">
          {importNotice}
        </p>
      )}

      {showFilters && (
        <div className="mt-3 rounded-2xl bg-[var(--surface)] p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold">Filters</h2>
            {activeFilterChips.length > 0 && (
              <button type="button" className="min-h-10 rounded-lg px-2 text-sm font-medium text-sky-400"
                onClick={clearAllFilters}>Clear all</button>)}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-sm text-[var(--dim)]">Prompt contains</span>
              <input aria-label="Prompt contains" type="text" placeholder="Words in the prompt…"
                value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm text-[var(--dim)]">Date</span>
              <button type="button" aria-label="Choose date range"
                className="flex min-h-11 w-full items-center justify-between rounded-[10px] border border-[var(--border)] bg-[var(--surface3)] px-3 py-2 text-left text-sm"
                onClick={() => setDatePickerOpen(true)}>
                <span className={dateRange ? "" : "text-[var(--dim)]"}>
                  {dateRange ? dateRangeLabel(dateRange) : "Any date — tap to pick"}</span>
                <TaChevronRight size={15} className="shrink-0 text-[var(--dim)]" />
              </button>
            </label>
            <label className="block">
              <span className="mb-1 block text-sm text-[var(--dim)]">Model used</span>
              <select aria-label="Model used" value={modelFilter} onChange={(e) => setModelFilter(e.target.value)}>
                <option value="">All models</option>
                {filterOptions.models.map((m) => (
                  <option key={m.value} value={m.value}>{m.value} ({m.n})</option>))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-sm text-[var(--dim)]">Mode</span>
              <select aria-label="Mode" value={modeFilter} onChange={(e) => setModeFilter(e.target.value)}>
                <option value="">All modes</option>
                {filterOptions.modes.map((m) => (
                  <option key={m.value} value={m.value}>{m.value} ({m.n})</option>))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-sm text-[var(--dim)]">LoRA</span>
              <select aria-label="LoRA" value={loraFilter} onChange={(e) => setLoraFilter(e.target.value)}>
                <option value="">All LoRAs</option>
                {filterOptions.loras.map((m) => (
                  <option key={m.value} value={m.value}>{m.value} ({m.n})</option>))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-sm text-[var(--dim)]">Size</span>
              <select aria-label="Size" value={sizeFilter} onChange={(e) => setSizeFilter(e.target.value)}>
                <option value="">All sizes</option>
                {filterOptions.sizes.map((m) => (
                  <option key={m.value} value={m.value}>{m.value} ({m.n})</option>))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-sm text-[var(--dim)]">Folder</span>
              <select aria-label="Folder filter"
                value={folderFilter === "all" ? "all" : folderFilter === "unfiled" ? "unfiled" : String(folderFilter)}
                onChange={(e) => setFolderFilter(
                  e.target.value === "all" ? "all"
                    : e.target.value === "unfiled" ? "unfiled" : Number(e.target.value))}>
                <option value="all">All folders</option>
                <option value="unfiled">Unfiled</option>
                {(data?.folders ?? []).map((f) => (
                  <option key={f.id} value={f.id}>{f.name} ({f.count})</option>))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-sm text-[var(--dim)]">Seed contains</span>
              <input aria-label="Seed contains" type="text" inputMode="numeric" placeholder="Seed digits…"
                value={seedFilter} onChange={(e) => setSeedFilter(e.target.value.replace(/[^\d]/g, ""))} />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm text-[var(--dim)]">Sort</span>
              <select aria-label="Sort outputs" value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value as typeof sortOrder)}>
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="credits">Most credits</option>
                <option value="filesize">Largest file</option>
              </select>
            </label>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" aria-pressed={starredOnly}
              className={`flex min-h-10 items-center gap-1.5 rounded-full px-3 py-2 text-sm ${starredOnly ? "bg-amber-500/25 font-medium text-amber-200" : "bg-[var(--surface3)] text-[var(--dim)]"}`}
              onClick={() => setStarredOnly(!starredOnly)}>
              <TaStar size={15} className={starredOnly ? "text-amber-400" : ""} /> Starred only</button>
            <button type="button" aria-pressed={importedOnly}
              className={`min-h-10 rounded-full px-3 py-2 text-sm ${importedOnly ? "bg-amber-500/25 font-medium text-amber-200" : "bg-[var(--surface3)] text-[var(--dim)]"}`}
              onClick={() => setImportedOnly(!importedOnly)}>Imported history only</button>
          </div>
        </div>
      )}

      {activeFilterChips.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2" aria-label="Active filters">
          <span className="text-sm text-[var(--dim)]">
            {outputs.length} of {data?.outputs.length ?? 0} outputs</span>
          {activeFilterChips.map((chip) => (
            <span key={chip.key}
              className="flex min-h-9 max-w-full items-center gap-1 rounded-full bg-sky-500/20 py-1 pl-3 pr-1 text-sm text-sky-200">
              <span className="truncate">{chip.label}</span>
              <button type="button" aria-label={`Remove filter ${chip.label}`}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-sky-500/30"
                onClick={chip.clear}><TaClose size={13} /></button>
            </span>
          ))}
          <button type="button" className="min-h-9 rounded-full px-2 text-sm font-medium text-sky-400"
            onClick={clearAllFilters}>Clear all</button>
        </div>
      )}

      {/* Folder chips — only once folders exist, so an empty gallery
          does not carry another row of pills. */}
      {(data?.folders.length ?? 0) > 0 && (
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" aria-pressed={folderFilter === "all"}
          className={`min-h-10 rounded-full px-3 py-2 text-sm ${folderFilter === "all" ? "bg-sky-500 text-white" : "bg-[var(--surface)] text-[var(--dim)]"}`}
          onClick={() => setFolderFilter("all")}>All folders</button>
        <button type="button" aria-pressed={folderFilter === "unfiled"}
          className={`min-h-10 rounded-full px-3 py-2 text-sm ${folderFilter === "unfiled" ? "bg-sky-500 text-white" : "bg-[var(--surface)] text-[var(--dim)]"}`}
          onClick={() => setFolderFilter("unfiled")}>Unfiled</button>
        {(data?.folders ?? []).map((f) => (
          <button key={f.id} type="button" aria-pressed={folderFilter === f.id}
            className={`min-h-10 rounded-full px-3 py-2 text-sm ${folderFilter === f.id ? "bg-sky-500 text-white" : "bg-[var(--surface)] text-[var(--dim)]"}`}
            onClick={() => setFolderFilter(f.id)}>
            <Folder size={13} className="mr-1 inline" />{f.name} · {f.count}
          </button>
        ))}
      </div>
      )}

      {showFolders && (
        <div className="mt-3 rounded-2xl bg-[var(--surface)] p-4">
          <h2 className="mb-3 text-base font-semibold">Folders</h2>
          <div className="flex gap-2">
            <input {...FIELDS.createFolder.name} aria-label="New folder name" type="text" placeholder="New folder name"
              value={newFolder} onChange={(e) => setNewFolder(e.target.value)} />
            <button type="button" className="flex shrink-0 items-center gap-1 rounded-xl bg-[var(--surface3)] px-3 text-sm"
              onClick={() => {
                if (!newFolder.trim()) { setNotice("Type a folder name first."); return; }
                folderMut.mutate({ name: newFolder.trim() }); setNewFolder("");
              }}><TaPlusCircle size={15} /> Create</button>
          </div>
          <ul className="mt-3 space-y-2">
            {(data?.folders ?? []).map((f) => (
              <li key={f.id} className="flex items-center gap-2 text-sm">
                <Folder size={15} className="text-[var(--dim)]" />
                {renameId === f.id ? (
                  <>
                    <input {...FIELDS.renameFolder.name} aria-label="Rename folder" type="text" value={renameText}
                      onChange={(e) => setRenameText(e.target.value)} />
                    <button type="button" className="rounded-lg bg-[var(--surface3)] px-2 py-1"
                      onClick={() => { if (!renameText.trim()) { setNotice("Type a folder name first."); return; } renameMut.mutate({ id: f.id, name: renameText.trim() }); setRenameId(null); }}>
                      Save</button>
                  </>
                ) : (
                  <>
                    <span className="flex-1">{f.name} <span className="text-[var(--dim)]">· {f.count} items</span></span>
                    <button type="button" aria-label={`Rename folder ${f.name}`} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-[var(--surface3)]"
                      onClick={() => { setRenameId(f.id); setRenameText(f.name); }}><Pencil size={14} /></button>
                    <button type="button" aria-label={`Delete folder ${f.name}`} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-[var(--surface3)]"
                      onClick={() => delFolderMut.mutate({ id: f.id })}><Trash2 size={14} /></button>
                  </>
                )}
              </li>
            ))}
            {(data?.folders.length ?? 0) === 0 && <li className="text-sm text-[var(--dim)]">No folders yet.</li>}
          </ul>
        </div>
      )}

      {manage && (
        <div className="sticky bottom-safe-offset-3 z-20 mt-3 flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--surface2)] p-3 shadow-lg">
          <span className="text-sm font-medium">{selected.size} selected</span>
          <button type="button" className="min-h-10 rounded-lg bg-[var(--surface3)] px-3 py-2 text-sm"
            onClick={() => setSelected(new Set(outputs.map((o) => o.id)))}>Select all</button>
          <button type="button" className="min-h-10 rounded-lg bg-[var(--surface3)] px-3 py-2 text-sm"
            onClick={() => setSelected(new Set())}>Clear</button>
          <button type="button" disabled={!selected.size} className="min-h-10 rounded-lg bg-[var(--surface3)] px-3 py-2 text-sm disabled:opacity-40"
            onClick={async () => {
              const targets = outputs.filter((x) => selected.has(x.id) && !moderationHeld(x));
              const skipped = selected.size - targets.length;
              for (const o of targets) {
                await downloadOutput(o);
                await new Promise((r) => setTimeout(r, 350));
              }
              setNotice(`Downloaded ${targets.length} file(s).${skipped > 0 ? ` ${skipped} skipped (under review / blocked — no file to download).` : ""}`);
            }}><TaDownload size={14} className="mr-1 inline" />Download</button>
          <button type="button" disabled={!selected.size} className="min-h-10 rounded-lg bg-[var(--surface3)] px-3 py-2 text-sm disabled:opacity-40"
            onClick={() => starMut.mutate({ ids: [...selected], starred: true })}>
            <TaStar size={14} className="mr-1 inline" />Star</button>
          <button type="button" disabled={!selected.size} className="min-h-10 rounded-lg bg-[var(--surface3)] px-3 py-2 text-sm disabled:opacity-40"
            onClick={() => starMut.mutate({ ids: [...selected], starred: false })}>Unstar</button>
          <button type="button" disabled={!selected.size} className="min-h-10 rounded-lg bg-[var(--surface3)] px-3 py-2 text-sm disabled:opacity-40"
            onClick={() => setMoveIds([...selected])}><Folder size={14} className="mr-1 inline" />Folder</button>
          <button type="button" disabled={!selected.size} className="min-h-10 rounded-lg bg-red-500/20 px-3 py-2 text-sm text-red-300 disabled:opacity-40"
            onClick={() => setDeleteIds([...selected])}><Trash2 size={14} className="mr-1 inline" />Delete</button>
        </div>
      )}

      <div className="mt-4">
        {state.isPending ? (
          <p className="flex items-center gap-2 text-sm text-[var(--dim)]"><TaSpinner size={16} className="animate-spin" /> Loading gallery…</p>
        ) : state.isError ? (
          <p className="text-sm text-red-300">Could not load the gallery. <button type="button" className="underline" onClick={() => void state.refetch()}>Retry</button></p>
        ) : outputs.length === 0 ? (
          <div className="rounded-2xl bg-[var(--surface)] p-8 text-center">
            {filter === "audio" ? <TaHeadphones size={32} className="mx-auto text-[var(--dim)]" />
              : filter === "video" ? <TaPlay size={32} className="mx-auto text-[var(--dim)]" />
              : <TaImage size={32} className="mx-auto text-[var(--dim)]" />}
            <p className="mt-3 font-medium">
              {filter === "audio" ? "No audio outputs" : "Nothing here yet"}
            </p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              {filter === "audio"
                ? "TensorArt tools here produce images and video; audio is only a reference input for MiniMax-H3."
                : (data?.outputs.length ?? 0) > 0
                  ? "No outputs match these filters."
                  : "Generate something above, or tap Import earlier generations to bring in your Dec 15–16 outputs. Finished results are saved here for download, starring, folders and delete."}
            </p>
            {activeFilterChips.length > 0 && (data?.outputs.length ?? 0) > 0 && (
              <button type="button"
                className="mt-4 min-h-11 rounded-full bg-sky-500 px-4 py-2 text-sm font-medium text-white"
                onClick={clearAllFilters}>Clear all filters</button>)}
          </div>
        ) : layout === "grid" ? (
          <div className="masonry">{outputs.map(outputCard)}</div>
        ) : (
          <div className="space-y-2">
            {outputs.map((o) => {
              return (
              <div key={o.id} className="relative overflow-hidden rounded-2xl bg-[var(--surface)] lg:flex lg:items-stretch lg:gap-4 lg:overflow-visible lg:p-3">
                {/* List mode: mobile is a clean scroll of full-width
                    images at exact aspect ratio; desktop keeps the row
                    layout. Clicking an item (image, or the desktop
                    prompt/details text) opens the TensorArt-style
                    detail-card popup: full prompt + details, with
                    Close / Copy / Apply. */}
                <div className={`relative w-full lg:shrink-0 lg:self-start ${workspaceHidden || paramsHidden ? "lg:w-[min(38vw,440px)]" : "lg:w-[clamp(180px,18vw,300px)]"}`}>
                <button type="button" aria-label={`Open ${o.filename}`} aria-haspopup="dialog"
                  className="block w-full text-left [min-height:0]"
                  onClick={() => {
                    if (manage) toggleSelect(o.id);
                    else setListCardId(o.id);
                  }}>
                  <span className="relative block">
                    {o.kind === "video" && !o.previewUrl
                      ? <video src={o.url} className="block h-auto w-full bg-[var(--surface2)] lg:rounded-xl" style={{ aspectRatio: outputAspectRatio(o) }} muted preload="metadata" />
                      : <img src={previewSrc(o)} alt={o.prompt || o.filename} className="block h-auto w-full bg-[var(--surface2)] object-contain lg:rounded-xl" style={{ aspectRatio: outputAspectRatio(o) }} decoding="async" onError={previewFallback(o)} />}
                    {o.kind === "video" && (
                      <span className="absolute inset-0 flex items-center justify-center lg:hidden">
                        <span className="rounded-full bg-black/60 p-3"><TaPlay size={22} /></span>
                      </span>
                    )}
                  </span>
                </button>
                </div>
                {/* Mobile list: action row below the image (eye with
                    the other icons), never overlaying it. Desktop
                    uses the side icon column instead. */}
                <div className="lg:hidden">{outputActions(o)}</div>
                {manage && (
                  <span className={`absolute left-2 top-2 z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 lg:static lg:order-3 ${
                    selected.has(o.id) ? "border-sky-400 bg-sky-500 text-white" : "border-white/60 bg-black/40 lg:border-white/40 lg:bg-transparent"}`}>
                    {selected.has(o.id) && <TaCheck size={16} />}</span>
                )}
                {/* Desktop prompt, truncated at the image boundary: the
                    column stretches to exactly the image height, the
                    prompt scrolls inside that box (wheel / scrollbar /
                    drag), and clicking it opens the detail-card popup
                    with the full prompt. The absolute inner box keeps
                    the prompt from ever growing the row past the image.
                    A click that scrolled or dragged is not a click. */}
                <div className="relative hidden min-w-0 flex-1 lg:order-2 lg:block">
                  <div role="button" tabIndex={0} aria-haspopup="dialog"
                    aria-label={`Show full prompt and details for ${o.filename}`}
                    title="Click to view the full prompt — scroll to read more here"
                    className="absolute inset-0 flex cursor-pointer flex-col rounded-xl px-2 py-1 text-left hover:bg-[var(--surface2)] focus-visible:outline-2 focus-visible:outline-sky-400"
                    onPointerDown={(e) => {
                      const sc = e.currentTarget.querySelector<HTMLElement>("[data-prompt-scroll]");
                      e.currentTarget.dataset.pressX = String(e.clientX);
                      e.currentTarget.dataset.pressY = String(e.clientY);
                      e.currentTarget.dataset.pressScroll = String(sc?.scrollTop ?? 0);
                    }}
                    onClick={(e) => {
                      const sc = e.currentTarget.querySelector<HTMLElement>("[data-prompt-scroll]");
                      const moved = Math.hypot(
                        e.clientX - Number(e.currentTarget.dataset.pressX ?? e.clientX),
                        e.clientY - Number(e.currentTarget.dataset.pressY ?? e.clientY));
                      const scrolled = Math.abs((sc?.scrollTop ?? 0)
                        - Number(e.currentTarget.dataset.pressScroll ?? 0));
                      if (moved > 6 || scrolled > 2) return;
                      if (manage) toggleSelect(o.id);
                      else setListCardId(o.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" && e.key !== " ") return;
                      e.preventDefault();
                      if (manage) toggleSelect(o.id);
                      else setListCardId(o.id);
                    }}>
                    <div data-prompt-scroll
                      className={`min-h-0 flex-1 overflow-y-auto overscroll-contain whitespace-pre-wrap pr-1.5 [scrollbar-width:thin] ${workspaceHidden || paramsHidden ? "text-base" : "text-sm"}`}>
                      {originalPromptOf(o.prompt, o.formJson) || o.filename}
                    </div>
                    <span className="mt-1 block shrink-0 truncate text-xs text-[var(--dim)]">
                      {o.toolLabel}{importedMeta(o) ? " · Imported history" : ""}{pngMetaOf(o)?.hasGenerationData ? " · PNG metadata" : ""} · {fmtDate(o.createdAt)} · {fmtSize(o.sizeBytes)}
                      {o.credits != null ? ` · ${fmtCredits(o.credits)} credits` : ""}
                    </span>
                    <span className="block shrink-0 text-xs text-sky-400">Click for full prompt &amp; details</span>
                  </div>
                </div>
                {o.kind === "image" && !manage && viewButton(o,
                  "hidden self-start rounded-lg p-2 hover:bg-[var(--surface3)] lg:order-4 lg:block")}
                {moderationHeld(o) ? (
                  <span className="hidden self-start rounded-lg p-2 text-xs text-amber-300 lg:order-4 lg:block">
                    {o.moderationStatus === "BLOCKED" ? "Blocked" : "Under review"}
                  </span>
                ) : (
                  <button type="button" aria-label={`Download ${o.filename}`} className="hidden self-start rounded-lg p-2 hover:bg-[var(--surface3)] lg:order-4 lg:block"
                    onClick={() => void downloadOutput(o)}><TaDownload size={16} /></button>
                )}
                <button type="button" aria-label={`${o.starred ? "Unstar" : "Star"} ${o.filename}`} className="hidden self-start rounded-lg p-2 hover:bg-[var(--surface3)] lg:order-4 lg:block"
                  onClick={() => starMut.mutate({ ids: [o.id], starred: !o.starred })}>
                  <TaStar size={16} className={o.starred ? "text-amber-400" : ""} /></button>
                <button type="button" aria-label={`Delete ${o.filename}`} className="hidden self-start rounded-lg p-2 hover:bg-[var(--surface3)] lg:order-4 lg:block"
                  onClick={() => setDeleteIds([o.id])}><Trash2 size={16} /></button>
              </div>
              );
            })}
          </div>
        )}
      </div>
      {/* TOP appears only after scrolling well down (fades/slides in),
          so it never covers the gallery or a details card at the top;
          the gallery's bottom padding lets the last item scroll clear
          of it. One scroll target only — the old version smooth-scrolled
          the window AND scrollIntoView at once, which fought itself. */}
      <button type="button" aria-label="Back to top"
        aria-hidden={!showTop || lightboxId != null || listCardId != null || viewerId != null}
        tabIndex={showTop && lightboxId == null && listCardId == null && viewerId == null ? 0 : -1}
        className={`fixed right-4 z-20 flex min-h-11 min-w-11 flex-col items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface2)]/95 px-3 py-2 text-xs shadow-lg backdrop-blur transition-[opacity,transform] duration-200 lg:right-6 lg:bottom-safe-offset-4 ${mobileTab === "workspace" ? (notice ? "bottom-64" : "bottom-32") : "bottom-safe-offset-4"} ${showTop && lightboxId == null && listCardId == null && viewerId == null ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-3 opacity-0"}`}
        onClick={() => {
          if (window.matchMedia("(min-width: 1024px)").matches) {
            galleryColRef.current?.scrollTo({ top: 0, behavior: "smooth" });
          } else {
            window.scrollTo({ top: 0, behavior: "smooth" });
          }
        }}>
        <TaArrowUp size={16} /> TOP
      </button>
    </div>
  );

  // wide: desktop detail view — big image left, details panel beside it,
  // all info visible at once. Mobile keeps the stacked sheet.
  const modal = (title: string, body: ReactNode, onClose: () => void, wide = false) => (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/70 p-2 sm:items-center sm:p-3"
      role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className={`max-h-[92dvh] w-full min-w-0 max-w-lg overflow-y-auto rounded-2xl bg-[var(--surface)] p-4 pb-safe ${wide ? "lg:max-w-6xl lg:overflow-hidden lg:p-5" : ""}`}
        onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="min-w-0 flex-1 truncate text-lg font-semibold">{title}</h2>
          <button type="button" aria-label="Close" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-[var(--surface3)]" onClick={onClose}>
            <TaClose size={18} /></button>
        </div>
        {body}
      </div>
    </div>
  );

  const quoteDetailText = (j: Job): string => {
    if (!j.quoteDetailJson) return "";
    try {
      const d = JSON.parse(j.quoteDetailJson) as Record<string, unknown>;
      const parts: string[] = [];
      const ck = d.checkpoint as { name?: string } | undefined;
      if (ck?.name) parts.push(ck.name);
      if (d.baseModelFamily) parts.push(String(d.baseModelFamily));
      if (d.width && d.height) parts.push(`canvas ${d.width}×${d.height}`);
      if (d.steps) parts.push(`${d.steps} steps`);
      if (d.cfgScale != null) parts.push(`CFG ${d.cfgScale}`);
      if (d.sampler) parts.push(`${d.sampler}/${d.scheduler ?? ""}`);
      if (d.denoisingStrength != null) parts.push(`denoise ${d.denoisingStrength}`);
      if (d.mode) parts.push(String(d.mode));
      if (d.resolution) parts.push(String(d.resolution));
      if (d.effectiveSteps) parts.push(`${d.effectiveSteps} steps`);
      if (d.estimatedActualSeconds) parts.push(`~${Number(d.estimatedActualSeconds).toFixed(1)}s`);
      const loras = d.loras as { name?: string; weight?: number }[] | undefined;
      if (loras?.length) parts.push(`LoRAs: ${loras.map((l) => `${l.name ?? "LoRA"} @${l.weight ?? ""}`).join(", ")}`);
      return parts.join(" · ");
    } catch { return ""; }
  };

  const mobileTabBar = (
    <div className="sticky top-0 z-30 order-2 bg-[var(--bg)] px-3 pb-2 pt-2 lg:hidden">
      <div role="tablist" aria-label="Studio view" className="flex gap-1 rounded-full bg-[var(--surface)] p-1">
        {([
          ["workspace", "Workspace", TaSparkle],
          ["gallery", "Gallery", TaGrid],
          ["models", "Models", Search],
        ] as const).map(([tab, label, Icon]) => (
          <button key={tab} type="button" role="tab" aria-selected={mobileTab === tab}
            className={`flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full px-3 py-3 text-base ${
              mobileTab === tab
                ? "bg-sky-500 font-semibold text-white"
                : "font-medium text-[var(--dim)]"}`}
            onClick={() => { setMobileTab(tab); window.scrollTo({ top: 0 }); }}>
            <Icon size={18} /> {label}
          </button>
        ))}
      </div>
    </div>
  );


  const metaRow = (label: string, value: string | number | null | undefined) => (
    <div className="flex gap-2 py-1 text-sm">
      <span className="w-32 shrink-0 text-[var(--dim)]">{label}</span>
      <span className="min-w-0 flex-1 break-words">
        {value == null || value === ""
          ? <span className="text-[var(--dim)]">not recorded</span> : value}
      </span>
    </div>
  );

  const metadataModal = metadataView && modal(
    metadataView.pasteMode && !metadataView.outputId && !metadataView.pending
      ? "Paste generation data" : "PNG metadata", (
    <div className="space-y-3">
      <p className="break-all text-sm text-[var(--dim)]">{metadataView.title}</p>
      {metadataView.previewUrl && (
        <img src={metadataView.previewUrl} alt={metadataView.title}
          className="max-h-64 w-full rounded-xl object-contain" />
      )}
      {metadataBusy && !metadataView.meta && (
        <p className="flex items-center gap-2 text-sm text-[var(--dim)]" role="status">
          <TaSpinner size={16} className="animate-spin" /> {metadataBusy}
        </p>
      )}
      {metadataView.meta && !metadataView.meta.hasMetadata && (
        <p className="rounded-xl bg-[var(--surface2)] p-3 text-sm" role="status">
          {metadataView.meta.isPng
            ? "No metadata in this PNG — it has no text chunks (no generation_data, no workflow). Fields are not recorded; any recorded/manual metadata is kept as is. You can paste generation data below if you have it."
            : "This is not a PNG, so it carries no PNG text-chunk metadata. Fields are not recorded; you can paste generation data below if you have it."}
        </p>
      )}
      {metadataView.meta?.hasMetadata && !metadataView.meta.hasGenerationData && (
        <p className="rounded-xl bg-[var(--surface2)] p-3 text-sm" role="status">
          Text chunks found ({metadataView.meta.chunks.map((c) => `${c.keyword} ${c.type}`).join(", ") || "pasted text"}),
          but no generation data in them. Generation fields are not recorded;
          recorded/manual metadata is kept as is.
        </p>
      )}
      {metadataView.meta?.hasGenerationData && (
        <div className="rounded-xl bg-[var(--surface2)] p-3">
          <p className="mb-1 text-sm font-semibold" role="status">
            {metadataView.meta.source === "pasted"
              ? "Generation data read from pasted text"
              : `Embedded metadata found${metadataView.meta.chunks.length ? ` (${metadataView.meta.chunks.map((c) => `${c.keyword} ${c.type}`).join(", ")})` : ""}`}
          </p>
          {metaRow("Prompt", metadataView.meta.prompt)}
          {metaRow("Negative prompt", metadataView.meta.negative
            ?? (metadataView.meta.negativeZeroed
              ? "none (workflow zeroed it)" : null))}
          {metaRow("Checkpoint", metadataView.meta.checkpointName
            ? `${metadataView.meta.checkpointName}${metadataView.meta.checkpointId ? ` · ID ${metadataView.meta.checkpointId}` : ""}`
            : metadataView.meta.checkpointId)}
          {metaRow("Base model", metadataView.meta.baseModel)}
          {metaRow("LoRAs", metadataView.meta.loras.length
            ? metadataView.meta.loras.map((l) =>
              `${l.name}${l.modelId ? ` · ID ${l.modelId}` : ""}${l.weight != null ? ` @${l.weight}` : ""}`).join(", ")
            : "none recorded")}
          {metaRow("Size", metadataView.meta.width && metadataView.meta.height
            ? `${metadataView.meta.width}×${metadataView.meta.height}` : null)}
          {metaRow("Steps / CFG", metadataView.meta.steps != null || metadataView.meta.cfg != null
            ? `${metadataView.meta.steps ?? "not recorded"} steps · CFG ${metadataView.meta.cfg ?? "not recorded"}` : null)}
          {metaRow("Seed", metadataView.meta.seed
            ? `${metadataView.meta.seed}${metadataView.meta.requestedSeed === "-1" ? " (actual; -1 random was requested)" : ""}`
            : metadataView.meta.requestedSeed === "-1"
              ? "not recorded (-1 random was requested)" : null)}
          {metaRow("Sampler", metadataView.meta.sampler
            ? `${metadataView.meta.sampler} / ${metadataView.meta.scheduler ?? "scheduler not recorded"}` : null)}
          {metaRow("Clip skip / ENSD", metadataView.meta.clipSkip != null || metadataView.meta.ensd != null
            ? `clip skip ${metadataView.meta.clipSkip ?? "not recorded"} · ENSD ${metadataView.meta.ensd ?? "not recorded"}` : null)}
          {metaRow("VAE", metadataView.meta.vae
            ? `${metadataView.meta.vae}${metadataView.meta.workflowVae && metadataView.meta.workflowVae !== metadataView.meta.vae ? ` · workflow ${metadataView.meta.workflowVae}` : ""}`
            : metadataView.meta.workflowVae)}
          {metadataView.meta.guidance != null
            && metaRow("Guidance", metadataView.meta.guidance)}
          {metadataView.meta.shift != null
            && metaRow("Sampling shift", metadataView.meta.shift)}
          {metadataView.meta.otherText.map((other) => (
            <div key={other.keyword}>{metaRow(other.keyword, other.text.slice(0, 300))}</div>
          ))}
          <p className="mt-2 text-xs text-[var(--dim)]">
            Clip skip, ENSD and VAE are shown for reference — the TensorArt API has no inputs for them.
          </p>
        </div>
      )}
      {metadataView.meta?.rawGenerationData && (
        <details className="rounded-xl bg-[var(--surface2)] p-3">
          <summary className="cursor-pointer text-sm font-medium">
            Raw generation_data
          </summary>
          <div className="mt-2 flex justify-end">
            {copyButton("raw-generation-data", "Copy raw generation_data",
              metadataView.meta.rawGenerationData)}
          </div>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs text-[var(--dim)]">
            {metadataView.meta.rawGenerationData}
          </pre>
        </details>
      )}
      {metadataView.meta?.rawPromptWorkflow && (
        <details className="rounded-xl bg-[var(--surface2)] p-3">
          <summary className="cursor-pointer text-sm font-medium">
            Raw workflow (prompt chunk)
          </summary>
          <div className="mt-2 flex justify-end">
            {copyButton("raw-workflow", "Copy raw workflow",
              metadataView.meta.rawPromptWorkflow)}
          </div>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs text-[var(--dim)]">
            {metadataView.meta.rawPromptWorkflow}
          </pre>
        </details>
      )}
      {(metadataView.pasteMode || (metadataView.meta && !metadataView.meta.hasGenerationData)) && (
        <div>
          <Label hint="Paste a generation_data JSON, a ComfyUI workflow JSON, or an A1111 parameters block.">
            Paste generation data
          </Label>
          <textarea {...FIELDS.savePastedMetadata.text} aria-label="Paste generation data" rows={5} className="mt-1"
            placeholder='{"prompt": "…", "steps": 10, "seed": "…", "baseModel": {…}}'
            value={pasteText} onChange={(e) => setPasteText(e.target.value)} />
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={!pasteText.trim()}
              className="min-h-11 rounded-xl bg-[var(--surface3)] px-3 py-2 text-sm font-medium disabled:opacity-40"
              onClick={() => setMetadataView((v) => (v
                ? { ...v, meta: parsePastedGenerationData(pasteText) } : v))}>
              Read pasted data</button>
            {metadataView.outputId && (
              <button type="button" disabled={!pasteText.trim() || !!metadataBusy}
                className="min-h-11 rounded-xl bg-[var(--surface3)] px-3 py-2 text-sm font-medium disabled:opacity-40"
                onClick={() => void savePastedToOutput()}>
                Save to this image</button>
            )}
          </div>
          {metadataView.pending && pasteText.trim() && (
            <p className="mt-1 text-xs text-[var(--dim)]">
              This pasted data is saved with the image when you add it to the gallery (used only if the PNG itself has no generation data).
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {metadataView.meta?.hasGenerationData && (
          <button type="button"
            className="generate-btn min-h-11 flex-1 rounded-xl px-3 py-2.5 text-sm"
            onClick={() => applyPngMetadata(metadataView.meta!)}>
            Apply to Workspace</button>
        )}
        {metadataView.pending && (
          <button type="button" disabled={!!metadataBusy}
            className="min-h-11 flex-1 rounded-xl bg-sky-500 px-3 py-2.5 text-sm font-medium text-white disabled:opacity-50"
            onClick={() => void addPendingToGallery()}>
            {metadataBusy || "Add to gallery"}</button>
        )}
        <button type="button"
          className="min-h-11 rounded-xl border border-[var(--border)] px-3 py-2.5 text-sm"
          onClick={() => { setMetadataView(null); setPasteText(""); }}>
          Close</button>
      </div>
    </div>
  ), () => { setMetadataView(null); setPasteText(""); });


  // List-mode detail card popup, styled like the TensorArt card:
  // header (mode + model), Input with the FULL prompt, Details rows
  // (Task ID, Credits, Created, Expires, Negative, Size, Seed, Steps,
  // CFG scale, Sampler). Close / Copy / Apply in the footer; clicking
  // outside the popup (or Escape) closes it. Apply loads the prompt
  // text only into the Workspace prompt field.
  const listCardPopup = listCard && (() => {
    const o = listCard;
    const meta = parseOutputMeta(o);
    const f = meta.form;
    const imp = meta.imported;
    const png = meta.png;
    const toolDef = TOOLS.find((t) => t.name === o.toolName);
    const modeTitle = toolDef
      ? { Text2Img: "Text to Image", Img2Img: "Image to Image",
          Edit: "Image Edit", Video: "Video", Utilities: "Utility" }[toolDef.group]
      : o.toolLabel;
    const model = imp?.model || png?.checkpointName
      || (toolDef?.variant === "community"
        ? (f?.checkpointName || f?.checkpointId || o.toolLabel)
        : o.toolLabel);
    let taskId = (data?.jobs ?? []).find((j) => j.id === o.jobId)?.taskId ?? "";
    if (!taskId) {
      try {
        const parsed = JSON.parse(o.formJson) as { taskId?: unknown };
        if (typeof parsed.taskId === "string") taskId = parsed.taskId;
      } catch { /* no task id recorded */ }
    }
    const width = imp?.width ?? png?.width ?? f?.width;
    const height = imp?.height ?? png?.height ?? f?.height;
    const size = width && height ? `${width}x${height}`
      : outputFilterInfo(o).size || "-";
    const seed = seedOfOutput(o);
    const steps = imp?.steps ?? png?.steps ?? f?.steps ?? imp?.stepsNote ?? null;
    const cfg = imp?.cfg ?? png?.cfg ?? f?.cfg ?? null;
    const sampler = imp?.sampler ?? png?.sampler ?? f?.sampler ?? null;
    const scheduler = imp?.scheduler ?? png?.scheduler ?? f?.scheduler ?? null;
    const loras = (imp?.loras?.length ? imp.loras
      : (f?.loras ?? []).filter((l) => l.name || l.modelId)
        .map((l) => ({ name: l.name || `LoRA ${l.modelId}`, weight: l.weight })));
    const folderName = o.folderId != null
      ? data?.folders.find((x) => x.id === o.folderId)?.name ?? null : null;
    const created = new Date(o.createdAt).toLocaleString([], {
      month: "short", day: "numeric", year: "numeric",
      hour: "numeric", minute: "2-digit",
    });
    const row = (label: string, value: ReactNode) => (
      <div className="flex items-start justify-between gap-4 py-1.5 text-sm">
        <span className="shrink-0 text-[var(--dim)]">{label}</span>
        <span className="min-w-0 break-words text-right">{value}</span>
      </div>
    );
    const promptKey = `list-prompt-${o.id}`;
    const dataKey = `list-data-${o.id}`;
    return (
      <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/70 p-2 sm:items-center sm:p-3"
        role="dialog" aria-modal="true" aria-label={`Details for ${o.filename}`}
        onClick={() => setListCardId(null)}>
        <div className="max-h-[92dvh] w-full min-w-0 max-w-md overflow-y-auto overscroll-contain rounded-2xl bg-[var(--bg)] p-3 pb-safe shadow-xl lg:max-w-4xl"
          onClick={(e) => e.stopPropagation()}>
          <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start lg:gap-3">
            <div className="min-w-0">
              {o.kind === "video"
                ? <video src={o.url} poster={o.previewUrl ?? undefined}
                    className="max-h-[36dvh] w-full rounded-xl bg-black/40 object-contain lg:max-h-[calc(92dvh-8rem)]"
                    controls autoPlay loop />
                : (
                  <img src={o.contentType === "image/gif" ? o.url : previewSrc(o)}
                    alt={meta.prompt || o.filename}
                    className="max-h-[36dvh] w-full rounded-xl bg-black/40 object-contain lg:max-h-[calc(92dvh-8rem)]"
                    onError={previewFallback(o)} />
                )}
              {importedMeta(o) && (
                <p className="mt-2 inline-block rounded-full bg-amber-500/20 px-2.5 py-1 text-xs font-medium text-amber-200">
                  Imported history — earlier generation, not a new one
                </p>
              )}
            </div>
            <div className="mt-3 min-w-0 space-y-2 lg:mt-0">
              {/* Header card: mode + model */}
              <div className="rounded-xl bg-[var(--surface2)] p-3">
                <div className="flex items-center gap-2">
                  <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{modeTitle}</h2>
                  {o.kind === "image" && viewButton(o,
                    "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--dim)] hover:bg-[var(--surface3)] hover:text-[var(--text)]")}
                  {moderationHeld(o) ? (
                    <span className="flex h-10 shrink-0 items-center rounded-lg px-2 text-xs text-amber-300" title="No file to download — the API withheld this output.">
                      {o.moderationStatus === "BLOCKED" ? "Blocked — no download" : "Under review — no download yet"}
                    </span>
                  ) : (
                    <button type="button" aria-label={`Download ${o.filename}`} title="Download original"
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--dim)] hover:bg-[var(--surface3)] hover:text-[var(--text)]"
                      onClick={() => void downloadOutput(o)}><TaDownload size={17} /></button>
                  )}
                  <button type="button" aria-label="Close details" title="Close"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--dim)] hover:bg-[var(--surface3)] hover:text-[var(--text)]"
                    onClick={() => setListCardId(null)}><TaClose size={17} /></button>
                </div>
                <p className="mt-1 flex min-w-0 items-center gap-2 text-sm text-[var(--dim)]">
                  {o.kind === "image" && (
                    <img src={previewSrc(o)} alt="" aria-hidden="true"
                      className="h-7 w-7 shrink-0 rounded-md object-cover"
                      onError={previewFallback(o)} />
                  )}
                  <span className="min-w-0 truncate">{model}</span>
                </p>
              </div>
              {/* Input card: the full prompt, never truncated */}
              <div className="rounded-xl bg-[var(--surface2)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm text-[var(--dim)]">Input</h3>
                  {meta.prompt && copyButton(promptKey, "Copy prompt", meta.prompt)}
                </div>
                {meta.prompt ? (
                  <p className="mt-1 max-h-[38dvh] overflow-y-auto overscroll-contain whitespace-pre-wrap break-words text-sm leading-relaxed">
                    {meta.prompt}
                  </p>
                ) : (
                  <p className="mt-1 text-sm text-[var(--dim)]">(no prompt recorded)</p>
                )}
                <p className="mt-1 text-xs text-[var(--dim)]" role="status">
                  {copiedKey === promptKey ? "Prompt copied."
                    : copiedKey === `error:${promptKey}`
                      ? "Copy failed — long-press the text to select it." : ""}
                </p>
              </div>
              {/* Details card */}
              <div className="rounded-xl bg-[var(--surface2)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm text-[var(--dim)]">Details</h3>
                  {copyButton(dataKey, "Copy full generation data",
                    metadataText(o, folderName))}
                </div>
                <div className="mt-1">
                  {row("Task ID", taskId ? (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="break-all">{taskId}</span>
                      <button type="button" aria-label="Copy task ID" title="Copy task ID"
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--dim)] hover:bg-[var(--surface3)] hover:text-[var(--text)]"
                        onClick={() => void copyWithFeedback(`task-${o.id}`, taskId)}>
                        {copiedKey === `task-${o.id}` ? <TaCheck size={14} /> : <TaCopy size={14} />}
                      </button>
                    </span>
                  ) : "-")}
                  {row("Credits", o.credits != null ? fmtCredits(o.credits) : "-")}
                  {row("Created date", created)}
                  {row("Expires date", "- · saved in Studio")}
                  <div className="my-1 border-t border-[var(--border)]" />
                  {row("Negative prompt", meta.negative || "-")}
                  {row("Size", size)}
                  {row("Seed", seed || "-")}
                  {row("Steps", steps ?? "-")}
                  {row("CFG scale", cfg ?? "-")}
                  {row("Sampler", sampler
                    ? (scheduler ? `${sampler} · ${scheduler}` : sampler) : "-")}
                  {loras.length > 0 && row("LoRAs",
                    loras.map((l) => `${l.name}${l.weight != null ? ` @${l.weight}` : ""}`).join(", "))}
                </div>
                {autoReadingId === o.id && (
                  <p className="mt-1 flex items-center gap-2 text-xs text-[var(--dim)]" role="status">
                    <TaSpinner size={13} className="animate-spin" />
                    Reading PNG metadata (some fields were not recorded)…
                  </p>
                )}
                <p className="mt-1 text-xs text-[var(--dim)]" role="status">
                  {copiedKey === dataKey
                    ? "Full generation data copied."
                    : copiedKey === `error:${dataKey}`
                      ? "Copy failed — long-press the text to select it." : ""}
                </p>
              </div>
            </div>
          </div>
          {/* Footer: Close / Copy / Apply, always reachable */}
          <div className="sticky bottom-0 -mx-3 mt-3 grid grid-cols-3 gap-2 bg-[var(--bg)] px-3 pb-1 pt-2">
            <button type="button"
              className="min-h-11 rounded-xl border border-[var(--border)] px-2 py-2.5 text-sm font-medium"
              onClick={() => setListCardId(null)}>Close</button>
            <button type="button" disabled={!meta.prompt}
              aria-label="Copy prompt"
              className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-sm font-medium disabled:opacity-40 ${
                copiedKey === promptKey
                  ? "bg-emerald-500/25 text-emerald-300" : "bg-[var(--surface3)]"}`}
              onClick={() => void copyWithFeedback(promptKey, meta.prompt)}>
              {copiedKey === promptKey ? <TaCheck size={15} /> : <TaCopy size={15} />}
              {copiedKey === promptKey ? "Copied"
                : copiedKey === `error:${promptKey}` ? "Copy failed" : "Copy"}
            </button>
            <button type="button" disabled={!meta.prompt}
              aria-label="Apply prompt to Workspace"
              title="Load this prompt text only into the Workspace prompt field — model and settings unchanged"
              className="generate-btn flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-sm disabled:opacity-40"
              onClick={() => applyPromptOnly(o)}>
              Apply
            </button>
            <p className="col-span-3 pb-1 text-center text-xs text-[var(--dim)]">
              Apply loads the prompt text only — model and settings stay as they are.
            </p>
          </div>

        </div>
      </div>
    );
  })();

  return (
    <div className={`min-h-screen overflow-x-clip bg-[var(--bg)] text-[var(--text)] lg:pb-0 ${
      mobileTab === "workspace" ? (notice ? "pb-64" : "pb-32") : "pb-6"}`}>
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {/* Mobile: one column — header, Workspace/Gallery tabs, then the active
          view (Workspace: prompt + settings + fixed Generate bar; Gallery:
          filters + outputs). Both views stay mounted, so prompt/settings
          state survives switching. Desktop: settings column + prompt/gallery
          column, tabs hidden. The wrappers are display:contents on mobile
          so the order classes can interleave. */}
      <div className="flex flex-col lg:grid lg:h-screen"
        style={{
          gridTemplateColumns: workspaceHidden || paramsHidden
            ? "1fr"
            : `min(${workspaceWidth}px, calc(100vw - 390px)) 10px 1fr`,
        }}>
        <div className={`contents ${workspaceHidden || paramsHidden ? "lg:hidden" : "lg:flex lg:min-h-0 lg:min-w-0 lg:flex-col lg:overflow-y-auto"}`}>
          {headerBlock}
          {panelBody}
        </div>
        {/* Desktop split divider: clean and invisible — no line, no drag
            handle indicator. Drag the divider itself (col-resize cursor
            on hover), arrow keys when focused, double-click resets. */}
        {!workspaceHidden && !paramsHidden && (
          <div role="separator" aria-orientation="vertical"
            aria-label="Resize workspace and gallery"
            aria-valuemin={WORKSPACE_MIN} aria-valuemax={840}
            aria-valuenow={workspaceWidth} aria-valuetext={`Workspace ${workspaceWidth} pixels wide`}
            tabIndex={0}
            title="Drag to resize · double-click to reset"
            className="relative hidden cursor-col-resize touch-none select-none outline-none focus-visible:bg-[var(--surface3)] lg:block"
            onDoubleClick={() => setWorkspaceWidth(WORKSPACE_DEFAULT)}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 64 : 16;
              if (e.key === "ArrowLeft") { e.preventDefault(); setWorkspaceWidth((w) => clampWorkspaceWidth(w - step)); }
              else if (e.key === "ArrowRight") { e.preventDefault(); setWorkspaceWidth((w) => clampWorkspaceWidth(w + step)); }
              else if (e.key === "Home") { e.preventDefault(); setWorkspaceWidth(WORKSPACE_MIN); }
              else if (e.key === "End") { e.preventDefault(); setWorkspaceWidth(clampWorkspaceWidth(840)); }
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              splitDragRef.current = { startX: e.clientX, startWidth: workspaceWidth };
              setSplitDragging(true);
            }}
            onPointerMove={(e) => {
              const drag = splitDragRef.current;
              if (!drag) return;
              setWorkspaceWidth(clampWorkspaceWidth(drag.startWidth + e.clientX - drag.startX));
            }}
            onPointerUp={() => { splitDragRef.current = null; setSplitDragging(false); }}
            onPointerCancel={() => { splitDragRef.current = null; setSplitDragging(false); }} />
        )}
        {mobileTabBar}
        <div ref={galleryColRef} className="contents lg:flex lg:min-h-0 lg:min-w-0 lg:flex-col lg:overflow-y-auto lg:overscroll-contain lg:[overflow-anchor:none]">
          {promptWrap}
          {gallery}
          {/* Models tab — mobile & desktop: same column as gallery */}
          {mobileTab === "models" && (
            <div className="order-6 min-w-0">
              <ModelsTab
                site={site}
                activeModeId={tool.name}
                activeModeCheckpointId={form.checkpointId}
                activeModeLoraIds={form.loras.map((l) => l.modelId).filter(Boolean)}
                activeModeEmbeddingIds={form.embeddings.map((e) => e.modelId).filter(Boolean)}
                onUseCheckpoint={(modelId, modelFileId, kind, name) => {
                  if (kind === "lora") {
                    const max = tool.variant === "h3" ? MAX_LORAS_VIDEO : MAX_LORAS_IMAGE;
                    if (form.loras.some((l) => l.modelId === modelId)) {
                      setNotice(`LoRA ${name || modelId} is already in this mode's LoRA list.`);
                    } else if (form.loras.length >= max) {
                      setNotice(`LoRA list is full (${max} max for this mode) — remove one first. Nothing was added.`);
                    } else {
                      patch({ loras: [...form.loras, { modelId, name: name || "", weight: 0.8, modelFileId: modelFileId ?? undefined }] });
                      setNotice(`LoRA ${name || modelId} added to ${tool.label} (slot ${form.loras.length + 1}/${max}). Re-quote before generating.`);
                    }
                  } else if (kind === "embedding") {
                    if (form.embeddings.some((e) => e.modelId === modelId)) {
                      setNotice(`Embedding ${name || modelId} is already in this mode's embedding list.`);
                    } else if (form.embeddings.length >= 6) {
                      setNotice("Embedding list is full (6 max) — remove one first. Nothing was added.");
                    } else {
                      patch({ embeddings: [...form.embeddings, { modelId, modelFileId: modelFileId ?? undefined }] });
                      setNotice(`Embedding ${name || modelId} added to ${tool.label}. Re-quote before generating.`);
                    }
                  } else {
                    patch({
                      checkpointId: modelId,
                      checkpointModelFileId: modelFileId ?? "",
                      checkpointName: name || form.checkpointName,
                    });
                    setNotice(`Checkpoint ${name || modelId} selected for ${tool.label}. Re-quote before generating — the quote confirms the resolved checkpoint.`);
                  }
                  setMobileTab("workspace");
                }}
              />
            </div>
          )}
        </div>
      </div>

      {/* All collapsed (desktop): floating control to bring prompt,
          parameters and model back, always reachable while scrolling
          the full-width gallery. Restores every scope at once. */}
      {workspaceHidden && (
        <button type="button" aria-label="Show all" aria-expanded={false}
          title="Show prompt, parameters and model again"
          className="fixed left-3 top-3 z-40 hidden min-h-11 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm font-medium shadow-lg hover:border-sky-400 lg:flex"
          onClick={() => { setWorkspaceHidden(false); setPromptHidden(false); setParamsHidden(false); }}>
          <TaChevronRight size={16} className="text-sky-400" /> Show all
        </button>
      )}

      {/* Mobile: Generate pinned to the bottom, credit cost always visible.
          Page has pb-32 above so this bar never covers content. */}
      <div className={`fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)]/95 px-3 pt-2 pb-safe backdrop-blur lg:hidden ${mobileTab === "gallery" || mobileTab === "models" ? "hidden" : ""}`}>
        {notice && (
          <p role="status" className="mb-2 line-clamp-3 rounded-lg bg-[var(--surface2)] px-3 py-2 text-sm">{notice}</p>
        )}
        <div className="flex items-center gap-2 pb-2">
          {countSelect}
          {generateBtn}
        </div>
      </div>

      {datePickerOpen && (
        <DateRangePicker initial={dateRange}
          onClose={() => setDatePickerOpen(false)}
          onConfirm={(r) => { setDateRange(r); setDatePickerOpen(false); }} />
      )}
      {siteModal && modal(`Site & credits — ${SITES[site].label}`, (
        <div className="space-y-4">
          <p className="text-sm text-[var(--dim)]">
            Generation and quotes run on the selected site, through the agent bridge with the saved vault key — no key is entered here. A key only works on its own site; routing is validated bridge-side before anything is sent. Switching sites restores that site&apos;s last setup and re-checks its balance.
          </p>
          <div className="space-y-2">
            {SITE_ORDER.map((s) => {
              const b = balances[s] ?? null;
              return (
                <button key={s} type="button" aria-pressed={site === s}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left ${site === s ? "border-sky-500 bg-sky-500/10" : "border-[var(--border)]"}`}
                  onClick={() => switchSite(s)}>
                  <span>
                    <span className="block text-sm font-semibold">{SITES[s].label}</span>
                    <span className="block text-xs text-[var(--dim)]">{SITES[s].base.replace("https://", "")} · {SITES[s].prefix}…</span>
                  </span>
                  <span className="shrink-0 text-sm">
                    {b?.error ? "balance unavailable"
                      : b?.totalAvailableCredits != null ? `${fmtCredits(b.totalAvailableCredits)} credits`
                      : "not checked yet"}
                  </span>
                </button>
              );
            })}
          </div>
          {balance && (
            <div className="space-y-1 rounded-xl bg-[var(--surface)] p-3 text-sm">
              <p className="font-semibold">{SITES[site].label} balance{balance.error ? " — check failed" : ""}</p>
              {balance.error ? (
                <p role="alert" className="text-[var(--danger)]">{balance.error}</p>
              ) : (
                <>
                  <p>Total available: <b>{balance.totalAvailableCredits != null ? fmtCredits(balance.totalAvailableCredits) : "—"}</b> credits</p>
                  <p>Daily: {balance.dailyCredits != null ? fmtCredits(balance.dailyCredits) : "—"} · resets {balanceResetWIB(balance.dailyResetAt)}</p>
                  <p>Purchased: {balance.purchasedCredits != null ? fmtCredits(balance.purchasedCredits) : "—"}</p>
                  <p>Activity (spent first): {balance.activityCredits != null ? fmtCredits(balance.activityCredits) : "—"}</p>
                  {balance.purchasedCredits === 0 && (
                    <p className="text-amber-300">Anima draws purchased credits only — purchased balance is 0, so Anima generations will fail until credits are topped up.</p>
                  )}
                </>
              )}
              <p className="text-xs text-[var(--dim)]">
                Checked {balance.checkedAt ? new Date(balance.checkedAt).toLocaleString() : "—"}
                {balance.site !== site ? ` · returned site: ${balance.site}` : ""}
              </p>
            </div>
          )}
          <div className="flex gap-2">
            <button type="button" className="flex-1 rounded-xl border border-[var(--border)] py-3"
              onClick={() => setSiteModal(false)}>Close</button>
            <button type="button" disabled={balanceChecking}
              className="generate-btn flex flex-1 items-center justify-center gap-2 rounded-xl py-3"
              onClick={() => void requestBalance(site)}>
              {balanceChecking ? <TaSpinner size={16} className="animate-spin" /> : <TaSync size={16} />}
              Re-check balance
            </button>
          </div>
        </div>
      ), () => setSiteModal(false))}

      {logoModal && modal("Logo", (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <img src={headerLogoSrc} alt="Current header logo"
              className="h-16 w-16 rounded-2xl bg-black object-cover"
              onError={() => setLogoBroken(true)} />
            <p className="text-sm text-[var(--dim)]">
              {logo?.mode === "custom"
                ? logo.status === "ready"
                  ? `Custom logo from TensorArt ID ${logo.customId}.`
                  : logo.status === "loading"
                    ? `Loading TensorArt ID ${logo.customId}… the header updates when it lands.`
                    : "Custom logo selected."
                : "Default TA logo (SVG)."}
            </p>
          </div>
          <div role="radiogroup" aria-label="Logo choice" className="space-y-2">
            <label className="flex min-h-14 items-center gap-3 rounded-xl bg-[var(--surface2)] p-3">
              <input type="radio" name="logo-mode" value="default" aria-label="Default (TA SVG)"
                checked={(logo?.mode ?? "default") === "default"}
                onChange={() => logoModeMut.mutate({ mode: "default" })} />
              <img src={taLogo} alt="" className="h-10 w-10 rounded-lg bg-black object-cover" />
              <span className="text-sm font-medium">Default (TA SVG)</span>
            </label>
            <label className="flex min-h-14 items-center gap-3 rounded-xl bg-[var(--surface2)] p-3">
              <input type="radio" name="logo-mode" value="custom" aria-label="Custom"
                checked={logo?.mode === "custom"}
                onChange={() => logoModeMut.mutate({ mode: "custom" })} />
              {logo?.customUrl
                ? <img src={logo.customUrl} alt="" className="h-10 w-10 rounded-lg bg-black object-cover" />
                : <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-black text-[var(--dim)]"><TaImage size={18} /></span>}
              <span className="text-sm font-medium">Custom</span>
            </label>
          </div>
          <div>
            <Label hint="The numeric ID from a tensor.art/images/<id> link, or a post ID. Pasting the full link works too.">
              TensorArt image/post ID
            </Label>
            <div className="mt-1 flex flex-col gap-2 sm:flex-row">
              <input {...FIELDS.loadCustomLogo.customId} aria-label="TensorArt image/post ID"
                type="text" inputMode="numeric" placeholder="e.g. 1077315241353691055"
                value={logoIdInput}
                onChange={(e) => { setLogoIdInput(e.target.value); setLogoInputError(""); }}
                onKeyDown={(e) => { if (e.key === "Enter") submitCustomLogo(); }} />
              <button type="button" disabled={logoLoadMut.isPending || logoLoading}
                className="generate-btn flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-sm"
                onClick={submitCustomLogo}>
                {(logoLoadMut.isPending || logoLoading)
                  ? <TaSpinner size={15} className="animate-spin" /> : null}
                {logoLoading ? "Loading…" : "Load logo"}
              </button>
            </div>
            {logoInputError && <p role="alert" className="mt-1 text-sm text-[var(--danger)]">{logoInputError}</p>}
            {logo?.status === "error" && logo.error && (
              <p role="alert" className="mt-2 rounded-xl bg-[var(--surface2)] p-3 text-sm text-[var(--danger)]">
                Could not load ID {logo.customId}: {logo.error}
              </p>
            )}
            <p className="mt-2 text-xs text-[var(--dim)]">
              Loading is read-only and spends no credits. Your choice and custom ID are saved in the Studio, so the logo survives reloads.
            </p>
          </div>
        </div>
      ), () => setLogoModal(false))}

      {captionSheet && modal("Caption an image", (
        <div className="space-y-3">
          <p className="text-sm text-[var(--dim)]">
            Caption an image as a prompt for <span className="text-sky-300">{tool.label}</span> —
            upload a file, or paste an image URL. Captioning runs only when you tap Caption.
          </p>
          <button type="button" className="min-h-11 w-full rounded-xl border border-[var(--border)] px-2 py-3 text-sm"
            onClick={() => captionFileInput.current?.click()}>
            <TaUpload size={14} className="mr-1 inline" /> Upload image file
          </button>
          <div className="flex gap-2">
            <input {...FIELDS.fetchImageUrl.url} type="url" inputMode="url"
              aria-label="Caption image URL" placeholder="…or paste an image URL (Civitai links work too)"
              className="min-w-0 flex-1" value={captionUrl} disabled={captionUrlBusy}
              onChange={(e) => { setCaptionUrl(e.target.value); setCaptionUrlError(""); setCaptionPreview(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void fetchCaptionUrl(); } }} />
            <button type="button" disabled={captionUrlBusy}
              className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-[10px] border border-[var(--border)] px-3 text-sm font-medium disabled:opacity-50"
              onClick={() => void fetchCaptionUrl()}>
              {captionUrlBusy ? <TaSpinner size={15} className="animate-spin" /> : <TaPlus size={15} />}
              {captionUrlBusy ? "Fetching…" : "Preview"}
            </button>
          </div>
          {captionUrlStatus && <p role="status" className="text-xs text-sky-300">{captionUrlStatus}</p>}
          {captionUrlError && <p role="alert" className="text-xs text-red-300">{captionUrlError}</p>}
          {captionPreview && (
            <div className="space-y-2">
              <img src={captionPreview.previewUrl} alt={captionPreview.filename}
                className="max-h-56 w-full rounded-xl bg-[var(--surface2)] object-contain" />
              <p className="text-xs text-[var(--dim)]">{captionPreview.filename}</p>
              <button type="button" disabled={!!captionBusyKey}
                className="generate-btn flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-2 py-3 disabled:opacity-50"
                onClick={() => {
                  const p = captionPreview;
                  setCaptionSheet(false);
                  void captionImage(p.previewUrl, p.filename, "url");
                }}>
                {captionBusyKey === "url"
                  ? <TaSpinner size={17} className="animate-spin" />
                  : <CaptionIcon size={18} />}
                Caption this image
              </button>
            </div>
          )}
        </div>
      ), () => setCaptionSheet(false))}

      {enhanceView && modal("Enhance prompt", (
        <div className="space-y-3">
          <p className="text-sm text-[var(--dim)]">
            Enhanced for <span className="text-sky-300">{enhanceView.guideLabel}</span>.
            Your original stays untouched unless you tap Use enhanced.
          </p>
          <div>
            <h3 className="text-sm font-semibold">Original</h3>
            <p className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[var(--surface2)] p-3 text-sm text-[var(--dim)]">
              {enhanceView.original}
            </p>
          </div>
          <div>
            <h3 className="text-sm font-semibold">Enhanced</h3>
            <textarea aria-label="Enhanced prompt" rows={7} className="mt-1"
              value={enhanceView.enhanced}
              onChange={(e) => setEnhanceView({ ...enhanceView, enhanced: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <button type="button" className="min-h-11 flex-1 rounded-xl border border-[var(--border)] py-3"
              onClick={() => setEnhanceView(null)}>Keep original</button>
            <button type="button" disabled={!enhanceView.enhanced.trim()}
              className="generate-btn flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl py-3 disabled:opacity-50"
              onClick={() => {
                patch({ prompt: enhanceView.enhanced });
                setEnhanceView(null);
                setNotice("Enhanced prompt in place. Your original was replaced only now, on your tap.");
              }}>
              <WandIcon size={18} /> Use enhanced
            </button>
          </div>
        </div>
      ), () => setEnhanceView(null))}

      {captionView && modal("Image caption", (
        <div className="space-y-3">
          <img src={captionView.previewUrl} alt={captionView.filename}
            className="max-h-56 w-full rounded-xl object-contain bg-[var(--surface2)]" />
          <p className="text-sm text-[var(--dim)]">
            Captioned as a prompt for <span className="text-sky-300">{captionView.guideLabel}</span>.
            Nothing changes unless you put it into the prompt.
          </p>
          <textarea aria-label="Image caption" rows={7}
            value={captionView.caption}
            onChange={(e) => setCaptionView({ ...captionView, caption: e.target.value })} />
          <div className="flex flex-wrap gap-2">
            <button type="button" className="min-h-11 flex-1 rounded-xl border border-[var(--border)] px-2 py-3"
              onClick={() => void copyWithFeedback("caption", captionView.caption)}>
              {copiedKey === "caption" ? "Copied" : "Copy caption"}
            </button>
            <button type="button" disabled={!captionView.caption.trim()}
              className="min-h-11 flex-1 rounded-xl border border-[var(--border)] px-2 py-3 disabled:opacity-50"
              onClick={() => {
                patch({ prompt: form.prompt.trim()
                  ? `${form.prompt.replace(/\s+$/, "")} ${captionView.caption.trim()}`
                  : captionView.caption.trim() });
                setCaptionView(null);
                setMobileTab("workspace");
                setNotice("Caption appended to your prompt.");
              }}>
              Append to prompt
            </button>
            <button type="button" disabled={!captionView.caption.trim()}
              className="generate-btn flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl px-2 py-3 disabled:opacity-50"
              onClick={() => {
                patch({ prompt: captionView.caption.trim() });
                setCaptionView(null);
                setMobileTab("workspace");
                setNotice("Caption is now your prompt.");
              }}>
              <CaptionIcon size={18} /> Use as prompt
            </button>
          </div>
        </div>
      ), () => setCaptionView(null))}

      {quoteJobs && modal("Confirm credits", (
        <div className="space-y-3">
          {quoteJobs.map((j) => (
            <div key={j.id} className="rounded-xl bg-[var(--surface2)] p-3 text-sm">
              <p className="font-medium">{j.toolLabel} · <TaBolt size={13} className="inline" /> {j.quoteCredits != null ? fmtCredits(j.quoteCredits) : "?"} credits</p>
              {quoteDetailText(j) && <p className="mt-1 text-[var(--dim)]">{quoteDetailText(j)}</p>}
              {j.prompt && <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-[var(--dim)]">{originalPromptOf(j.prompt, j.formJson)}</p>}
            </div>
          ))}
          <p className="text-sm">
            Total: <strong>{fmtCredits(quoteJobs.reduce((s, j) => s + (j.quoteCredits ?? 0), 0))} credits</strong>.
            Nothing is spent until you confirm. Any change to prompt, model, images or settings needs a new quote.
          </p>
          <div className="flex gap-2">
            <button type="button" className="flex-1 rounded-xl border border-[var(--border)] py-3"
              onClick={() => void cancelQuote()}>Cancel</button>
            <button type="button" disabled={!!busy} className="generate-btn flex flex-1 items-center justify-center gap-2 rounded-xl py-3"
              onClick={() => void confirmQuote()}>
              {busy ? <TaSpinner size={17} className="animate-spin" /> : <TaBolt size={17} />}
              Confirm & generate
            </button>
          </div>
        </div>
      ), () => void cancelQuote())}

      {lightbox && modal(lightbox.filename, (
        /* Desktop: big image on the left, details / prompt / parameters
           panel beside it — everything visible at once, no tabs, no
           scrolling past the image to find the info. The side panel
           scrolls internally only if a very long prompt overflows.
           Mobile: stacked, image first, as before. */
        <div className="space-y-3 lg:grid lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-5 lg:space-y-0">
          <div className="min-w-0 space-y-3">
            {lightbox.kind === "video"
              ? <video src={lightbox.url} poster={lightbox.previewUrl ?? undefined} className="w-full rounded-xl lg:max-h-[calc(92dvh-9rem)] lg:bg-black/40 lg:object-contain" controls autoPlay loop />
              : (
                <img src={lightbox.contentType === "image/gif" ? lightbox.url : previewSrc(lightbox)} alt={lightbox.prompt || lightbox.filename} className="w-full rounded-xl lg:max-h-[calc(92dvh-9rem)] lg:bg-black/40 lg:object-contain" onError={previewFallback(lightbox)} />
              )}
            {lightbox.previewUrl && lightbox.previewSizeBytes != null && (
              <p className="text-xs text-[var(--dim)]">
                WebP preview {fmtSize(lightbox.previewSizeBytes)} · original {fmtSize(lightbox.sizeBytes)} — Download gives the original file.
              </p>
            )}
            {importedMeta(lightbox) && (
              <p className="inline-block rounded-full bg-amber-500/20 px-2.5 py-1 text-xs font-medium text-amber-200">
                Imported history — earlier generation, not a new one
              </p>
            )}
          </div>
          <div className="min-w-0 space-y-3 lg:max-h-[calc(92dvh-7.5rem)] lg:overflow-y-auto lg:pr-1">
          {/* Prompt exactly as typed (not the normalized API version).
              Tap the text or the Copy button to copy it verbatim. */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Prompt</h3>
              {lightboxMeta?.prompt
                && copyButton(`prompt-${lightbox.id}`, "Copy prompt", lightboxMeta.prompt)}
            </div>
            {lightboxMeta?.prompt ? (
              <button type="button" aria-label="Prompt text — tap to copy"
                title="Tap to copy the prompt exactly as typed"
                className="mt-1 w-full rounded-xl bg-[var(--surface2)] p-3 text-left"
                onClick={() => void copyWithFeedback(`prompt-${lightbox.id}`, lightboxMeta.prompt)}>
                <span className="block whitespace-pre-wrap break-words text-sm">{lightboxMeta.prompt}</span>
                <span className="mt-2 block text-xs text-[var(--dim)]" role="status">
                  {copiedKey === `prompt-${lightbox.id}`
                    ? "Copied — exactly as typed."
                    : copiedKey === `error:prompt-${lightbox.id}`
                      ? "Copy failed — long-press the text to select it."
                      : "Tap to copy"}
                </span>
              </button>
            ) : (
              <p className="mt-1 rounded-xl bg-[var(--surface2)] p-3 text-sm text-[var(--dim)]">(no prompt recorded)</p>
            )}
          </div>
          {lightboxMeta && (lightboxMeta.negativeApplies || lightboxMeta.negative) && (
            <div>
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">Negative prompt</h3>
                {lightboxMeta.negative
                  && copyButton(`negative-${lightbox.id}`, "Copy negative prompt", lightboxMeta.negative)}
              </div>
              {lightboxMeta.negative ? (
                <button type="button" aria-label="Negative prompt text — tap to copy"
                  title="Tap to copy the negative prompt exactly as typed"
                  className="mt-1 w-full rounded-xl bg-[var(--surface2)] p-3 text-left"
                  onClick={() => void copyWithFeedback(`negative-${lightbox.id}`, lightboxMeta.negative)}>
                  <span className="block whitespace-pre-wrap break-words text-sm">{lightboxMeta.negative}</span>
                  <span className="mt-2 block text-xs text-[var(--dim)]" role="status">
                    {copiedKey === `negative-${lightbox.id}`
                      ? "Copied — exactly as typed."
                      : copiedKey === `error:negative-${lightbox.id}`
                        ? "Copy failed — long-press the text to select it."
                        : "Tap to copy"}
                  </span>
                </button>
              ) : (
                <p className="mt-1 rounded-xl bg-[var(--surface2)] p-3 text-sm text-[var(--dim)]">(none recorded)</p>
              )}
            </div>
          )}
          <div>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Generation data</h3>
              {copyButton(`metadata-${lightbox.id}`, "Copy full metadata",
                metadataText(lightbox, lightboxFolderName))}
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words rounded-xl bg-[var(--surface2)] p-3 text-xs leading-relaxed text-[var(--dim)]">
              {settingsText(lightbox, lightboxFolderName)}
            </p>
            {autoReadingId === lightbox.id && (
              <p className="mt-1 flex items-center gap-2 text-xs text-[var(--dim)]" role="status">
                <TaSpinner size={13} className="animate-spin" />
                Reading PNG metadata (some fields were not recorded)…
              </p>
            )}
            <p className="mt-1 text-xs text-[var(--dim)]" role="status">
              {copiedKey === `metadata-${lightbox.id}`
                ? "Copied — prompt, negative prompt and all generation data."
                : copiedKey === `error:metadata-${lightbox.id}`
                  ? "Copy failed — long-press the text to select it."
                  : "Copy includes the prompt and negative prompt exactly as typed."}
            </p>
          </div>
          {/* Desktop: actions pinned to the panel bottom, so Download /
              Remix stay visible even when a long prompt scrolls. */}
          <div className="grid grid-cols-2 gap-2 lg:sticky lg:bottom-0 lg:bg-[var(--surface)] lg:pb-1 lg:pt-2">
            {lightbox.kind === "image" && viewButton(lightbox,
              "flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-[var(--surface3)] px-2 py-2.5 text-sm font-medium",
              "View full screen")}
            {moderationHeld(lightbox) ? (
              <span className="flex min-h-11 items-center justify-center rounded-xl bg-[var(--surface3)] px-2 py-2.5 text-sm text-amber-300">
                {lightbox.moderationStatus === "BLOCKED" ? "Blocked — no download" : "Under review — no download yet"}
              </span>
            ) : (
              <button type="button" className="min-h-11 rounded-xl bg-[var(--surface3)] px-2 py-2.5 text-sm font-medium"
                onClick={() => void downloadOutput(lightbox)}><TaDownload size={15} className="mr-1 inline" />Download</button>
            )}
            <button type="button" className="min-h-11 rounded-xl bg-[var(--surface3)] px-2 py-2.5 text-sm font-medium"
              onClick={() => starMut.mutate({ ids: [lightbox.id], starred: !lightbox.starred })}>
              <TaStar size={15} className={`mr-1 inline ${lightbox.starred ? "text-amber-400" : ""}`} />
              {lightbox.starred ? "Unstar" : "Star"}</button>
            <button type="button" className="min-h-11 rounded-xl bg-[var(--surface3)] px-2 py-2.5 text-sm font-medium"
              onClick={() => setMoveIds([lightbox.id])}><Folder size={15} className="mr-1 inline" />Move to folder</button>
            <button type="button" aria-label={`Remix ${lightbox.filename}`}
              className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-2 py-2.5 text-sm font-semibold text-white hover:bg-sky-400 active:bg-sky-600"
              onClick={() => void remix(lightbox)}><TaRemix size={16} />Remix</button>
            {lightbox.kind === "image" && (
              <button type="button" className="min-h-11 rounded-xl bg-[var(--surface3)] px-2 py-2.5 text-sm font-medium"
                onClick={() => { addRefFromOutput(lightbox); setLightboxId(null); }}>
                Use as reference</button>
            )}
            {lightbox.kind === "image" && (
              <button type="button" disabled={!!metadataBusy}
                className="min-h-11 rounded-xl bg-[var(--surface3)] px-2 py-2.5 text-sm font-medium disabled:opacity-50"
                onClick={() => void readGalleryMetadata(lightbox)}>
                <FileSearch size={15} className="mr-1 inline" />Read metadata</button>
            )}
            {lightbox.kind === "image" && (
              <button type="button"
                className="min-h-11 rounded-xl bg-[var(--surface3)] px-2 py-2.5 text-sm font-medium"
                onClick={() => {
                  setPasteText("");
                  setMetadataView({
                    title: lightbox.filename, previewUrl: previewSrc(lightbox),
                    meta: pngMetaOf(lightbox), outputId: lightbox.id, pasteMode: true,
                  });
                }}>
                <ClipboardPaste size={15} className="mr-1 inline" />Paste generation data</button>
            )}
            <button type="button" className="min-h-11 rounded-xl bg-red-500/20 px-2 py-2.5 text-sm font-medium text-red-300"
              onClick={() => setDeleteIds([lightbox.id])}><Trash2 size={15} className="mr-1 inline" />Delete</button>
          </div>
          </div>
        </div>
      ), () => setLightboxId(null), true)}

      {listCardPopup}

      {viewerOutput && viewerOutput.kind === "image" && (
        <FullscreenImageViewer key={viewerOutput.id}
          src={viewerOutput.url}
          previewSrc={viewerOutput.previewUrl ?? undefined}
          filename={viewerOutput.filename}
          alt={viewerOutput.prompt || viewerOutput.filename}
          sizeLabel={fmtSize(viewerOutput.sizeBytes)}
          onClose={() => setViewerId(null)} />
      )}

      {metadataModal}

      {moveIds && modal(`Move ${moveIds.length} item(s) to folder`, (
        <div className="space-y-2">
          <button type="button" className="w-full rounded-xl bg-[var(--surface2)] px-3 py-2.5 text-left text-sm"
            onClick={() => { moveMut.mutate({ ids: moveIds, folderId: null }); setMoveIds(null); }}>
            Unfiled (no folder)</button>
          {(data?.folders ?? []).map((f) => (
            <button key={f.id} type="button" className="w-full rounded-xl bg-[var(--surface2)] px-3 py-2.5 text-left text-sm"
              onClick={() => { moveMut.mutate({ ids: moveIds, folderId: f.id }); setMoveIds(null); }}>
              <Folder size={14} className="mr-2 inline" />{f.name} · {f.count}</button>
          ))}
          <div className="flex gap-2 pt-1">
            <input {...FIELDS.createFolder.name} aria-label="New folder name" type="text" placeholder="Or create a folder…"
              value={newFolder} onChange={(e) => setNewFolder(e.target.value)} />
            <button type="button" className="shrink-0 rounded-xl bg-[var(--surface3)] px-3 text-sm"
              onClick={async () => {
                if (!newFolder.trim()) { setNotice("Type a folder name first."); return; }
                const r = await api.createFolder({ name: newFolder.trim() }).catch((e) => { fail(e); return null; });
                if (r) { moveMut.mutate({ ids: moveIds, folderId: r.id }); setNewFolder(""); setMoveIds(null); }
              }}>Create & move</button>
          </div>
        </div>
      ), () => setMoveIds(null))}

      {deleteIds && modal("Delete permanently?", (
        <div className="space-y-3">
          <p className="text-sm">
            {deleteIds.length} output(s) and their stored files will be deleted. This cannot be undone.
          </p>
          <div className="flex gap-2">
            <button type="button" className="flex-1 rounded-xl border border-[var(--border)] py-3"
              onClick={() => setDeleteIds(null)}>Keep</button>
            <button type="button" className="flex-1 rounded-xl bg-red-500 py-3 font-medium text-white"
              onClick={() => {
                deleteMut.mutate({ ids: deleteIds });
                setSelected(new Set()); setDeleteIds(null); setLightboxId(null);
              }}>Delete</button>
          </div>
        </div>
      ), () => setDeleteIds(null))}

      {recipeModal && modal("Save recipe", (
        <div className="space-y-3">
          <p className="text-sm text-[var(--dim)]">
            Saves the current model, checkpoint, LoRAs and settings (not the prompt's reference images).
          </p>
          <input {...FIELDS.saveRecipe.name} aria-label="Recipe name" type="text" placeholder="Recipe name"
            value={recipeName} onChange={(e) => setRecipeName(e.target.value)} />
          <button type="button" className="generate-btn w-full rounded-xl py-3"
            onClick={() => {
              if (!recipeName.trim()) { setNotice("Type a recipe name first."); return; }
              recipeMut.mutate({
                name: recipeName.trim(), toolName: tool.name,
                formJson: JSON.stringify({ toolName: tool.name, form, originalPrompt: form.prompt, originalNegative: form.negative }),
              });
              setRecipeName(""); setRecipeModal(false);
            }}>Save recipe</button>
        </div>
      ), () => setRecipeModal(false))}

      {refPicker && modal("Select from gallery", (
        <div>
          {(data?.outputs.filter((o) => o.kind === "image").length ?? 0) === 0 ? (
            <p className="text-sm text-[var(--dim)]">No generated images yet. Upload a file instead.</p>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              {data!.outputs.filter((o) => o.kind === "image").slice(0, 60).map((o) => (
                <button key={o.id} type="button" aria-label={`Use ${o.filename} as reference`}
                  onClick={() => addRefFromOutput(o)}>
                  <img src={previewSrc(o)} alt={o.prompt || o.filename} className="h-24 w-full rounded-xl object-cover" decoding="async" onError={previewFallback(o)} />
                </button>
              ))}
            </div>
          )}
        </div>
      ), () => setRefPicker(false))}
    </div>
  );
}
