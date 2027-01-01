// TensorArt tool catalog — all 37 live OpenAPI tools (33 verified via
// tool/list 2026-12-16; +2 Qwen-Image 2.1 Turbo tools from
// tensorart-skills commit d1922ef, REQ-252, 2026-12-17, verified live via
// tool/list; +1 community_image_edit from tensorart-skills commit
// 7f9c35c, REQ-273, 2026-12-29; +1 community_inpaint v1.3 REQ-288
// 2027-01-01 — tool/list re-verified live 2027-01-01: 37 tools on both
// TensorArt and TensorHub, community_inpaint present on both) with their
// real positional input shapes. Quote-required tools (community_*,
// image_edit_qwen_image_21[_turbo], MiniMax-H3 video) must be quoted and
// confirmed before running; preset tools (now 7 open preset image tools)
// run at their estimated cost.

export type Site = "tensor" | "tensorhub" | "tusi";
export const SITES: Record<Site, { label: string; short: string; base: string; prefix: string }> = {
  tensor: { label: "TensorArt", short: "TA", base: "https://openapi.tensor.art/openworks/v1", prefix: "ak_tensor_" },
  tensorhub: { label: "TensorHub", short: "TH", base: "https://api.tensorhub.art/openworks/v1", prefix: "ak_tensorhub_" },
  tusi: { label: "Tusi", short: "Tusi", base: "https://openapi.tusiart.cn/openworks/v1", prefix: "ak_tusi_" },
};
export const SITE_ORDER: Site[] = ["tensor", "tensorhub", "tusi"];
/** Longest-prefix-first, so ak_tensorhub_ never matches ak_tensor_. */
export function siteOfKeyPrefix(key: string): Site | null {
  const trimmed = key.trim();
  const byLength = [...SITE_ORDER].sort((a, b) => SITES[b].prefix.length - SITES[a].prefix.length);
  for (const site of byLength) {
    if (trimmed.startsWith(SITES[site].prefix)) return site;
  }
  return null;
}

export type Group = "Text2Img" | "Img2Img" | "Edit" | "Video" | "Utilities";
export type Variant =
  | "presetWH" // prompt + width/height (+count) + optional options
  | "community" // checkpoint ID + full options (+ source image for img2img, + mask for inpaint)
  | "qwenEdit" // 1-10 refs + resolution/steps/cfg/loras options
  | "smart" // simple API model: prompt + aspect + size (+ refs for smart_edit)
  | "refOnly" // single reference image, no prompt (utilities, three-view)
  | "extend" // ref + prompt + extend amounts
  | "wallpaper" // ref + ratio code -> video
  | "garment" // prompt + size + quality + refs
  | "videoSimple" // prompt + duration/ratio selects (+ optional first frame)
  | "h3"; // MiniMax-H3 video with options object

export interface ToolDef {
  name: string;
  label: string;
  group: Group;
  kind: "image" | "video";
  cost: number; // estimatedCost from tool/list
  quote: boolean;
  variant: Variant;
  blurb: string;
  refs?: { min: number; max: number; accept: string; label: string; media?: boolean };
  hasCount?: boolean; // count is a positional input (single job)
  options?: { sampler?: string[]; scheduler?: string[]; negative?: boolean; seed?: boolean; shift?: "model" | "moss" };
  selects?: { key: "duration" | "ratio" | "aspect" | "size"; label: string; values: string[]; def: string }[];
  defaults?: Partial<FormState>;
}

export interface LoraRow { modelId: string; name: string; weight: number; modelFileId?: string }
export interface EmbeddingRow { modelId: string; modelFileId?: string }
export interface HiresFixConfig {
  upscaler: string;
  scale: number;
  secondPassSteps: number;
  denoisingStrength: number;
}
export interface ADetailerPass {
  model: string;
  prompt?: string;
  negativePrompt?: string;
  confidence?: number;
  denoisingStrength?: number;
  steps?: number;
  cfgScale?: number;
  loras?: Array<{ modelId: string; weight: number }>;
}
export interface ControlNetEntry {
  inputImage: { url: string; mimeType: string };
  /** Attached reference slot to use as the control image (preferred);
      resolved to the uploaded ref at build time. Falls back to inputImage.url. */
  refIndex?: number;
  model: string;
  module: string;
  weight: number;
  guidanceStart: number;
  guidanceEnd: number;
  controlMode: string;
  pixelPerfect: boolean;
}
export interface RefFile {
  id: string;
  filename: string;
  contentType: string;
  previewUrl: string;
  dataBase64?: string;
  sourceOutputId?: number;
  sourceUrl?: string;
  durationSeconds?: number;
}

export interface FormState {
  prompt: string;
  negative: string;
  checkpointId: string;
  checkpointName: string;
  checkpointModelFileId: string; // For multi-file checkpoints
  width: number;
  height: number;
  // Last non-preset size, so tapping Custom restores it after a preset.
  // Optional for recipes/configs saved before this field existed.
  customWidth?: number;
  customHeight?: number;
  count: number;
  steps: number;
  cfg: number;
  sampler: string;
  scheduler: string;
  seed: string;
  shift: number;
  denoise: number;
  loras: LoraRow[];
  resolution: string; // qwen edit 1MP/2MP/4MP, H3 480p/768p/1080p
  aspect: string;
  size: string; // smart models 1K/2K/4K
  duration: string;
  ratio: string;
  mode: string; // H3 NORMAL/FAST/PIKA_FLEX
  extendLeft: string;
  extendTop: string;
  extendRight: string;
  extendBottom: string;
  feather: string;
  garmentSize: string;
  garmentQuality: string;
  maskBlur: number; // Inpaint mask blur (stored separately, not in shift for clarity)
  // Advanced community controls (v1.3)
  clipSkip: number;
  sdVae: string;
  embeddings: EmbeddingRow[];
  hiresFix: HiresFixConfig | null;
  adetailer: ADetailerPass[];
  controlnets: ControlNetEntry[];
}

export const DEFAULT_FORM: FormState = {
  prompt: "",
  negative: "",
  checkpointId: "",
  checkpointName: "",
  checkpointModelFileId: "",
  width: 1024,
  height: 1024,
  count: 1,
  steps: 8,
  cfg: 1,
  sampler: "euler",
  scheduler: "simple",
  seed: "",
  shift: 1,
  denoise: 0.75,
  loras: [],
  resolution: "768p",
  aspect: "16:9",
  size: "1K",
  duration: "5",
  ratio: "9:16-921600",
  mode: "NORMAL",
  extendLeft: "256",
  extendTop: "0",
  extendRight: "256",
  extendBottom: "0",
  feather: "32",
  garmentSize: "1024x1024",
  garmentQuality: "standard",
  maskBlur: 4,
  // Advanced community controls (v1.3)
  clipSkip: 1,
  sdVae: "",
  embeddings: [],
  hiresFix: null,
  adetailer: [],
  controlnets: [],
};


