import { useState, useEffect, useCallback, useRef } from "react";
import { api } from "./api";
import type { Site } from "./tools";
import { SITES } from "./tools";
import { Search, X, Check, AlertCircle, Loader2 } from "lucide-react";

interface Model {
  modelId: string;
  projectId: string;
  name: string;
  author: string;
  type: string;
  coverUrl: string;
  triggerWords: string[];
  downloads?: number;
  runs?: number;
  nsfw: boolean;
  visibility: string;
  license?: string;
  sizeBytes?: number;
}

interface ModelDetail {
  modelId: string;
  projectId: string;
  name: string;
  author: string;
  type: string;
  description: string;
  triggerWords: string[];
  suggestedParams?: {
    guidance?: number;
    steps?: number;
    sampler?: string;
    scheduler?: string;
    cfg?: number;
  };
  compatibleLoraFamilies?: string[];
  compatibleTools?: string[];
  files: Array<{
    modelFileId: string;
    filename: string;
    sizeBytes: number;
    baseModel?: string;
  }>;
  baseModel?: string;
  license?: string;
  nsfw: boolean;
  visibility: string;
  version?: string;
  downloads?: number;
  runs?: number;
  requiresExplicitFileId: boolean;
  coverUrl?: string;
}

interface SearchResult {
  models: unknown[];
  nextCursor: string;
  hasMore: boolean;
  totalCount: string;
  error?: string | null;
  updatedAt?: string;
}

interface ModelsTabProps {
  site: Site;
  activeModeId: string;
  activeModeCheckpointId: string;
  activeModeLoraIds: string[];
  activeModeEmbeddingIds: string[];
  onUseCheckpoint: (
    checkpointId: string,
    checkpointModelFileId: string | null,
    kind: "checkpoint" | "lora" | "embedding",
    name: string
  ) => void;
}

const MODEL_TYPES = ["Checkpoint", "LoRA", "Embedding", "H3 Hybrid"];
const SORT_OPTIONS = [
  { value: "RELEVANCE", label: "Relevance" },
  { value: "MOST_RUN", label: "Most run" },
  { value: "HOT_TODAY", label: "Hot today" },
  { value: "NEWEST", label: "Newest" },
  { value: "LATEST_UPDATE", label: "Latest update" },
];

/** The API returns raw model rows; type strings may arrive uppercase
    ("CHECKPOINT") or title case — normalize before comparing. */
export function normalizeModelType(raw: string): "Checkpoint" | "LoRA" | "Embedding" | "H3 Hybrid" | string {
  const t = (raw ?? "").trim().toUpperCase();
  if (t === "CHECKPOINT") return "Checkpoint";
  if (t === "LORA" || t === "LYCORIS" || t === "LOCON" || t === "DORA" || t === "LOKR") return "LoRA";
  if (t === "EMBEDDING" || t === "TEXTUAL_INVERSION") return "Embedding";
  if (t === "H3 HYBRID" || t === "MINIMAX_H3" || t === "MINIMAX_H3_COMFY") return "H3 Hybrid";
  return raw;
}

/** "H3 Hybrid" is not a valid --type value upstream; Hybrid models are
    found through the base-model filter instead. */
function searchFiltersForTypes(types: string[]): { modelTypes?: string[]; baseModels?: string[] } {
  const modelTypes: string[] = [];
  const baseModels: string[] = [];
  for (const t of types) {
    if (t === "H3 Hybrid") {
      if (!baseModels.includes("MINIMAX_H3_COMFY")) baseModels.push("MINIMAX_H3_COMFY");
    } else if (t === "Checkpoint") modelTypes.push("CHECKPOINT");
    else if (t === "LoRA") modelTypes.push("LORA");
    else if (t === "Embedding") modelTypes.push("EMBEDDING");
  }
  return {
    ...(modelTypes.length ? { modelTypes } : {}),
    ...(baseModels.length ? { baseModels } : {}),
  };
}

