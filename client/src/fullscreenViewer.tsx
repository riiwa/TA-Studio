import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  Loader2, Maximize2, RefreshCcw, RotateCcw, RotateCw, X, ZoomIn, ZoomOut,
} from "lucide-react";

// Full-screen viewer for the ORIGINAL full-resolution image (never the
// WebP proxy preview — the preview is only shown, labelled, while the
// original loads). Zoom in/out (buttons, scroll wheel, pinch,
// double-click), rotate in 90° steps, drag to pan, fit-to-screen,
// actual size (100%, one image pixel per screen pixel), and Reset,
// which clears zoom/rotate/pan back to the default fit view at 0°.

type View = { scale: number | null; x: number; y: number; rotation: number };
// scale === null means "fit to screen" and re-fits on resize/rotate.

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function ViewerBtn({ label, title, onClick, pressed, disabled, children, wide = false }: {
  label: string; title: string; onClick: () => void;
  pressed?: boolean; disabled?: boolean; children: ReactNode; wide?: boolean;
}) {
  return (
    <button type="button" aria-label={label} title={title} aria-pressed={pressed}
      disabled={disabled}
      className={`flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-full text-sm text-white transition-colors ${
        wide ? "min-w-16 px-3" : "w-11"
      } ${pressed ? "bg-sky-500 font-medium" : "bg-white/10 hover:bg-white/20"} ${
        disabled ? "cursor-default opacity-40 hover:bg-white/10" : ""}`}
      onClick={onClick}>
      {children}
    </button>
  );
}