const DIT_SAMPLERS = ["euler", "euler_ancestral", "heun", "heunpp2", "dpm_2", "dpm_2_ancestral", "lms", "dpm_fast", "dpm_adaptive", "dpmpp_2s_ancestral", "dpmpp_sde_gpu", "dpmpp_2m", "dpmpp_2m_sde_gpu", "dpmpp_3m_sde_gpu", "ddpm", "lcm", "restart", "ddim", "uni_pc", "uni_pc_bh2", "res_multistep", "er_sde"];
const UNET_SAMPLERS = [...DIT_SAMPLERS.slice(0, 17), "euler_dy", "euler_smea_dy", ...DIT_SAMPLERS.slice(17)];
const SCHEDULERS = ["normal", "karras", "sgm_uniform", "exponential", "simple", "ddim_uniform", "beta", "linear_quadratic"];
const MOSS_SAMPLERS = ["er_sde", "euler", "heun", "heunpp2", "exp_heun_2_x0", "dpmpp_sde", "dpmpp_2m_sde"];
const MOSS_SCHEDULERS = ["simple", "sgm_uniform", "beta", "normal", "linear_quadratic"];
export const COMMUNITY_SAMPLERS = UNET_SAMPLERS;
export const COMMUNITY_SCHEDULERS = SCHEDULERS;
// Qwen-Image 2.1 (incl. Turbo) edit: 22 DiT samplers, 8 schedulers.
export const QWEN_SAMPLERS = DIT_SAMPLERS;
export const QWEN_SCHEDULERS = SCHEDULERS;

const IMG_ACCEPT = "image/png,image/jpeg,image/webp";
const SMART_ASPECTS = ["auto", "21:9", "16:9", "4:3", "3:2", "1:1", "9:16", "3:4", "2:3", "5:4", "4:5"];