export function ModelsTab({
  site,
  activeModeId,
  activeModeCheckpointId,
  activeModeLoraIds,
  activeModeEmbeddingIds,
  onUseCheckpoint,
}: ModelsTabProps) {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [sort, setSort] = useState("RELEVANCE");
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [modelDetail, setModelDetail] = useState<ModelDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSearchResultKey = useRef<string>("");
  const lastDetailResultKey = useRef<string>("");
  const pollInterval = useRef<ReturnType<typeof setInterval> | null>(null);

  // Debounce search query
  useEffect(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => {
      setDebouncedQuery(query);
    }, 400);
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
  }, [query]);

  // Poll for search results from getState
  const pollSearchResults = useCallback(async () => {
    try {
      const state = await api.getState({});
      if (state.searchModelsResult) {
        const resultKey = `${state.searchModelsResult.updatedAt}-${state.searchModelsResult.totalCount}`;
        if (resultKey !== lastSearchResultKey.current) {
          lastSearchResultKey.current = resultKey;
          if (state.searchModelsResult.error) {
            setError(state.searchModelsResult.error);
          } else {
            setSearchResult(state.searchModelsResult);
          }
          setLoading(false);
        }
      }
    } catch (err) {
      // Silently continue polling
    }
  }, []);

  // Poll for model detail results from getState
  const pollDetailResults = useCallback(async () => {
    try {
      const state = await api.getState({});
      if (state.modelDetailResult) {
        const resultKey = `${state.modelDetailResult.updatedAt}`;
        if (resultKey !== lastDetailResultKey.current) {
          lastDetailResultKey.current = resultKey;
          if (state.modelDetailResult.error) {
            setDetailError(state.modelDetailResult.error);
          } else if (state.modelDetailResult.model) {
            setModelDetail(state.modelDetailResult.model as ModelDetail);
          }
          setDetailLoading(false);
        }
      }
    } catch (err) {
      // Silently continue polling
    }
  }, []);

  // Start polling when loading
  useEffect(() => {
    if (loading || detailLoading) {
      if (!pollInterval.current) {
        pollInterval.current = setInterval(() => {
          if (loading) void pollSearchResults();
          if (detailLoading) void pollDetailResults();
        }, 500);
      }
    } else {
      if (pollInterval.current) {
        clearInterval(pollInterval.current);
        pollInterval.current = null;
      }
    }
    return () => {
      if (pollInterval.current) {
        clearInterval(pollInterval.current);
        pollInterval.current = null;
      }
    };
  }, [loading, detailLoading, pollSearchResults, pollDetailResults]);

  // Trigger search when debounced query or filters change
  useEffect(() => {
    const performSearch = async () => {
      setLoading(true);
      setError(null);
      try {
        const filters = searchFiltersForTypes(selectedTypes);
        await api.searchModels({
          site,
          query: debouncedQuery || undefined,
          modelTypes: filters.modelTypes,
          baseModels: filters.baseModels,
          sort: sort !== "RELEVANCE" ? sort : undefined,
          limit: 20,
        });
        // Results will arrive via polling
      } catch (err) {
        setError(err instanceof Error ? err.message : "Search failed");
        setLoading(false);
      }
    };

    void performSearch();
  }, [debouncedQuery, selectedTypes, sort, site]);

  // Load model detail when a card is clicked
  const loadModelDetail = useCallback(async (modelId: string, projectId: string) => {
    setSelectedModelId(modelId);
    setDetailLoading(true);
    setDetailError(null);
    setModelDetail(null);
    try {
      await api.getModelDetail({ site, modelId: projectId ? undefined : modelId, projectId: projectId || undefined });
      // Results will arrive via polling
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "Failed to load model detail");
      setDetailLoading(false);
    }
  }, [site]);

  // Check if a model is eligible for the active mode. Eligibility is
  // mode-aware: checkpoints go to community modes and H3 video (H3
  // Hybrid only to H3), LoRAs to community / Qwen edit / H3, embeddings
  // only to community T2I/I2I (the only tools with an embeddings input).
  // NSFW/visibility filtering is done server-side per site — this client
  // does not second-guess it.
  const getEligibilityReason = useCallback(
    (model: Model | ModelDetail): string | null => {
      const type = normalizeModelType(model.type);
      const isH3 = activeModeId.endsWith("_minimax_h3");
      const isCommunity = activeModeId.startsWith("community_");
      const isQwenEdit = activeModeId.startsWith("image_edit_qwen");
      const isCommunityT2IorI2I =
        activeModeId === "community_text2image" || activeModeId === "community_img2img";

      if (type === "Checkpoint") {
        if (model.modelId === activeModeCheckpointId) return "already-selected";
        if (!isCommunity && !isH3) return "Checkpoints are only used by community modes and MiniMax-H3 video";
        return null;
      }
      if (type === "H3 Hybrid") {
        if (model.modelId === activeModeCheckpointId) return "already-selected";
        if (!isH3) return "H3 Hybrid checkpoints are only used by MiniMax-H3 video";
        return null;
      }
      if (type === "LoRA") {
        if (activeModeLoraIds.includes(model.modelId)) return "already-selected";
        if (!isCommunity && !isQwenEdit && !isH3) return "LoRAs are only used by community modes, Qwen edit, and MiniMax-H3 video";
        return null;
      }
      if (type === "Embedding") {
        if (activeModeEmbeddingIds.includes(model.modelId)) return "already-selected";
        if (!isCommunityT2IorI2I) return "Embeddings are only used by Community Checkpoint T2I / Img2Img";
        return null;
      }
      return `Type "${model.type}" cannot be used in this mode`;
    },
    [activeModeId, activeModeCheckpointId, activeModeLoraIds, activeModeEmbeddingIds]
  );

  // Handle "Use this checkpoint" button — route each kind to its own
  // field: checkpoints to checkpointId, LoRAs to the LoRA list,
  // embeddings to the embeddings list. Never a LoRA id in checkpointId.
  const handleUseCheckpoint = useCallback(
    (model: ModelDetail) => {
      const reason = getEligibilityReason(model);
      if (reason) return;

      if (model.files.length === 0) {
        setDetailError("No model files available");
        return;
      }

      const type = normalizeModelType(model.type);
      const kind: "checkpoint" | "lora" | "embedding" =
        type === "LoRA" ? "lora" : type === "Embedding" ? "embedding" : "checkpoint";
      const fileId = model.requiresExplicitFileId && model.files[0] ? model.files[0].modelFileId : null;

      onUseCheckpoint(model.modelId, fileId, kind, model.name);
    },
    [getEligibilityReason, onUseCheckpoint]
  );

  const toggleType = (type: string) => {
    setSelectedTypes((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]
    );
  };

  // Detail view
  if (selectedModelId && modelDetail) {
    const eligibilityReason = getEligibilityReason(modelDetail);
    const isAlreadySelected = eligibilityReason === "already-selected";
    const isIneligible = eligibilityReason && !isAlreadySelected;
    const detailType = normalizeModelType(modelDetail.type);
    const useLabel =
      detailType === "LoRA" ? "Use this LoRA"
      : detailType === "Embedding" ? "Use this embedding"
      : "Use this checkpoint";

    return (
      <div className="min-h-screen bg-[var(--bg)] p-3">
        <button
          type="button"
          onClick={() => {
            setSelectedModelId(null);
            setModelDetail(null);
          }}
          className="mb-4 flex items-center gap-2 text-sm text-[var(--dim)] hover:text-[var(--text)]"
        >
          ← Back to search
        </button>

        <div className="space-y-4">
          {/* Cover image */}
          {modelDetail.coverUrl && (
            <img
              src={modelDetail.coverUrl}
              alt={modelDetail.name}
              className="w-full rounded-lg"
            />
          )}

          {/* Header */}
          <div>
            <div className="mb-2 flex items-start justify-between gap-2">
              <h1 className="text-2xl font-bold">{modelDetail.name}</h1>
              <span
                className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${
                  detailType === "Checkpoint" || detailType === "H3 Hybrid"
                    ? "bg-sky-500/20 text-sky-400"
                    : detailType === "LoRA"
                      ? "bg-purple-500/20 text-purple-400"
                      : "bg-amber-500/20 text-amber-400"
                }`}
              >
                {detailType}
              </span>
            </div>
            <p className="text-sm text-[var(--dim)]">by {modelDetail.author}</p>
          </div>

          {/* Description */}
          {modelDetail.description && (
            <div className="rounded-lg bg-[var(--surface)] p-4">
              <h2 className="mb-2 text-sm font-semibold">Description</h2>
              <p className="whitespace-pre-wrap text-sm text-[var(--dim)]">
                {modelDetail.description}
              </p>
            </div>
          )}

          {/* Trigger words */}
          {modelDetail.triggerWords.length > 0 && (
            <div className="rounded-lg bg-[var(--surface)] p-4">
              <h2 className="mb-2 text-sm font-semibold">Trigger Words</h2>
              <div className="flex flex-wrap gap-2">
                {modelDetail.triggerWords.map((word, idx) => (
                  <span
                    key={idx}
                    className="rounded-full bg-[var(--surface2)] px-3 py-1 text-xs"
                  >
                    {word}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Suggested params */}
          {modelDetail.suggestedParams && (
            <div className="rounded-lg bg-[var(--surface)] p-4">
              <h2 className="mb-2 text-sm font-semibold">Suggested Parameters</h2>
              <div className="space-y-1 text-sm">
                {modelDetail.suggestedParams.steps && (
                  <div className="flex justify-between">
                    <span className="text-[var(--dim)]">Steps:</span>
                    <span>{modelDetail.suggestedParams.steps}</span>
                  </div>
                )}
                {modelDetail.suggestedParams.cfg != null && (
                  <div className="flex justify-between">
                    <span className="text-[var(--dim)]">CFG:</span>
                    <span>{modelDetail.suggestedParams.cfg}</span>
                  </div>
                )}
                {modelDetail.suggestedParams.sampler && (
                  <div className="flex justify-between">
                    <span className="text-[var(--dim)]">Sampler:</span>
                    <span>{modelDetail.suggestedParams.sampler}</span>
                  </div>
                )}
                {modelDetail.suggestedParams.scheduler && (
                  <div className="flex justify-between">
                    <span className="text-[var(--dim)]">Scheduler:</span>
                    <span>{modelDetail.suggestedParams.scheduler}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Files */}
          {modelDetail.files.length > 0 && (
            <div className="rounded-lg bg-[var(--surface)] p-4">
              <h2 className="mb-2 text-sm font-semibold">Files</h2>
              <div className="space-y-2">
                {modelDetail.files.map((file, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg bg-[var(--surface2)] p-3 text-xs"
                  >
                    <div className="font-medium">{file.filename}</div>
                    <div className="mt-1 flex justify-between text-[var(--dim)]">
                      <span>ID: {file.modelFileId}</span>
                      <span>{(file.sizeBytes / 1024 / 1024).toFixed(1)} MB</span>
                    </div>
                    {file.baseModel && (
                      <div className="mt-1 text-[var(--dim)]">
                        Base: {file.baseModel}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {modelDetail.requiresExplicitFileId && (
                <p className="mt-2 text-xs text-amber-400">
                  This model requires an explicit file ID
                </p>
              )}
            </div>
          )}

          {/* Metadata */}
          <div className="rounded-lg bg-[var(--surface)] p-4">
            <h2 className="mb-2 text-sm font-semibold">Details</h2>
            <div className="space-y-1 text-sm">
              <div className="flex justify-between">
                <span className="text-[var(--dim)]">Model ID:</span>
                <span className="font-mono text-xs">{modelDetail.modelId}</span>
              </div>
              {modelDetail.baseModel && (
                <div className="flex justify-between">
                  <span className="text-[var(--dim)]">Base Model:</span>
                  <span>{modelDetail.baseModel}</span>
                </div>
              )}
              {modelDetail.license && (
                <div className="flex justify-between">
                  <span className="text-[var(--dim)]">License:</span>
                  <span>{modelDetail.license}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-[var(--dim)]">NSFW:</span>
                <span>{modelDetail.nsfw ? "Yes" : "No"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--dim)]">Visibility:</span>
                <span>{modelDetail.visibility}</span>
              </div>
              {modelDetail.downloads != null && (
                <div className="flex justify-between">
                  <span className="text-[var(--dim)]">Downloads:</span>
                  <span>{modelDetail.downloads.toLocaleString()}</span>
                </div>
              )}
              {modelDetail.runs != null && (
                <div className="flex justify-between">
                  <span className="text-[var(--dim)]">Runs:</span>
                  <span>{modelDetail.runs.toLocaleString()}</span>
                </div>
              )}
            </div>
          </div>

          {/* Compatible LoRA families */}
          {modelDetail.compatibleLoraFamilies &&
            modelDetail.compatibleLoraFamilies.length > 0 && (
              <div className="rounded-lg bg-[var(--surface)] p-4">
                <h2 className="mb-2 text-sm font-semibold">
                  Compatible LoRA Families
                </h2>
                <div className="flex flex-wrap gap-2">
                  {modelDetail.compatibleLoraFamilies.map((family, idx) => (
                    <span
                      key={idx}
                      className="rounded-full bg-[var(--surface2)] px-3 py-1 text-xs"
                    >
                      {family}
                    </span>
                  ))}
                </div>
              </div>
            )}

          {/* Use button */}
          {detailError && (
            <div className="flex items-center gap-2 rounded-lg bg-red-500/10 p-3 text-sm text-red-400">
              <AlertCircle size={16} />
              {detailError}
            </div>
          )}

          <button
            type="button"
            onClick={() => handleUseCheckpoint(modelDetail)}
            disabled={!!isIneligible || isAlreadySelected}
            className="w-full rounded-xl bg-sky-500 py-3 font-semibold text-white hover:bg-sky-600 disabled:cursor-not-allowed disabled:opacity-50"
            title={isIneligible ? String(eligibilityReason) : undefined}
          >
            {isAlreadySelected ? (
              <>
                <Check size={16} className="inline" /> Already selected
              </>
            ) : isIneligible ? (
              eligibilityReason
            ) : (
              useLabel
            )}
          </button>
        </div>
      </div>
    );
  }

  // Detail loading state
  if (selectedModelId && detailLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)]">
        <div className="flex items-center gap-2 text-[var(--dim)]">
          <Loader2 size={20} className="animate-spin" />
          Loading model details...
        </div>
      </div>
    );
  }

  // Detail error state
  if (selectedModelId && detailError) {
    return (
      <div className="min-h-screen bg-[var(--bg)] p-3">
        <button
          type="button"
          onClick={() => {
            setSelectedModelId(null);
            setDetailError(null);
          }}
          className="mb-4 flex items-center gap-2 text-sm text-[var(--dim)] hover:text-[var(--text)]"
        >
          ← Back to search
        </button>
        <div className="flex items-center gap-2 rounded-lg bg-red-500/10 p-4 text-red-400">
          <AlertCircle size={20} />
          {detailError}
        </div>
      </div>
    );
  }

  // Search view
  return (
    <div className="min-h-screen bg-[var(--bg)] p-3">
      <h1 className="mb-1 text-2xl font-bold">Browse Models</h1>
      <p className="mb-4 text-sm text-[var(--dim)]">
        Search {SITES[site].label} community models — read-only, 0 credits. Pick one to use it in the current mode.
      </p>

      {/* Search bar */}
      <div className="relative mb-4">
        <Search
          size={18}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--dim)]"
        />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search models..."
          className="w-full rounded-lg bg-[var(--surface)] py-3 pl-10 pr-10"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery("")}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--dim)] hover:text-[var(--text)]"
          >
            <X size={18} />
          </button>
        )}
      </div>

      {/* Filters */}
      <div className="mb-4 space-y-3">
        {/* Type filter */}
        <div>
          <div className="mb-2 text-sm font-medium">Type</div>
          <div className="flex flex-wrap gap-2">
            {MODEL_TYPES.map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => toggleType(type)}
                className={`rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
                  selectedTypes.includes(type)
                    ? "bg-sky-500 text-white"
                    : "bg-[var(--surface)] text-[var(--dim)] hover:bg-[var(--surface2)]"
                }`}
              >
                {type}
              </button>
            ))}
          </div>
        </div>

        {/* Sort */}
        <div>
          <div className="mb-2 text-sm font-medium">Sort by</div>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            className="w-full rounded-lg bg-[var(--surface)] py-2 px-3"
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Loading state */}
      {loading && !searchResult && (
        <div className="flex items-center justify-center py-12">
          <div className="flex items-center gap-2 text-[var(--dim)]">
            <Loader2 size={20} className="animate-spin" />
            Searching models...
          </div>
        </div>
      )}

      {/* Error state */}
      {error && (
        <div className="flex items-center gap-2 rounded-lg bg-red-500/10 p-4 text-red-400">
          <AlertCircle size={20} />
          {error}
        </div>
      )}

      {/* Results grid */}
      {searchResult && searchResult.models.length > 0 && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {searchResult.models.map((modelData) => {
            const model = modelData as Model;
            const type = normalizeModelType(model.type);
            const eligibilityReason = getEligibilityReason(model);
            const isAlreadySelected = eligibilityReason === "already-selected";
            const isIneligible = eligibilityReason && !isAlreadySelected;

            return (
              <button
                key={model.modelId}
                type="button"
                onClick={() => loadModelDetail(model.modelId, model.projectId)}
                disabled={!!isIneligible}
                className={`group relative overflow-hidden rounded-xl bg-[var(--surface)] text-left transition-transform hover:scale-[1.02] ${
                  isIneligible
                    ? "cursor-not-allowed opacity-50"
                    : "hover:bg-[var(--surface2)]"
                }`}
                title={isIneligible ? String(eligibilityReason) : undefined}
              >
                {/* Cover image */}
                <div className="relative aspect-square overflow-hidden">
                  <img
                    src={model.coverUrl}
                    alt={model.name}
                    className="h-full w-full object-cover"
                  />
                  {/* Type badge */}
                  <span
                    className={`absolute left-2 top-2 rounded-full px-2 py-1 text-xs font-medium ${
                      type === "Checkpoint" || type === "H3 Hybrid"
                        ? "bg-sky-500/90 text-white"
                        : type === "LoRA"
                          ? "bg-purple-500/90 text-white"
                          : "bg-amber-500/90 text-white"
                    }`}
                  >
                    {type}
                  </span>
                  {/* Already selected badge */}
                  {isAlreadySelected && (
                    <span className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-green-500/90 px-2 py-1 text-xs font-medium text-white">
                      <Check size={12} /> Selected
                    </span>
                  )}
                  {/* NSFW badge */}
                  {model.nsfw && (
                    <span className="absolute right-2 bottom-2 rounded-full bg-red-500/90 px-2 py-1 text-xs font-medium text-white">
                      NSFW
                    </span>
                  )}
                </div>

                {/* Card content */}
                <div className="p-3">
                  <h3 className="mb-1 line-clamp-2 font-semibold">{model.name}</h3>
                  <p className="mb-2 text-xs text-[var(--dim)]">by {model.author}</p>

                  {/* Trigger words preview */}
                  {model.triggerWords.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1">
                      {model.triggerWords.slice(0, 3).map((word, idx) => (
                        <span
                          key={idx}
                          className="rounded bg-[var(--surface2)] px-1.5 py-0.5 text-xs text-[var(--dim)]"
                        >
                          {word}
                        </span>
                      ))}
                      {model.triggerWords.length > 3 && (
                        <span className="px-1.5 py-0.5 text-xs text-[var(--dim)]">
                          +{model.triggerWords.length - 3}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Stats */}
                  <div className="flex items-center gap-3 text-xs text-[var(--dim)]">
                    {model.license && <span>{model.license}</span>}
                    {model.sizeBytes && (
                      <span>{(model.sizeBytes / 1024 / 1024).toFixed(0)} MB</span>
                    )}
                    {model.downloads != null && (
                      <span>{model.downloads.toLocaleString()} DL</span>
                    )}
                    {model.runs != null && (
                      <span>{model.runs.toLocaleString()} runs</span>
                    )}
                  </div>

                  {/* Ineligibility reason overlay */}
                  {isIneligible && (
                    <div className="mt-2 rounded bg-red-500/10 px-2 py-1 text-xs text-red-400">
                      {eligibilityReason}
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Empty state */}
      {searchResult && searchResult.models.length === 0 && !loading && (
        <div className="py-12 text-center text-[var(--dim)]">
          No models found. Try adjusting your search or filters.
        </div>
      )}

      {/* Result count */}
      {searchResult && searchResult.models.length > 0 && (
        <div className="mt-4 text-center text-sm text-[var(--dim)]">
          Showing {searchResult.models.length} of {searchResult.totalCount} models
        </div>
      )}
    </div>
  );
}