export function FullscreenImageViewer({ src, previewSrc, filename, alt, sizeLabel, onClose }: {
  src: string;
  previewSrc?: string;
  filename: string;
  alt: string;
  sizeLabel: string;
  onClose: () => void;
}) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [stage, setStage] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ scale: null, x: 0, y: 0, rotation: 0 });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const gestureRef = useRef<
    | { kind: "pan"; startX: number; startY: number; startPanX: number; startPanY: number }
    | { kind: "pinch"; startDist: number; startScale: number; startMidX: number; startMidY: number; startPanX: number; startPanY: number }
    | null
  >(null);

  const rotated = view.rotation % 180 !== 0;
  const dispW = natural ? (rotated ? natural.h : natural.w) : 0;
  const dispH = natural ? (rotated ? natural.w : natural.h) : 0;
  const fitScale = natural && stage.w > 0 && stage.h > 0
    ? Math.min(stage.w / dispW, stage.h / dispH)
    : 1;
  const effectiveScale = view.scale ?? fitScale;

  // Mirrors for gesture/wheel handlers, which read current values
  // without re-subscribing on every render.
  const stateRef = useRef({ view, effectiveScale, fitScale, natural, stage });
  stateRef.current = { view, effectiveScale, fitScale, natural, stage };

  const clampPan = (x: number, y: number, scale: number, rotation: number) => {
    const s = stateRef.current;
    if (!s.natural || s.stage.w === 0) return { x, y };
    const rot = rotation % 180 !== 0;
    const w = (rot ? s.natural.h : s.natural.w) * scale;
    const h = (rot ? s.natural.w : s.natural.h) * scale;
    const maxX = Math.max(0, (w - s.stage.w) / 2);
    const maxY = Math.max(0, (h - s.stage.h) / 2);
    return { x: clamp(x, -maxX, maxX), y: clamp(y, -maxY, maxY) };
  };

  const applyView = (next: View) => {
    const s = stateRef.current;
    const scale = next.scale ?? s.fitScale;
    const pan = clampPan(next.x, next.y, scale, next.rotation);
    setView({ ...next, x: pan.x, y: pan.y });
  };

  // Zoom to an absolute scale, keeping the image point under
  // (qx, qy) — offset from stage centre — under that same point.
  const zoomTo = (targetScale: number, qx = 0, qy = 0) => {
    const s = stateRef.current;
    const next = clamp(targetScale, 0.02, 12);
    const ratio = next / s.effectiveScale;
    applyView({
      ...s.view,
      scale: next,
      x: qx - (qx - s.view.x) * ratio,
      y: qy - (qy - s.view.y) * ratio,
    });
  };
  const zoomBy = (factor: number) => zoomTo(stateRef.current.effectiveScale * factor);
  const fit = () => setView((v) => ({ ...v, scale: null, x: 0, y: 0 }));
  // Back to the opening default: fit to screen, 0° rotation, no pan.
  // Unlike Fit, this also clears any rotation.
  const reset = () => setView({ scale: null, x: 0, y: 0, rotation: 0 });
  const isDefaultView =
    view.scale === null && view.x === 0 && view.y === 0 && view.rotation === 0;
  const actualSize = () => applyView({ ...stateRef.current.view, scale: 1, x: 0, y: 0 });
  const rotate = (dir: 1 | -1) => {
    const v = stateRef.current.view;
    const rotation = (v.rotation + dir * 90 + 360) % 360;
    if (v.scale === null) setView({ ...v, rotation, x: 0, y: 0 });
    else applyView({ ...v, rotation });
  };

  // Stage size (fit scale + pan clamping follow resizes live).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => setStage({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Lock background scroll while open.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  // Scroll-wheel zoom toward the cursor (non-passive so the page
  // behind never scrolls).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const qx = e.clientX - rect.left - rect.width / 2;
      const qy = e.clientY - rect.top - rect.height / 2;
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomTo(stateRef.current.effectiveScale * Math.exp(-delta * 0.0016), qx, qy);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
      else if (e.key === "+" || e.key === "=") zoomBy(1.25);
      else if (e.key === "-" || e.key === "_") zoomBy(0.8);
      else if (e.key === "0") fit();
      else if (e.key === "1") actualSize();
      else if (e.key === "R") rotate(-1);
      else if (e.key === "r") rotate(1);
      else if (e.key.startsWith("Arrow")) {
        e.preventDefault();
        const step = 60;
        const v = stateRef.current.view;
        applyView({
          ...v,
          scale: v.scale ?? stateRef.current.fitScale,
          x: v.x + (e.key === "ArrowLeft" ? step : e.key === "ArrowRight" ? -step : 0),
          y: v.y + (e.key === "ArrowUp" ? step : e.key === "ArrowDown" ? -step : 0),
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose]);

  const stageCentreOffset = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { qx: 0, qy: 0 };
    return { qx: clientX - rect.left - rect.width / 2, qy: clientY - rect.top - rect.height / 2 };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!loaded || error) return;
    stageRef.current?.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const v = stateRef.current.view;
    if (pointersRef.current.size === 1) {
      gestureRef.current = {
        kind: "pan", startX: e.clientX, startY: e.clientY,
        startPanX: v.x, startPanY: v.y,
      };
    } else if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      if (a && b) {
        gestureRef.current = {
          kind: "pinch",
          startDist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
          startScale: stateRef.current.effectiveScale,
          startMidX: (a.x + b.x) / 2, startMidY: (a.y + b.y) / 2,
          startPanX: v.x, startPanY: v.y,
        };
      }
    }
    setInteracting(true);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gestureRef.current;
    const v = stateRef.current.view;
    if (!g) return;
    if (g.kind === "pan" && pointersRef.current.size === 1) {
      applyView({
        ...v,
        scale: v.scale ?? stateRef.current.fitScale,
        x: g.startPanX + (e.clientX - g.startX),
        y: g.startPanY + (e.clientY - g.startY),
      });
    } else if (g.kind === "pinch" && pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      if (!a || !b) return;
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const next = clamp(g.startScale * (dist / g.startDist), 0.02, 12);
      const ratio = next / g.startScale;
      const mid = stageCentreOffset((a.x + b.x) / 2, (a.y + b.y) / 2);
      const startMid = stageCentreOffset(g.startMidX, g.startMidY);
      applyView({
        ...v,
        scale: next,
        x: mid.qx - (startMid.qx - g.startPanX) * ratio,
        y: mid.qy - (startMid.qy - g.startPanY) * ratio,
      });
    }
  };

  const endPointer = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    const v = stateRef.current.view;
    if (pointersRef.current.size === 1) {
      // Pinch -> one finger left: restart pan from here, no jump.
      const [p] = [...pointersRef.current.values()];
      if (p) {
        gestureRef.current = {
          kind: "pan", startX: p.x, startY: p.y, startPanX: v.x, startPanY: v.y,
        };
      }
    } else if (pointersRef.current.size === 0) {
      gestureRef.current = null;
      setInteracting(false);
    }
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!loaded || error) return;
    const s = stateRef.current;
    if (s.view.scale !== null) { fit(); return; }
    const { qx, qy } = stageCentreOffset(e.clientX, e.clientY);
    zoomTo(s.fitScale < 1 ? 1 : s.fitScale * 2, qx, qy);
  };

  const percent = Math.round(effectiveScale * 100);

  return (
    <div className="fixed inset-0 z-50 flex h-dvh flex-col bg-black text-white"
      role="dialog" aria-modal="true" aria-label={`Full screen view of ${filename}`}>
      {/* Top bar: identity + controls. Wraps on narrow phones. */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-1"
        style={{ paddingTop: "max(env(safe-area-inset-top), 0.5rem)" }}>
        <div className="min-w-0 flex-1 basis-40">
          <p className="truncate text-sm font-medium">{filename}</p>
          <p className="truncate text-xs text-white/60">
            Original{natural ? ` · ${natural.w}×${natural.h}` : ""} · {sizeLabel}
            {view.rotation !== 0 ? ` · rotated ${view.rotation}°` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <ViewerBtn label="Zoom out" title="Zoom out (−)" onClick={() => zoomBy(0.8)}>
            <ZoomOut size={18} />
          </ViewerBtn>
          <ViewerBtn label="Zoom level, tap to fit" title="Zoom level — tap to fit"
            wide onClick={fit}>
            {percent}%
          </ViewerBtn>
          <ViewerBtn label="Zoom in" title="Zoom in (+)" onClick={() => zoomBy(1.25)}>
            <ZoomIn size={18} />
          </ViewerBtn>
          <ViewerBtn label="Rotate left" title="Rotate left (Shift+R)" onClick={() => rotate(-1)}>
            <RotateCcw size={18} />
          </ViewerBtn>
          <ViewerBtn label="Rotate right" title="Rotate right (R)" onClick={() => rotate(1)}>
            <RotateCw size={18} />
          </ViewerBtn>
          <ViewerBtn label="Fit to screen" title="Fit to screen (0)" wide
            pressed={view.scale === null} onClick={fit}>
            <Maximize2 size={16} /> Fit
          </ViewerBtn>
          <ViewerBtn label="Actual size (100%)" title="Actual size, 100% (1)" wide
            pressed={view.scale !== null && Math.abs(effectiveScale - 1) < 0.005}
            onClick={actualSize}>
            100%
          </ViewerBtn>
          <ViewerBtn label="Reset view"
            title="Reset view — fit to screen, 0° rotation, no pan"
            wide disabled={isDefaultView} onClick={reset}>
            <RefreshCcw size={16} /> Reset
          </ViewerBtn>
          <button type="button" aria-label="Close full screen view" title="Close (Esc)"
            autoFocus
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
            onClick={onClose}>
            <X size={19} />
          </button>
        </div>
      </div>

      {/* Stage */}
      <div ref={stageRef}
        className={`relative min-h-0 flex-1 touch-none overflow-hidden ${
          interacting ? "cursor-grabbing" : "cursor-grab"}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onDoubleClick={onDoubleClick}>
        {/* Proxy preview only while the original loads, labelled. */}
        {!loaded && !error && previewSrc && (
          <img src={previewSrc} alt="" aria-hidden="true" draggable={false}
            className="absolute inset-0 h-full w-full select-none object-contain opacity-70" />
        )}
        {!error && (
          <img src={src} alt={alt} draggable={false}
            className="absolute left-1/2 top-1/2 max-w-none select-none"
            style={natural ? {
              width: natural.w,
              height: natural.h,
              // Inline, not the max-w-none class: theme.css has an
              // unlayered `img { max-width: 100% }` rule, and unlayered
              // CSS beats Tailwind's layered utilities. That clamped
              // this element's width to the stage while its height
              // stayed at natural height, so the uniform fit scale
              // squeezed the image horizontally. maxWidth/maxHeight
              // none here keep the box at exact natural aspect; the
              // single uniform scale() below then letterboxes it.
              // objectFit contain is a second guard: even if the box
              // were ever constrained, content letterboxes, never
              // stretches.
              maxWidth: "none",
              maxHeight: "none",
              objectFit: "contain",
              opacity: loaded ? 1 : 0,
              transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${effectiveScale}) rotate(${view.rotation}deg)`,
              transition: interacting ? "none" : "transform 180ms ease-out",
            } : { opacity: 0, maxWidth: "none", maxHeight: "none", objectFit: "contain" }}
            onLoad={(e) => {
              setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
              setLoaded(true);
            }}
            onError={() => setError(true)} />
        )}
        {!loaded && !error && (
          <div className="absolute inset-x-0 bottom-4 flex justify-center" role="status">
            <span className="flex items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 text-xs text-white/85">
              <Loader2 size={14} className="animate-spin" />
              Loading original full-size image · {sizeLabel}
            </span>
          </div>
        )}
        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-sm text-white/85">
              The original image could not be loaded. The gallery preview is still available behind this viewer.
            </p>
            <button type="button"
              className="min-h-11 rounded-full bg-white/10 px-4 py-2 text-sm hover:bg-white/20"
              onClick={onClose}>
              Close viewer
            </button>
          </div>
        )}
      </div>

      <div className="shrink-0 px-3 pt-1 pb-safe">
        <p className="truncate pb-2 text-center text-[11px] text-white/50">
          Drag to pan · Scroll or pinch to zoom · Double-click toggles 100% / fit
        </p>
      </div>
    </div>
  );
}