export const TOOLS: ToolDef[] = [
  // ---- Text2Img ----
  { name: "community_text2image", label: "Community Checkpoint", group: "Text2Img", kind: "image", cost: 1.0, quote: true, variant: "community",
    blurb: "Any published checkpoint by version ID — SD 1.5, SDXL, Illustrious, Pony, KREA_2, FLUX, Qwen-Image-2.1, MOSS, Z-Image, Anima. Full control + LoRAs." },
  { name: "text2image_krea_2", label: "Krea 2 / Turbo", group: "Text2Img", kind: "image", cost: 0.8, quote: false, variant: "presetWH",
    blurb: "Official Krea-2 Turbo preset, 8 steps, CFG 1.",
    options: { sampler: DIT_SAMPLERS, scheduler: SCHEDULERS, negative: true, seed: true, shift: "model" },
    defaults: { sampler: "euler", scheduler: "simple", width: 768, height: 1152 } },
  { name: "text2image_qwen_image_21", label: "Qwen-Image 2.1", group: "Text2Img", kind: "image", cost: 2.0, quote: false, variant: "presetWH",
    blurb: "Qwen-Image-2.1 preset, 25 steps, CFG 1. Negative prompt not supported at CFG 1.",
    options: { sampler: DIT_SAMPLERS, scheduler: SCHEDULERS, seed: true },
    defaults: { sampler: "euler", scheduler: "simple", width: 1024, height: 1024 } },
  { name: "text2image_qwen_image_21_turbo", label: "Qwen-Image 2.1 Turbo", group: "Text2Img", kind: "image", cost: 0.8, quote: false, variant: "presetWH",
    blurb: "Fast 8-step Qwen-Image 2.1 Turbo (int8), CFG 1. Negative prompt not supported at CFG 1. Size 32–2048 per side, multiple of 32, max area 4,194,304 px.",
    options: { sampler: DIT_SAMPLERS, scheduler: SCHEDULERS, seed: true },
    defaults: { sampler: "dpmpp_sde_gpu", scheduler: "linear_quadratic", width: 1024, height: 1024, steps: 8, cfg: 1 } },
  { name: "text2image_moss_image_sft", label: "MOSS-Image-SFT", group: "Text2Img", kind: "image", cost: 2.5, quote: false, variant: "presetWH",
    blurb: "MOSS-Image-SFT preset, 25 steps, CFG 2.5.",
    options: { sampler: MOSS_SAMPLERS, scheduler: MOSS_SCHEDULERS, negative: true, seed: true, shift: "moss" },
    defaults: { sampler: "er_sde", scheduler: "simple", width: 1024, height: 1024, shift: 5 } },
  { name: "text2image_minimax_h3_image", label: "MiniMax-H3 Image", group: "Text2Img", kind: "image", cost: 7.0, quote: false, variant: "presetWH",
    blurb: "MiniMax-H3 image model, locked euler/simple sampling.",
    defaults: { width: 1024, height: 1024 } },
  { name: "photoreal_studio_z_image", label: "Photoreal Studio · Z-Image", group: "Text2Img", kind: "image", cost: 0.36, quote: false, variant: "presetWH", hasCount: true,
    blurb: "Z-Image-Turbo photoreal preset. Cheapest option.",
    options: { sampler: DIT_SAMPLERS, scheduler: SCHEDULERS, negative: true, seed: true },
    defaults: { sampler: "dpmpp_2m", scheduler: "sgm_uniform", width: 768, height: 1152 } },
  { name: "anime_lab_wai_illustrious", label: "Anime Lab · WAI Illustrious", group: "Text2Img", kind: "image", cost: 1.33, quote: false, variant: "presetWH", hasCount: true,
    blurb: "Illustrious anime preset.",
    options: { sampler: UNET_SAMPLERS, scheduler: SCHEDULERS, negative: true, seed: true },
    defaults: { sampler: "euler_ancestral", scheduler: "normal", width: 832, height: 1216 } },
  { name: "oc_character_illustration", label: "OC Character Illustration", group: "Text2Img", kind: "image", cost: 1.0, quote: false, variant: "presetWH", hasCount: true,
    blurb: "Illustrious semi-realistic character preset.",
    options: { sampler: UNET_SAMPLERS, scheduler: SCHEDULERS, negative: true, seed: true },
    defaults: { sampler: "dpmpp_2s_ancestral", scheduler: "karras", width: 832, height: 1216 } },
  { name: "strong_text2image_nano_banana2", label: "Nano Banana 2", group: "Text2Img", kind: "image", cost: 54.2, quote: false, variant: "smart",
    blurb: "Simple API model — prompt, size, aspect. No settings panel.",
    selects: [
      { key: "size", label: "Size", values: ["1K", "2K", "4K"], def: "1K" },
      { key: "aspect", label: "Aspect", values: SMART_ASPECTS, def: "auto" },
    ], defaults: { aspect: "auto", size: "1K" } },
  { name: "strong_text2image_wan27", label: "Wan 2.7 Image", group: "Text2Img", kind: "image", cost: 11.0, quote: false, variant: "smart",
    blurb: "Simple API model — prompt, size, aspect.",
    selects: [
      { key: "size", label: "Size", values: ["1K", "2K"], def: "1K" },
      { key: "aspect", label: "Aspect", values: [...SMART_ASPECTS, "Keep"], def: "auto" },
    ], defaults: { aspect: "auto", size: "1K" } },

  // ---- Img2Img ----
  { name: "community_img2img", label: "Community Checkpoint Img2Img", group: "Img2Img", kind: "image", cost: 1.0, quote: true, variant: "community",
    blurb: "Restyle a source image with any published checkpoint + LoRAs. Qwen-Image-2.1 checkpoints are rejected here — use Edit.",
    refs: { min: 1, max: 1, accept: IMG_ACCEPT, label: "Source image" },
    defaults: { width: 768, height: 1344, steps: 10, denoise: 0.65 } },
  { name: "community_inpaint", label: "Community Checkpoint Inpaint", group: "Img2Img", kind: "image", cost: 1.0, quote: true, variant: "community",
    blurb: "Mask-guided inpainting with published checkpoints (UNet, FLUX.1, KREA_2, MOSS-Image, Qwen-Image-2.1). FLUX.2/FLUX.3/MiniMax-H3 explicitly rejected.",
    refs: { min: 2, max: 2, accept: IMG_ACCEPT, label: "Source + Mask" },
    defaults: { width: 768, height: 1344, steps: 10, denoise: 0.75 } },

  // ---- Edit ----
  { name: "community_image_edit", label: "Community Checkpoint Edit", group: "Edit", kind: "image", cost: 1.0, quote: true, variant: "community",
    blurb: "Instruction editing: Qwen-Image-2.1 (1–10 images), FLUX.3-Image-Klein Distilled/Base (1–10 images), FLUX.2 Klein 4B/9B Distilled/Base (1–3 unique images, fixed denoise=1; Distilled: 4 steps/CFG 1/no negative; Base: 20 steps/CFG 3.5). Resolution 1MP/2MP/4MP or explicit width/height. On FLUX.2 Klein, explicit non-auto aspectRatio allowed; on Qwen/FLUX.3, auto + resolution preserves Image 1 aspect.",
    refs: { min: 1, max: 10, accept: IMG_ACCEPT, label: "Reference images" },
    defaults: { steps: 25, cfg: 1, sampler: "euler", scheduler: "simple", resolution: "1MP" } },
  { name: "image_edit_qwen_image_21", label: "Qwen-Image 2.1 Edit", group: "Edit", kind: "image", cost: 3.0, quote: true, variant: "qwenEdit",
    blurb: "Instruction editing with 1–10 reference images. Refer to them as <image1>, <image2>… Output keeps the first image's aspect ratio.",
    refs: { min: 1, max: 10, accept: IMG_ACCEPT, label: "Reference images" },
    defaults: { steps: 25, cfg: 1, sampler: "euler", scheduler: "simple", resolution: "1MP" } },
  { name: "image_edit_qwen_image_21_turbo", label: "Qwen-Image 2.1 Turbo Edit", group: "Edit", kind: "image", cost: 1.2, quote: true, variant: "qwenEdit",
    blurb: "Fast 8-step multi-image editing, Qwen-Image 2.1 Turbo (int8). 1–10 ordered images — refer to them as <image1>, <image2>… Output keeps Image 1's aspect ratio (EXIF-corrected), snapped to a 32px grid. Quote confirms exact credits and canvas size.",
    refs: { min: 1, max: 10, accept: IMG_ACCEPT, label: "Reference images" },
    defaults: { steps: 8, cfg: 1, sampler: "dpmpp_sde_gpu", scheduler: "linear_quadratic", resolution: "1MP" } },
  { name: "smart_edit_nano_banana2", label: "Nano Banana 2 Edit", group: "Edit", kind: "image", cost: 54.2, quote: false, variant: "smart",
    blurb: "Simple API edit — image slot, prompt, size.",
    refs: { min: 1, max: 10, accept: IMG_ACCEPT, label: "Source images" },
    selects: [
      { key: "aspect", label: "Aspect", values: SMART_ASPECTS, def: "auto" },
      { key: "size", label: "Size", values: ["1K", "2K", "4K"], def: "1K" },
    ], defaults: { aspect: "auto", size: "1K" } },
  { name: "smart_edit_wan27", label: "Wan 2.7 Edit", group: "Edit", kind: "image", cost: 11.0, quote: false, variant: "smart",
    blurb: "Simple API edit — image slot, prompt, size.",
    refs: { min: 1, max: 10, accept: IMG_ACCEPT, label: "Source images" },
    selects: [
      { key: "aspect", label: "Aspect", values: ["Keep", ...SMART_ASPECTS.filter((a) => a !== "auto")], def: "Keep" },
      { key: "size", label: "Size", values: ["1K", "2K"], def: "1K" },
    ], defaults: { aspect: "Keep", size: "1K" } },
  { name: "smart_edit_wan27_pro", label: "Wan 2.7 Edit Pro", group: "Edit", kind: "image", cost: 28.0, quote: false, variant: "smart",
    blurb: "Simple API edit, pro tier — image slot, prompt, size.",
    refs: { min: 1, max: 10, accept: IMG_ACCEPT, label: "Source images" },
    selects: [
      { key: "aspect", label: "Aspect", values: ["Keep", ...SMART_ASPECTS.filter((a) => a !== "auto")], def: "Keep" },
      { key: "size", label: "Size", values: ["1K", "2K"], def: "1K" },
    ], defaults: { aspect: "Keep", size: "1K" } },
  { name: "three_view_flux_kontext", label: "Three-View · FLUX Kontext", group: "Edit", kind: "image", cost: 4.0, quote: false, variant: "refOnly",
    blurb: "Character three-view sheet from one image.",
    refs: { min: 1, max: 1, accept: IMG_ACCEPT, label: "Character image" } },
  { name: "oc_garment_template", label: "OC Garment Template", group: "Edit", kind: "image", cost: 2.5, quote: false, variant: "garment",
    blurb: "Garment template from reference images.",
    refs: { min: 1, max: 10, accept: IMG_ACCEPT, label: "Garment images" } },

  // ---- Video ----
  { name: "reference2video_minimax_h3", label: "MiniMax-H3 Reference to Video", group: "Video", kind: "video", cost: 20.0, quote: true, variant: "h3",
    blurb: "Reference images/video/audio drive the clip. Tag them <Picture 1>, <Video 1>, <Audio 1> in the prompt.",
    refs: { min: 1, max: 12, accept: `${IMG_ACCEPT},video/mp4,video/quicktime,audio/mpeg,audio/wav`, label: "Reference media", media: true },
    defaults: { resolution: "768p", aspect: "16:9", duration: "5", steps: 15, mode: "NORMAL", sampler: "res_multistep", scheduler: "simple" } },
  { name: "image2video_minimax_h3", label: "MiniMax-H3 Image to Video", group: "Video", kind: "video", cost: 20.0, quote: true, variant: "h3",
    blurb: "First frame, last frame, or both — H3 animates between them.",
    refs: { min: 1, max: 2, accept: IMG_ACCEPT, label: "First / last frame" },
    defaults: { resolution: "768p", aspect: "16:9", duration: "5", steps: 15, mode: "NORMAL", sampler: "res_multistep", scheduler: "simple" } },
  { name: "text2video_minimax_h3", label: "MiniMax-H3 Text to Video", group: "Video", kind: "video", cost: 20.0, quote: true, variant: "h3",
    blurb: "Text-to-video, 4–15s, 480p / 768p / 1080p, 24 fps.",
    defaults: { resolution: "768p", aspect: "16:9", duration: "5", steps: 15, mode: "NORMAL", sampler: "res_multistep", scheduler: "simple" } },
  { name: "text2video_wan22", label: "Wan 2.2 Text to Video", group: "Video", kind: "video", cost: 18.32, quote: false, variant: "videoSimple",
    blurb: "720p, 3–5 seconds.",
    selects: [
      { key: "duration", label: "Duration", values: ["3", "4", "5"], def: "5" },
      { key: "ratio", label: "Ratio · 720p", values: ["9:16-921600", "1:1-921600", "16:9-921600"], def: "9:16-921600" },
    ] },
  { name: "image2video_wan22", label: "Wan 2.2 Image to Video", group: "Video", kind: "video", cost: 18.32, quote: false, variant: "videoSimple",
    blurb: "Animate a first frame, 3–8 seconds.",
    refs: { min: 1, max: 1, accept: IMG_ACCEPT, label: "First frame" },
    selects: [{ key: "duration", label: "Duration", values: ["3", "4", "5", "6", "7", "8"], def: "5" }] },
  { name: "text2video_wan27", label: "Wan 2.7 Text to Video", group: "Video", kind: "video", cost: 193.0, quote: false, variant: "videoSimple",
    blurb: "720p / 1080p, 2–15 seconds. Expensive — check the cost before generating.",
    selects: [
      { key: "aspect", label: "Aspect", values: ["16:9", "4:3", "1:1", "9:16", "3:4"], def: "9:16" },
      { key: "size", label: "Size", values: ["720P", "1080P"], def: "720P" },
      { key: "duration", label: "Duration (s)", values: ["2", "3", "4", "5", "6", "7", "8", "9", "10", "12", "15"], def: "5" },
    ], defaults: { aspect: "9:16", size: "720P" } },
  { name: "image2video_wan27", label: "Wan 2.7 Image to Video", group: "Video", kind: "video", cost: 193.0, quote: false, variant: "videoSimple",
    blurb: "720p / 1080p, 2–15 seconds. Expensive — check the cost before generating.",
    refs: { min: 1, max: 10, accept: IMG_ACCEPT, label: "Source images" },
    selects: [
      { key: "size", label: "Size", values: ["720P", "1080P"], def: "720P" },
      { key: "duration", label: "Duration (s)", values: ["2", "3", "4", "5", "6", "7", "8", "9", "10", "12", "15"], def: "5" },
    ], defaults: { size: "720P" } },
  { name: "image2video_wan25", label: "Wan 2.5 Image to Video", group: "Video", kind: "video", cost: 193.0, quote: false, variant: "videoSimple",
    blurb: "5 or 10 seconds. Expensive — check the cost before generating.",
    refs: { min: 1, max: 1, accept: IMG_ACCEPT, label: "First frame" },
    selects: [{ key: "duration", label: "Duration", values: ["5", "10"], def: "5" }] },
  { name: "text2video_ltx23", label: "LTX 2.3 Text to Video", group: "Video", kind: "video", cost: 15.0, quote: false, variant: "videoSimple",
    blurb: "480p / 720p, 3–10 seconds.",
    selects: [
      { key: "ratio", label: "Ratio · resolution", values: ["9:16-921600", "16:9-921600", "1:1-921600", "9:16-399360", "16:9-399360", "1:1-399360"], def: "9:16-921600" },
      { key: "duration", label: "Duration", values: ["3", "4", "5", "6", "7", "8", "9", "10"], def: "5" },
    ] },
  { name: "image2video_ltx23", label: "LTX 2.3 Image to Video", group: "Video", kind: "video", cost: 15.0, quote: false, variant: "videoSimple",
    blurb: "480p / 720p, 3–10 seconds, or keep the source ratio.",
    refs: { min: 1, max: 1, accept: IMG_ACCEPT, label: "First frame" },
    selects: [
      { key: "ratio", label: "Ratio · resolution", values: ["keep-921600", "9:16-921600", "16:9-921600", "1:1-921600", "keep-399360", "9:16-399360", "16:9-399360", "1:1-399360"], def: "keep-921600" },
      { key: "duration", label: "Duration", values: ["3", "4", "5", "6", "7", "8", "9", "10"], def: "5" },
    ], defaults: { ratio: "keep-921600" } },

  // ---- Utilities ----
  { name: "background_remover", label: "Background Remover", group: "Utilities", kind: "image", cost: 0.9, quote: false, variant: "refOnly",
    blurb: "Returns a mask plus the cut-out subject PNG.",
    refs: { min: 1, max: 1, accept: IMG_ACCEPT, label: "Source image" } },
  { name: "image_upscaler", label: "Image Upscaler", group: "Utilities", kind: "image", cost: 7.6, quote: false, variant: "refOnly",
    blurb: "Upscale one image.",
    refs: { min: 1, max: 1, accept: IMG_ACCEPT, label: "Source image" } },
  { name: "extend_image_sd15", label: "Extend Image · SD1.5", group: "Utilities", kind: "image", cost: 1.7, quote: false, variant: "extend",
    blurb: "Outpaint by pixels on each side.",
    refs: { min: 1, max: 1, accept: IMG_ACCEPT, label: "Source image" } },
  { name: "live_wallpaper", label: "Live Wallpaper", group: "Utilities", kind: "video", cost: 27.45, quote: false, variant: "wallpaper",
    blurb: "Turn a still into a looping wallpaper video.",
    refs: { min: 1, max: 1, accept: IMG_ACCEPT, label: "Source image" },
    selects: [{ key: "ratio", label: "Ratio", values: ["1", "2", "3"], def: "1" }] },
  { name: "old_photo_restore", label: "Old Photo Restore", group: "Utilities", kind: "image", cost: 4.5, quote: false, variant: "refOnly",
    blurb: "Restore an old or damaged photo.",
    refs: { min: 1, max: 1, accept: IMG_ACCEPT, label: "Source image" } },
  { name: "watermark_remove", label: "Watermark Remove", group: "Utilities", kind: "image", cost: 2.0, quote: false, variant: "refOnly",
    blurb: "Returns a before/after comparison plus the cleaned result.",
    refs: { min: 1, max: 1, accept: IMG_ACCEPT, label: "Source image" } },
];

