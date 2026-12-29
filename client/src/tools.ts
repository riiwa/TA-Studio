// TensorArt tool catalog — all 36 live OpenAPI tools (33 verified via
// tool/list 2026-12-16; +2 Qwen-Image 2.1 Turbo tools from
// tensorart-skills commit d1922ef, REQ-252, 2026-12-17, verified live via
// tool/list; +1 community_image_edit from tensorart-skills commit
// 7f9c35c, REQ-273, 2026-12-29 — tool/list re-verification still pending)
// with their real positional input shapes. Quote-required tools
// (community_*, image_edit_qwen_image_21[_turbo], MiniMax-H3 video) must be
// quoted and confirmed before running; preset tools (now 7 open preset
// image tools) run at their estimated cost.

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
  | "community" // checkpoint ID + full options (+ source image for img2img)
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

export interface LoraRow { modelId: string; name: string; weight: number }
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
}

export const DEFAULT_FORM: FormState = {
  prompt: "",
  negative: "",
  checkpointId: "",
  checkpointName: "",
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

  // ---- Edit ----
  { name: "community_image_edit", label: "Community Checkpoint Edit", group: "Edit", kind: "image", cost: 1.0, quote: true, variant: "community",
    blurb: "Instruction editing with 1–10 ordered images and any published Qwen-Image-2.1 or FLUX.3-Image-Klein checkpoint by version ID. Resolution 1MP/2MP/4MP. FLUX.3-Image-Klein checkpoints lock sampler euler / scheduler simple — the quote rejects other values.",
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
    defaults: { resolution: "768p", aspect: "16:9", duration: "5", steps: 15, mode: "NORMAL" } },
  { name: "image2video_minimax_h3", label: "MiniMax-H3 Image to Video", group: "Video", kind: "video", cost: 20.0, quote: true, variant: "h3",
    blurb: "First frame, last frame, or both — H3 animates between them.",
    refs: { min: 1, max: 2, accept: IMG_ACCEPT, label: "First / last frame" },
    defaults: { resolution: "768p", aspect: "16:9", duration: "5", steps: 15, mode: "NORMAL" } },
  { name: "text2video_minimax_h3", label: "MiniMax-H3 Text to Video", group: "Video", kind: "video", cost: 20.0, quote: true, variant: "h3",
    blurb: "Text-to-video, 4–15s, 480p / 768p / 1080p, 24 fps.",
    defaults: { resolution: "768p", aspect: "16:9", duration: "5", steps: 15, mode: "NORMAL" } },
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
    .map((l) => ({ modelId: l.modelId.trim(), weight: l.weight }));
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
        if (refs.length > 10) throw new Error("Community Checkpoint Edit takes at most 10 images — remove some references.");
        const editOpts: Record<string, unknown> = {
          resolution: ["1MP", "2MP", "4MP"].includes(form.resolution) ? form.resolution : "1MP",
          steps: Math.min(60, Math.max(1, Math.round(form.steps) || 25)),
          cfgScale: form.cfg,
          sampler: form.sampler, scheduler: form.scheduler, seed: seedValue(form),
        };
        const editLoras = cleanLoras(form, MAX_LORAS_IMAGE)
          .map((l) => ({ ...l, weight: Math.min(2, Math.max(-2, l.weight)) }));
        if (editLoras.length) editOpts.loras = editLoras;
        return [S(prompt), S(form.checkpointId.trim()), A(refs.map((_, i) => refObj(i))), O(editOpts)];
      }
      const opts: Record<string, unknown> = {
        width: form.width, height: form.height, steps: form.steps, cfgScale: form.cfg,
        sampler: form.sampler, scheduler: form.scheduler, seed: seedValue(form),
        modelSamplingShift: form.shift,
      };
      if (form.negative.trim()) opts.negativePrompt = form.negative.trim();
      const loras = cleanLoras(form, MAX_LORAS_IMAGE);
      if (loras.length) opts.loras = loras;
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
      // Steps are only an input in NORMAL 480p/768p (1-25, default 15);
      // FAST / PIKA_FLEX / 1080p run their fixed step count, so sending
      // steps there would be an incompatible value.
      if (h3StepsAdjustable(form)) opts.steps = h3EffectiveSteps(tool.name, form);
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
