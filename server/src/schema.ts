import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

const ts = (name: string) =>
  integer(name, { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date());

export const folders = sqliteTable("folders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  createdAt: ts("created_at"),
});

export const jobs = sqliteTable("jobs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  toolName: text("tool_name").notNull(),
  toolLabel: text("tool_label").notNull(),
  kind: text("kind", { enum: ["image", "video"] }).notNull(),
  status: text("status", {
    enum: ["draft", "quoting", "quoted", "running", "done", "failed", "canceled"],
  }).notNull(),
  prompt: text("prompt").notNull().default(""),
  formJson: text("form_json").notNull().default("{}"),
  inputsJson: text("inputs_json").notNull().default("[]"),
  estimatedCost: real("estimated_cost"),
  quoteCredits: real("quote_credits"),
  quoteConfirmation: text("quote_confirmation"),
  quoteDetailJson: text("quote_detail_json"),
  taskId: text("task_id"),
  taskStatus: text("task_status"),
  error: text("error"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const jobInputs = sqliteTable("job_inputs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  jobId: integer("job_id").notNull(),
  idx: integer("idx").notNull(),
  blobKey: text("blob_key").notNull(),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull().default(0),
  uploadedUrl: text("uploaded_url"),
});

export const outputs = sqliteTable("outputs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  jobId: integer("job_id"),
  kind: text("kind", { enum: ["image", "video"] }).notNull(),
  // Original full file (PNG etc.) — Download, Remix, metadata read this.
  blobKey: text("blob_key").notNull(),
  // WebP preview derivative for gallery/detail display only; null until
  // generated (client canvas) — the original is never converted/replaced.
  previewBlobKey: text("preview_blob_key"),
  previewSizeBytes: integer("preview_size_bytes"),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull().default(0),
  prompt: text("prompt").notNull().default(""),
  toolName: text("tool_name").notNull().default(""),
  toolLabel: text("tool_label").notNull().default(""),
  formJson: text("form_json").notNull().default("{}"),
  credits: real("credits"),
  // Rich result metadata (v1.3): actual charged credits, fail codes,
  // timestamps, per-output seed/dimensions/mime/moderation status.
  actualCredits: real("actual_credits"),
  failCode: text("fail_code"),
  failSubCode: text("fail_sub_code"),
  failMessage: text("fail_message"),
  createdAtMs: integer("created_at_ms"),
  finishedAtMs: integer("finished_at_ms"),
  requestedDurationSeconds: integer("requested_duration_seconds"),
  seed: text("seed"),
  width: integer("width"),
  height: integer("height"),
  mimeType: text("mime_type"),
  moderationStatus: text("moderation_status"),
  starred: integer("starred").notNull().default(0),
  folderId: integer("folder_id"),
  createdAt: ts("created_at"),
});

export const recipes = sqliteTable("recipes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  toolName: text("tool_name").notNull(),
  formJson: text("form_json").notNull().default("{}"),
  createdAt: ts("created_at"),
});

export const kv = sqliteTable("kv", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: ts("updated_at"),
});