export const GROUPS: Group[] = ["Text2Img", "Img2Img", "Edit", "Video", "Utilities"];
// Image tools accept up to 6 LoRAs, video up to 3. Non-Pro accounts have an
// API entitlement of 3: quoting 4-6 image LoRAs may be rejected with
// "LoRA and ControlNet count N exceeds entitlement limit 3" — surface that
// error plainly and let the user drop to 3. Never silently cap the slots.
export const MAX_LORAS_IMAGE = 6;
export const MAX_LORAS_VIDEO = 3;


/**
 * MiniMax-H3 steps (tensorart-generate skill + live tool/list schema):
 * NORMAL 480p/768p is adjustable 1-25, default 15. Every other mode is
 * fixed: FAST reference2video = 4, FAST text/image2video = 8,
 * PIKA_FLEX = 6, 1080p = 10 (1080p cannot combine with FAST/PIKA_FLEX).
 * Wan 2.2/2.5/2.7, LTX 2.3 and live_wallpaper expose no steps input at
 * all in the live tool list — sampling is fixed by those models.
 */
export const H3_SAMPLERS = ["res_multistep", "euler", "dpmpp_2m", "deis", "euler_ancestral"];
export const H3_SCHEDULERS = ["simple", "sgm_uniform", "beta", "normal"];
export const COMMUNITY_ASPECTS = ["auto", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];
export const H3_STEPS_DEFAULT = 15;
export const H3_STEPS_MIN = 1;
export const H3_STEPS_MAX = 25;

export function h3StepsAdjustable(form: FormState): boolean {
  return form.mode === "NORMAL" && form.resolution !== "1080p";
}

/** Effective steps the API will run for this H3 tool/mode/resolution. */
export function h3EffectiveSteps(toolName: string, form: FormState): number {
  if (form.resolution === "1080p") return 10;
  if (form.mode === "PIKA_FLEX") return 6;
  if (form.mode === "FAST") return toolName === "reference2video_minimax_h3" ? 4 : 8;
  return Math.min(H3_STEPS_MAX, Math.max(H3_STEPS_MIN, Math.round(form.steps) || H3_STEPS_DEFAULT));
}

export function h3FixedStepsNote(toolName: string, form: FormState): string {
  if (form.resolution === "1080p") return "fixed at 1080p";
  if (form.mode === "PIKA_FLEX") return "fixed in PIKA_FLEX";
  if (form.mode === "FAST") {
    return toolName === "reference2video_minimax_h3"
      ? "fixed in FAST Reference to Video" : "fixed in FAST";
  }
  return "";
}

/** Bring an H3 form back to a combination the API accepts. */
export function normalizeH3Form(form: FormState): FormState {
  const next = { ...form };
  if (!["NORMAL", "FAST", "PIKA_FLEX"].includes(next.mode)) next.mode = "NORMAL";
  if (!["480p", "768p", "1080p"].includes(next.resolution)) next.resolution = "768p";
  if (next.resolution === "1080p") next.mode = "NORMAL";
  next.steps = Math.min(H3_STEPS_MAX, Math.max(H3_STEPS_MIN,
    Number.isFinite(next.steps) ? Math.round(next.steps) : H3_STEPS_DEFAULT));
  if (next.mode === "PIKA_FLEX" && Number(next.duration) < 5) next.duration = "5";
  return next;
}

type Input = { type: string; value: unknown };
const S = (value: string): Input => ({ type: "STRING", value });
const I = (value: number): Input => ({ type: "INTEGER", value });
const O = (value: unknown): Input => ({ type: "OBJECT", value });
const A = (value: unknown): Input => ({ type: "ARRAY", value });
const F = (idx: number): Input => ({ type: "FILE", value: { __input: idx, shape: "url" } });
const refObj = (idx: number) => ({ __input: idx, shape: "object" });

function cleanLoras(form: FormState, max: number) {
  return form.loras
    .filter((l) => /^\d+$/.test(l.modelId.trim()))
    .slice(0, max)
    .map((l) => {
      const row: { modelId: string; weight: number; modelFileId?: string } =
        { modelId: l.modelId.trim(), weight: l.weight };
      if (l.modelFileId && /^\d+$/.test(l.modelFileId.trim())) row.modelFileId = l.modelFileId.trim();
      return row;
    });
}

function seedValue(form: FormState): number {
  const n = Number(form.seed);
  return form.seed.trim() !== "" && Number.isInteger(n) && n >= 0 ? n : -1;
}

/** Build positional inputs for one job. Throws Error with a user-facing message. */
export function buildInputs(tool: ToolDef, form: FormState, refs: RefFile[]): Input[] {
  const prompt = form.prompt.trim();
  const needPrompt = !["refOnly", "wallpaper"].includes(tool.variant);
  if (needPrompt && !prompt) throw new Error("Write a prompt first.");
  if (tool.refs && refs.length < tool.refs.min) {
    throw new Error(`Add ${tool.refs.min === 1 ? "a" : tool.refs.min} ${tool.refs.label.toLowerCase()} first.`);
  }

  switch (tool.variant) {
    case "presetWH": {
      if (tool.name === "text2image_qwen_image_21_turbo") {
        const { width, height } = form;
        if (!Number.isInteger(width) || !Number.isInteger(height)
          || width < 32 || width > 2048 || height < 32 || height > 2048
          || width % 32 !== 0 || height % 32 !== 0) {
          throw new Error("Qwen-Image 2.1 Turbo size must be 32–2048 per side and a multiple of 32 — adjust Width/Height in Settings.");
        }
        if (width * height > 4194304) {
          throw new Error("Qwen-Image 2.1 Turbo max area is 4,194,304 px (e.g. 2048×2048) — reduce Width or Height.");
        }
      }
      const inputs: Input[] = [S(prompt), I(form.width), I(form.height)];
      if (tool.hasCount) inputs.push(I(form.count));
      if (tool.options) {
        const opts: Record<string, unknown> = {};
        // A sampler/scheduler carried over from another tool may not be in
        // this tool's enum — fall back to the tool default, never send it.
        if (tool.options.sampler) opts.sampler = tool.options.sampler.includes(form.sampler)
          ? form.sampler : (tool.defaults?.sampler ?? tool.options.sampler[0]);
        if (tool.options.scheduler) opts.scheduler = tool.options.scheduler.includes(form.scheduler)
          ? form.scheduler : (tool.defaults?.scheduler ?? tool.options.scheduler[0]);
        if (tool.options.negative && form.negative.trim()) opts.negativePrompt = form.negative.trim();
        if (tool.options.seed) opts.seed = seedValue(form);
        if (tool.options.shift === "model") opts.modelSamplingShift = form.shift;
        if (tool.options.shift === "moss") opts.mossSamplingShift = form.shift;
        inputs.push(O(opts));
      }
      return inputs;
    }
    case "community": {
      if (!/^\d{10,}$/.test(form.checkpointId.trim())) {
        throw new Error("Checkpoint ID must be the 64-bit model version ID (digits only).");
      }
      if (tool.name === "community_image_edit") {
        // IMAGE_EDIT: 1–10 ordered images, resolution budget instead of
        // width/height, no denoising strength, no sampling shift, no
        // negative prompt (Qwen-Image-2.1 / FLUX.3-Image-Klein Distilled
        // reject it at CFG 1). FLUX.3-Image-Klein locks euler/simple —
        // enforced by the quote, not silently rewritten here.
        // FLUX.2 Klein: 1–3 unique images, fixed denoise=1
        if (refs.length > 10) throw new Error("Community Checkpoint Edit takes at most 10 images — remove some references.");
        const editOpts: Record<string, unknown> = {
          steps: Math.min(60, Math.max(1, Math.round(form.steps) || 25)),
          cfgScale: form.cfg,
          sampler: form.sampler, scheduler: form.scheduler, seed: seedValue(form),
        };
        
        // aspectRatio or resolution budget
        if (form.aspect && form.aspect !== "auto") {
          editOpts.aspectRatio = form.aspect;
        } else if (["1MP", "2MP", "4MP"].includes(form.resolution)) {
          editOpts.resolution = form.resolution;
        } else {
          editOpts.resolution = "1MP";
        }
        
        // count: 1-4 where supported
        editOpts.count = Math.max(1, Math.min(4, Math.round(form.count) || 1));
        
        const editLoras = cleanLoras(form, MAX_LORAS_IMAGE)
          .map((l) => ({ ...l, weight: Math.min(2, Math.max(-2, l.weight)) }));
        if (editLoras.length) editOpts.loras = editLoras;
        if (form.checkpointModelFileId && /^\d+$/.test(form.checkpointModelFileId.trim())) {
          editOpts.checkpointModelFileId = form.checkpointModelFileId.trim();
        }
        return [S(prompt), S(form.checkpointId.trim()), A(refs.map((_, i) => refObj(i))), O(editOpts)];
      }
      if (tool.name === "community_inpaint") {
        // IMAGE_TO_INPAINT / Qwen-Image-2.1 masked IMAGE_EDIT: source +
        // mask, denoisingStrength 0.1-1.0 default 0.75, maskBlur 1-64
        // default 4 (0-64 MOSS-Image only, rejected on Qwen-Image-2.1).
        // Supported families: UNet, FLUX.1, KREA_2, MOSS-Image,
        // Qwen-Image-2.1 (routed via masked IMAGE_EDIT). FLUX.2,
        // FLUX.3-Image-Klein, MiniMax-H3-Image explicitly rejected.
        if (refs.length !== 2) throw new Error("Community Inpaint requires exactly 2 images: source image + mask image.");
        
        // Validate denoisingStrength - no silent clamping
        const denoise = form.denoise;
        if (denoise < 0.1 || denoise > 1.0) {
          throw new Error(`Denoising strength must be 0.1–1.0 (got ${denoise})`);
        }
        
        // Validate maskBlur - use dedicated maskBlur field
        const maskBlur = Math.round(form.maskBlur);
        // maskBlur 0 is only allowed on MOSS-Image; validation happens at quote time
        // for checkpoint family. For now, reject clearly invalid values.
        if (maskBlur < 0 || maskBlur > 64) {
          throw new Error(`Mask blur must be 0–64 (got ${maskBlur}). Note: maskBlur=0 is only allowed on MOSS-Image checkpoints.`);
        }
        
        const inpaintOpts: Record<string, unknown> = {
          steps: form.steps, cfgScale: form.cfg,
          sampler: form.sampler, scheduler: form.scheduler, seed: seedValue(form),
          denoisingStrength: denoise,
          maskBlur: maskBlur,
        };
        // aspectRatio: "auto" keeps explicit width/height; a set ratio
        // replaces them (mutually exclusive, per upstream v1.3).
        if (form.aspect && form.aspect !== "auto") {
          inpaintOpts.aspectRatio = form.aspect;
        } else {
          inpaintOpts.width = form.width;
          inpaintOpts.height = form.height;
        }
        if (form.negative.trim()) inpaintOpts.negativePrompt = form.negative.trim();
        const inpaintLoras = cleanLoras(form, MAX_LORAS_IMAGE);
        if (inpaintLoras.length) inpaintOpts.loras = inpaintLoras;
        if (form.checkpointModelFileId && /^\d+$/.test(form.checkpointModelFileId.trim())) {
          inpaintOpts.checkpointModelFileId = form.checkpointModelFileId.trim();
        }
        return [S(prompt), S(form.checkpointId.trim()), O(refObj(0)), O(refObj(1)), O(inpaintOpts)];
      }
      
      // General T2I/I2I with aspectRatio and count
      const opts: Record<string, unknown> = {
        steps: form.steps, cfgScale: form.cfg,
        sampler: form.sampler, scheduler: form.scheduler, seed: seedValue(form),
        modelSamplingShift: form.shift,
      };
      
      // aspectRatio: "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", plus "auto" on img2img
      // Mutually exclusive with explicit width/height
      if (form.aspect && form.aspect !== "auto") {
        opts.aspectRatio = form.aspect;
      } else {
        opts.width = form.width;
        opts.height = form.height;
      }
      
      // count: 1-4 (T2I/I2I), subject to entitlement and single-image caps
      opts.count = Math.max(1, Math.min(4, Math.round(form.count) || 1));

      if (form.negative.trim()) opts.negativePrompt = form.negative.trim();
      const loras = cleanLoras(form, MAX_LORAS_IMAGE);
      if (loras.length) opts.loras = loras;
      if (form.checkpointModelFileId && /^\d+$/.test(form.checkpointModelFileId.trim())) {
        opts.checkpointModelFileId = form.checkpointModelFileId.trim();
      }
      
      // Advanced community controls (v1.3) for T2I/I2I only
      // clipSkip: 1-12, UNet only; we cannot validate family client-side, so emit as-is
      // and let the quote reject DiT families with >1
      if (form.clipSkip > 1 && form.clipSkip <= 12) {
        opts.clipSkip = Math.round(form.clipSkip);
      }
      
      // sdVae: family-whitelisted VAE string; invalid values rejected at quote time
      if (form.sdVae && form.sdVae.trim() !== "") {
        opts.sdVae = form.sdVae.trim();
      }
      
      // embeddings: 0-6 entries {modelId, modelFileId?}, UNet only
      // Non-UNet families will reject at quote time
      const cleanEmbeddings = form.embeddings
        .filter((e) => /^\d{10,}$/.test(e.modelId.trim()))
        .slice(0, 6)
        .map((e) => {
          const entry: Record<string, string> = { modelId: e.modelId.trim() };
          if (e.modelFileId && e.modelFileId.trim() !== "") {
            entry.modelFileId = e.modelFileId.trim();
          }
          return entry;
        });
      if (cleanEmbeddings.length > 0) {
        opts.embeddings = cleanEmbeddings;
      }
      
      // hiresFix: T2I ONLY
      if (tool.name === "community_text2image" && form.hiresFix) {
        const hf = form.hiresFix;
        // Validate upscaler is present
        if (!hf.upscaler || hf.upscaler.trim() === "") {
          throw new Error("hiresFix requires an upscaler to be selected");
        }
        // Validate ranges
        if (hf.scale < 1 || hf.scale > 4) {
          throw new Error(`hiresFix scale must be 1–4 (got ${hf.scale})`);
        }
        if (hf.secondPassSteps < 1 || hf.secondPassSteps > 60) {
          throw new Error(`hiresFix secondPassSteps must be 1–60 (got ${hf.secondPassSteps})`);
        }
        if (hf.denoisingStrength < 0.1 || hf.denoisingStrength > 1.0) {
          throw new Error(`hiresFix denoisingStrength must be 0.1–1.0 (got ${hf.denoisingStrength})`);
        }
        opts.hiresFix = {
          upscaler: hf.upscaler.trim(),
          scale: hf.scale,
          secondPassSteps: Math.round(hf.secondPassSteps),
          denoisingStrength: hf.denoisingStrength,
        };
      } else if (tool.name !== "community_text2image" && form.hiresFix) {
        throw new Error("hiresFix is only supported on community_text2image (not img2img, edit, or inpaint)");
      }
      
      // adetailer: T2I & I2I, 1-2 passes
      // Banned families: Z-Image*, Anima, Qwen-Image-2.1, MOSS-Image, FLUX.3, MiniMax-H3-Image
      // We cannot validate family client-side, so emit as-is and let quote reject
      if (form.adetailer && form.adetailer.length > 0) {
        if (tool.name !== "community_text2image" && tool.name !== "community_img2img") {
          throw new Error("adetailer is only supported on community_text2image and community_img2img (not edit or inpaint)");
        }
        if (form.adetailer.length > 2) {
          throw new Error(`adetailer supports at most 2 passes (got ${form.adetailer.length})`);
        }
        const cleanedPasses = form.adetailer.slice(0, 2).map((pass) => {
          if (!pass.model || pass.model.trim() === "") {
            throw new Error("Each adetailer pass requires a model (detector) to be selected");
          }
          const cleaned: Record<string, unknown> = { model: pass.model.trim() };
          if (pass.prompt && pass.prompt.trim() !== "") cleaned.prompt = pass.prompt.trim();
          if (pass.negativePrompt && pass.negativePrompt.trim() !== "") cleaned.negativePrompt = pass.negativePrompt.trim();
          if (pass.confidence !== undefined && pass.confidence !== null) {
            if (pass.confidence < 0 || pass.confidence > 1) {
              throw new Error(`adetailer confidence must be 0–1 (got ${pass.confidence})`);
            }
            cleaned.confidence = pass.confidence;
          }
          if (pass.denoisingStrength !== undefined && pass.denoisingStrength !== null) {
            if (pass.denoisingStrength < 0.1 || pass.denoisingStrength > 1.0) {
              throw new Error(`adetailer denoisingStrength must be 0.1–1.0 (got ${pass.denoisingStrength})`);
            }
            cleaned.denoisingStrength = pass.denoisingStrength;
          }
          if (pass.steps !== undefined && pass.steps !== null) {
            if (pass.steps < 1 || pass.steps > 60) {
              throw new Error(`adetailer steps must be 1–60 (got ${pass.steps})`);
            }
            cleaned.steps = Math.round(pass.steps);
          }
          if (pass.cfgScale !== undefined && pass.cfgScale !== null) {
            cleaned.cfgScale = pass.cfgScale;
          }
          if (pass.loras && pass.loras.length > 0) {
            const cleanedLoras = pass.loras
              .filter((l) => /^\d{10,}$/.test(l.modelId.trim()))
              .map((l) => ({ modelId: l.modelId.trim(), weight: l.weight }));
            if (cleanedLoras.length > 0) cleaned.loras = cleanedLoras;
          }
          return cleaned;
        });
        opts.adetailer = { args: cleanedPasses };
      }
      
      // controlnets: T2I & I2I
      // Unsupported on FLUX_2*, PonyV7, Anima, MOSS-Image, FLUX.3
      if (form.controlnets && form.controlnets.length > 0) {
        if (tool.name !== "community_text2image" && tool.name !== "community_img2img") {
          throw new Error("controlnets is only supported on community_text2image and community_img2img (not edit or inpaint)");
        }
        const cleanedControlNets = form.controlnets.map((cn) => {
          if (cn.refIndex != null) {
            if (!Number.isInteger(cn.refIndex) || cn.refIndex < 0 || cn.refIndex >= refs.length) {
              throw new Error(`controlnet references image #${(cn.refIndex ?? 0) + 1}, which is not attached — attach it as a reference first.`);
            }
          } else if (!cn.inputImage || !cn.inputImage.url) {
            throw new Error("Each controlnet requires an inputImage with a URL, or a reference image picked from the attached references.");
          }
          if (!cn.model || cn.model.trim() === "") {
            throw new Error("Each controlnet requires a model to be selected");
          }
          if (!cn.module || cn.module.trim() === "") {
            throw new Error("Each controlnet requires a module (preprocessor) to be selected");
          }
          if (cn.weight < 0 || cn.weight > 2) {
            throw new Error(`controlnet weight must be 0–2 (got ${cn.weight})`);
          }
          if (cn.guidanceStart < 0 || cn.guidanceStart > 1) {
            throw new Error(`controlnet guidanceStart must be 0–1 (got ${cn.guidanceStart})`);
          }
          if (cn.guidanceEnd < 0 || cn.guidanceEnd > 1) {
            throw new Error(`controlnet guidanceEnd must be 0–1 (got ${cn.guidanceEnd})`);
          }
          return {
            // A picked reference resolves through the same __input
            // mechanism as every other image input (the bridge uploads
            // it and substitutes the URL); a pasted URL passes through.
            inputImage: cn.refIndex != null ? refObj(cn.refIndex) : cn.inputImage,
            model: cn.model.trim(),
            module: cn.module.trim(),
            weight: cn.weight,
            guidanceStart: cn.guidanceStart,
            guidanceEnd: cn.guidanceEnd,
            controlMode: cn.controlMode || "Balanced",
            pixelPerfect: cn.pixelPerfect !== undefined ? cn.pixelPerfect : true,
          };
        });
        opts.controlnets = cleanedControlNets;
      }
      
      if (tool.name === "community_img2img") {
        opts.denoisingStrength = form.denoise;
        return [S(prompt), S(form.checkpointId.trim()), O(refObj(0)), O(opts)];
      }
      return [S(prompt), S(form.checkpointId.trim()), O(opts)];
    }
    case "qwenEdit": {
      // Both Qwen-Image 2.1 edits (incl. Turbo): 1–10 ordered images,
      // resolution 1MP/2MP/4MP, steps 1–60, CFG 1–4, 22 DiT samplers,
      // 8 schedulers, 0–6 LoRAs at weight −2..2.
      if (refs.length > 10) throw new Error("Qwen-Image 2.1 Edit takes at most 10 images — remove some references.");
      const opts: Record<string, unknown> = {
        resolution: ["1MP", "2MP", "4MP"].includes(form.resolution) ? form.resolution : "1MP",
        steps: Math.min(60, Math.max(1, Math.round(form.steps) || (tool.defaults?.steps ?? 8))),
        cfgScale: Math.min(4, Math.max(1, form.cfg || 1)),
        sampler: QWEN_SAMPLERS.includes(form.sampler) ? form.sampler : (tool.defaults?.sampler ?? "euler"),
        scheduler: QWEN_SCHEDULERS.includes(form.scheduler) ? form.scheduler : (tool.defaults?.scheduler ?? "simple"),
        seed: seedValue(form),
      };
      const loras = cleanLoras(form, MAX_LORAS_IMAGE)
        .map((l) => ({ ...l, weight: Math.min(2, Math.max(-2, l.weight)) }));
      if (loras.length) opts.loras = loras;
      return [S(prompt), A(refs.map((_, i) => refObj(i))), O(opts)];
    }
    case "smart": {
      // Order differs: smart_edit = prompt, aspect, size, refs;
      // strong_text2image = prompt, size, aspect.
      if (tool.refs) return [S(prompt), S(form.aspect), S(form.size), A(refs.map((_, i) => refObj(i)))];
      return [S(prompt), S(form.size), S(form.aspect)];
    }
    case "refOnly":
      return [F(0)];
    case "extend":
      return [F(0), S(prompt), S(form.extendLeft || "0"), S(form.extendTop || "0"),
        S(form.extendRight || "0"), S(form.extendBottom || "0"), S(form.feather || "0")];
    case "wallpaper":
      return [F(0), S(form.ratio)];
    case "garment":
      return [S(prompt), S(form.garmentSize), S(form.garmentQuality),
        A(refs.map((_, i) => ({ ...refObj(i), assetId: "", type: "image", assetUri: "" })))];
    case "videoSimple": {
      switch (tool.name) {
        case "text2video_wan22": return [S(prompt), S(form.duration), S(form.ratio)];
        case "image2video_wan22": return [S(prompt), F(0), S(form.duration)];
        case "text2video_wan27": return [S(prompt), S(form.aspect), S(form.size), S(form.duration)];
        case "image2video_wan27": return [S(prompt), S(form.size), S(form.duration), A(refs.map((_, i) => refObj(i)))];
        case "image2video_wan25": return [S(prompt), F(0), S(form.duration)];
        case "text2video_ltx23": return [S(prompt), S(form.ratio), S(form.duration)];
        case "image2video_ltx23": return [S(prompt), F(0), S(form.ratio), S(form.duration)];
        default: throw new Error(`Unknown video tool ${tool.name}`);
      }
    }
    case "h3": {
      if (form.resolution === "1080p" && form.mode !== "NORMAL") {
        throw new Error("1080p cannot combine with FAST or PIKA_FLEX — pick NORMAL, or drop to 480p/768p.");
      }
      if (form.mode === "PIKA_FLEX" && Number(form.duration) < 5) {
        throw new Error("PIKA_FLEX needs a duration of 5-15 seconds.");
      }
      const opts: Record<string, unknown> = {
        mode: form.mode, resolution: form.resolution, aspectRatio: form.aspect,
        duration: Number(form.duration),
      };
      
      // Steps, sampler, scheduler: only in NORMAL 480p/768p
      // Fixed recipes (FAST, PIKA_FLEX, 1080p) reject custom sampling overrides
      if (h3StepsAdjustable(form)) {
        opts.steps = h3EffectiveSteps(tool.name, form);
        
        // Add sampler/scheduler for Standard NORMAL 480p/768p
        // 5 samplers: res_multistep (default), euler, dpmpp_2m, deis, euler_ancestral
        // 4 schedulers: simple (default), sgm_uniform, beta, normal
        const H3_SAMPLERS = ["res_multistep", "euler", "dpmpp_2m", "deis", "euler_ancestral"];
        const H3_SCHEDULERS = ["simple", "sgm_uniform", "beta", "normal"];
        
        const sampler = form.sampler && H3_SAMPLERS.includes(form.sampler) ? form.sampler : "res_multistep";
        const scheduler = form.scheduler && H3_SCHEDULERS.includes(form.scheduler) ? form.scheduler : "simple";
        
        opts.sampler = sampler;
        opts.scheduler = scheduler;
      }
      
      // checkpointModelId + checkpointModelFileId: Standard NORMAL 480p/768p only
      if (form.checkpointId && h3StepsAdjustable(form)) {
        opts.checkpointModelId = form.checkpointId.trim();
        if (form.checkpointModelFileId && /^\d+$/.test(form.checkpointModelFileId.trim())) {
          opts.checkpointModelFileId = form.checkpointModelFileId.trim();
        }
      }
      
      const loras = cleanLoras(form, MAX_LORAS_VIDEO);
      if (loras.length) opts.loras = loras;
      if (tool.name === "text2video_minimax_h3") return [S(prompt), O(opts)];
      if (tool.name === "image2video_minimax_h3") {
        const frames: Record<string, unknown> = { firstFrame: refObj(0) };
        if (refs.length > 1) frames.lastFrame = refObj(1);
        return [S(prompt), O(frames), O(opts)];
      }
      return [S(prompt), A(refs.map((_, i) => refObj(i))), O(opts)];
    }
  }
}

export function refTag(tool: ToolDef, ref: RefFile, refs: RefFile[]): string {
  const idx = refs.indexOf(ref);
  if (tool.variant === "qwenEdit" || tool.name === "community_image_edit") return `<image${idx + 1}>`;
  if (tool.name === "reference2video_minimax_h3") {
    const kind = ref.contentType.startsWith("video/") ? "Video"
      : ref.contentType.startsWith("audio/") ? "Audio" : "Picture";
    const n = refs.slice(0, idx + 1).filter((r) =>
      (kind === "Video" && r.contentType.startsWith("video/")) ||
      (kind === "Audio" && r.contentType.startsWith("audio/")) ||
      (kind === "Picture" && r.contentType.startsWith("image/"))).length;
    return `<${kind} ${n}>`;
  }
  return "";
}

export const fmtCredits = (n: number) =>
  n.toLocaleString("en-US", { maximumFractionDigits: 2 });
