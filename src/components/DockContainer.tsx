// The floating capsule: horizontal wheel scrolling with inertia, pointer drag-and-drop reordering
// with spring transitions (persisted to SQLite), vertical drag to snap between the top and bottom
// screen edges, fullscreen slide-away, liquid-glass backdrop, and the right-click menu.

import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Languages,
  Layers,
  LayoutGrid,
  Maximize2,
  Palette,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PanelTop,
  Bug,
  Power,
  Ruler,
  Settings as SettingsIcon,
  Trash2,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { LiquidGlassCanvas } from "./LiquidGlassCanvas";
import { WindowsButton } from "./SystemMenu";
import { LiveIsland } from "./LiveIsland";
import { openSettings, WidgetBoundary } from "./ui";
import { createPortal } from "react-dom";
import { getHub, useHub } from "../engine/DataHub";
import { MATTE_THEMES, GLASS_TINTS, SIZE_ORDER, SIZES, THEMES, THEME_ORDER, concentric, frostPreset } from "../engine/ThemeEngine";
import { LANGUAGES, useI18n } from "../i18n";
import { pushDragCapture, useHitRegion } from "../lib/hitRegions";
import { GLASS_BULGE, MAG_HEADROOM, attachMagnifier } from "../lib/magnify";
import { patchSettings, useSettings } from "../lib/hooks";
import { acquireWinKey, broadcast, ipc, isExtraDock, subscribe, type HitRect } from "../lib/ipc";
import { uniqueDockControls } from "../lib/dockLayout";
import { setMiniPlayerSpot } from "../widgets/MediaController";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { SCROLL_BUTTON_SIZE, useDockScroll } from "./useDockScroll";
import { useAmbientColors } from "../lib/useAmbient";
import { getWidget, sanitizeLayout, widgetName } from "../widgets/WidgetRegistry";
import { SearchWidget } from "../widgets/SearchWidget";
import type { LayoutItem, Span } from "../types/orbit";
import { isRtl } from "../lib/rtl";

const SPRING = "transform 280ms cubic-bezier(0.2, 0.9, 0.3, 1.15)";

type Drag =
  | {
      kind: "reorder";
      id: string;
      from: number;
      to: number;
      dx: number;
      rects: DOMRect[];
      settling: boolean;
    }
  | { kind: "snap"; dy: number; screenY: number }
  /** The music tile pulled up out of the bar: released far enough, it becomes the floating player. */
  | { kind: "tear"; id: string; dx: number; dy: number; x: number; y: number };

/** How far the music tile must be pulled out of the bar to detach. */
const TEAR_DISTANCE = 50;
/** A left / right dock is this much thicker than the size preset's horizontal bar. */
const SIDE_SCALE = 1.25;
/** Live glass still without a desktop frame after this long: no capture on this PC, show the readable smoke. */
const FIRST_FRAME_WAIT = 2500;
/** The pill's side that faces the screen centre, per docked edge. */
const INNER_SIDE = { bottom: "top", top: "bottom", left: "right", right: "left" } as const;

/** Preview of the floating player under the cursor while the music tile is pulled out (fixed: never clipped). */
function TearGhost(props: { x: number; y: number; out: boolean }) {
  const media = useHub((s) => s.media);
  return createPortal(
    <div
      aria-hidden
      className="pointer-events-none fixed z-[200] flex items-center gap-2.5 overflow-hidden rounded-[14px] ps-2.5 pe-3"
      style={{
        left: props.x - 165,
        top: props.y - 30,
        width: 330,
        height: 60,
        background: "rgb(22 22 26 / 0.94)",
        border: "1px solid rgb(255 255 255 / 0.1)",
        color: "#fff",
        opacity: props.out ? 0.95 : 0.6,
        transform: `scale(${props.out ? 1 : 0.9})`,
        transition: "opacity 140ms ease, transform 140ms ease",
        boxShadow: "0 10px 28px rgb(0 0 0 / 0.45)",
      }}
    >
      <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-[8px]" style={{ background: "rgb(255 255 255 / 0.08)" }}>
        {media.thumbnail && <img src={media.thumbnail} alt="" className="h-full w-full object-cover" draggable={false} />}
      </div>
      <div className="min-w-0 flex-1 leading-tight">
        <div className="truncate text-[13px] font-semibold">{media.title}</div>
        <div className="truncate text-[11.5px]" style={{ color: "rgb(255 255 255 / 0.6)" }}>{media.artist}</div>
      </div>
    </div>,
    document.body,
  );
}

/** Same rule as the backend's snap_to_cursor: upper half of the monitor -> top edge. */
function edgeForScreenY(screenY: number): "top" | "bottom" {
  const scr = window.screen as Screen & { availTop?: number };
  const top = scr.availTop ?? 0;
  return screenY < top + scr.height / 2 ? "top" : "bottom";
}

interface Pending {
  x: number;
  y: number;
  pointerId: number;
  itemId: string | null;
  started: boolean;
  release: (() => void) | null;
}

function swallowNextClick(): void {
  const stop = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  window.setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 400);
}

const SEARCH_PALETTE: LayoutItem = { instanceId: "search-palette", widgetId: "search", span: "1x1" };

export function DockContainer() {
  const settings = useSettings();
  const i18n = useI18n();
  const { t } = i18n;
  const position = useHub((s) => s.position);
  // Left / right: a column as thin as the bar is tall, square tiles, like a taskbar docked to a side.
  const vertical = position === "left" || position === "right";
  const fullscreen = useHub((s) => s.fullscreen);
  // « Distance du bord »: the backend sized the window with this margin (`dock:layout`), the setting until it says.
  // « Pleine largeur »: a top / bottom bar across the whole edge, flush with it, square corners (like the taskbar).
  const full = !vertical && (settings?.fullWidth ?? false);
  const edgeGap = useHub((s) => s.dockLayout?.edgeMargin) ?? (full ? 0 : settings?.dockOffset ?? 10);
  const [layout, setLayout] = useState<LayoutItem[] | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [instant, setInstant] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; instanceId: string | null } | null>(null);
  const [glassActive, setGlassActive] = useState(false);

  const pillRef = useRef<HTMLDivElement | null>(null);

  // Alt+Space on a dock with no Search widget shown: the search opens as a palette over the bar.
  const [searchPalette, setSearchPalette] = useState(false);
  const hasSearch = !!layout?.some((i) => i.widgetId === "search") && !settings?.disabledModules?.includes("search");
  const winSearch = !isExtraDock && layout !== null && !hasSearch && settings?.winKeySearch && !settings.winKeyMenu;
  useEffect(() => {
    if (!winSearch) return;
    const release = acquireWinKey();
    const off = subscribe("winkey:press", () => setSearchPalette((open) => !open));
    return () => { off(); release(); };
  }, [winSearch]);
  useEffect(
    () =>
      subscribe("search:summon", (label) => {
        if (label === getCurrentWindow().label && !hasSearch) setSearchPalette(true);
      }),
    [hasSearch],
  );

  // The floating music player was dropped: any overlap with the bar (generous margin) takes it back, and so
  // does a drop anywhere along the docked screen edge (the bar may be slid away by auto-hide).
  useEffect(
    () =>
      subscribe("miniplayer:dropped", (drop) => {
        const pill = pillRef.current?.getBoundingClientRect();
        if (!pill) return;
        void getCurrentWindow()
          .innerPosition()
          .then((origin) => {
            const dpr = window.devicePixelRatio || 1;
            const m = { left: (drop.x - origin.x) / dpr, top: (drop.y - origin.y) / dpr, right: (drop.x + drop.width - origin.x) / dpr, bottom: (drop.y + drop.height - origin.y) / dpr };
            const slack = 80;
            const overlaps = (r: { left: number; top: number; right: number; bottom: number }) => m.left < r.right && m.right > r.left && m.top < r.bottom && m.bottom > r.top;
            const nearBar = overlaps({ left: pill.left - slack, top: pill.top - slack, right: pill.right + slack, bottom: pill.bottom + slack });
            // Dropped anywhere close to the docked screen edge (bar visible or slid away): back in the dock.
            const band = 220;
            const edge = positionRef.current;
            const atEdge =
              edge === "bottom" ? m.bottom > window.innerHeight - band
              : edge === "top" ? m.top < band
              : edge === "left" ? m.left < band
              : m.right > window.innerWidth - band;
            if (nearBar || atEdge) void broadcast("miniplayer:attach", null);
          })
          .catch(() => undefined);
      }),
    [],
  );
  const { scrollRef, edges, onWheel, page, revealOnAdd } = useDockScroll(vertical, i18n.lang);
  // Magnification: label pill + a hit region that also covers the headroom while icons are grown.
  const magLabelRef = useRef<HTMLDivElement | null>(null);
  const headroomRef = useRef<HTMLDivElement | null>(null);
  const [magnifying, setMagnifying] = useState(false);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const pending = useRef<Pending | null>(null);
  const finishRef = useRef<(e?: { pointerId: number; screenX: number; screenY: number }) => void>(() => undefined);

  // The exclusive session host treats this region as proof that the dock
  // rendered. An empty shell while settings or layout are loading cannot qualify.
  useHitRegion(pillRef, !fullscreen && settings !== null && layout !== null);
  useHitRegion(headroomRef, !fullscreen && magnifying);

  const theme = THEMES[settings?.theme ?? "liquid-glass"] ?? THEMES["liquid-glass"];
  const size = SIZES[settings?.size ?? "medium"];
  // Mode Clear: no bar surface (and no glass capture), every widget floats in its own capsule.
  const clear = settings?.clearMode ?? false;
  // « Effet de bulle »: solid themes also run the shader (over a flat colour) so their capsule can swell.
  const bulgeOn = settings?.glassBulge ?? true;
  // Fully transparent: no shader at all (it would paint a capsule), so no capture and no bulge either.
  const glass = !clear && theme.id !== "transparent" && (theme.usesGlassShader || bulgeOn);
  // Extra docks paint the theme's surface unless « Verre liquide sur tous les écrans » gives them their own capture.
  // Snapshot mode (« Visible dans les captures ») has none for them (extra_loop): waiting for a frame left them on the
  // CSS fallback, without the shader and its bulge.
  const liveHere = !isExtraDock || ((settings?.glassAllMonitors ?? false) && !(settings?.captureVisible ?? false));
  const solid = theme.usesGlassShader && liveHere ? undefined : theme.surface;
  const music = useAmbientColors(settings?.musicAmbiance ?? false);
  // Matte themes keep the bulge but use the surface colour directly
  // with no tint, rim, glint or haze.
  const flat = MATTE_THEMES.includes(theme.id);
  // Cover-art colours while music plays (Ambiance Musique), the chosen glass tint otherwise.
  // Flat themes take no glass tint; with Ambiance Musique the cover colours glow over their tile (CSS .lb-ambient),
  // the shader still paints the tile flat.
  const ambient = flat ? (music.length > 0 ? music : GLASS_TINTS.clear) : music.length > 0 ? music : (GLASS_TINTS[settings?.glassTint ?? "clear"] ?? GLASS_TINTS.clear);
  // Inverted on purpose (user request): the slider at 50 % gives the 200 % effect and the reverse; the label is unchanged.
  const refraction = 1 / Math.min(2, Math.max(0.5, settings?.glassRefraction ?? 1));
  const frost = useMemo(() => {
    const preset = frostPreset(settings?.theme, settings?.glassFrostLevel);
    const pure = flat ? { rim: 0, pure: 1 } : {};
    // « Contour » off: no specular rim line round the glass either.
    const rim = settings?.barOutline === false ? { rim: 0 } : {};
    return { ...preset, refraction: preset.refraction * refraction, ...pure, ...rim };
  }, [settings?.theme, settings?.glassFrostLevel, refraction, flat, settings?.barOutline]);
  // Settings › Apparence dial; cards stay concentric (radius − padding − 1, never below 8).
  // Never rounder than a full capsule: the SDF and the concentric cards both assume r <= height / 2.
  const dockRadius = full ? 0 : Math.min(settings?.dockRadius ?? size.radius, size.height / 2);

  useEffect(() => {
    if (clear) setGlassActive(false);
  }, [clear]);

  // Until the first desktop frame the bar wears its theme tint: the dark smoke read as a black bar for a second or
  // two on slow PCs (#10). It comes only when no frame arrives at all (no capture), so the text stays readable.
  const [frameLate, setFrameLate] = useState(false);
  useEffect(() => {
    setFrameLate(false);
    if (!glass || solid) return;
    const t = window.setTimeout(() => setFrameLate(true), FIRST_FRAME_WAIT);
    return () => window.clearTimeout(t);
  }, [glass, solid]);

  // ------------------------------------------------------------ layout load / sync / persist

  useEffect(() => {
    void ipc.getLayout().then((stored) => {
      const clean = sanitizeLayout(stored);
      setLayout(clean);
      // Existing layouts are deduplicated on read and saved on the next edit.
      // A second monitor must not overwrite edits with a stale copy.
      if (!isExtraDock && !stored) void ipc.saveLayout(clean);
    });
    return subscribe("layout:changed", ({ source, layout: next }) => {
      if (source === getCurrentWindow().label) return;
      const clean = sanitizeLayout(next);
      const prepended = clean[0]?.widgetId === "apps" && !itemRefs.current.has(clean[0].instanceId);
      const added = prepended ? clean[0] : clean.at(-1);
      const show = source === "picker" && added && !itemRefs.current.has(added.instanceId);
      revealOnAdd.current = show ? (prepended ? "start" : "end") : null;
      setLayout(clean);
    });
  }, []);

  const persist = useCallback((items: LayoutItem[]) => {
    const next = uniqueDockControls(items);
    setLayout(next);
    void ipc.saveLayout(next);
  }, []);

  // ------------------------------------------------------------ liquid glass capture rect

  useEffect(() => {
    if (!glass || !liveHere) return;
    const pill = pillRef.current;
    if (!pill) return;
    let sent: number[] | null = null;
    const report = (force = false) => {
      // Nothing is captured while hidden behind a fullscreen app.
      if (getHub().fullscreen) return;
      // Sliding in / out or snap-dragged, the pill is not where it rests: its transformed box sent a wrong capture
      // rect for up to 2 s. Skipped; `transitionend` reports the resting box.
      if (!new DOMMatrixReadOnly(getComputedStyle(pill).transform).isIdentity) return;
      const dpr = window.devicePixelRatio || 1;
      const r = pill.getBoundingClientRect();
      const next: HitRect = [r.left * dpr, r.top * dpr, r.width * dpr, r.height * dpr];
      // Each new rect forces a full re-capture: sub-4 px jitter is not worth one, the 2 s tick still lands it exactly.
      const last = sent;
      if (!force && last && next.every((v, i) => Math.abs(v - last[i]) < 4)) return;
      sent = next;
      void ipc.setGlassRect(next).catch(() => undefined);
    };
    const settled = (e: TransitionEvent) => {
      if (e.target === pill && e.propertyName === "transform") report();
    };
    const ro = new ResizeObserver(() => report());
    ro.observe(pill);
    report();
    pill.addEventListener("transitionend", settled);
    const off = subscribe("dock:layout", () => window.setTimeout(() => report(), 50));
    const t = window.setInterval(() => report(true), 2000);
    return () => {
      ro.disconnect();
      pill.removeEventListener("transitionend", settled);
      off();
      window.clearInterval(t);
    };
  }, [glass, liveHere, position, settings?.size]);

  function scrollButton(forward: boolean) {
    if (!edges) return null;
    const Arrow = vertical ? (forward ? ChevronDown : ChevronUp) : (forward !== isRtl() ? ChevronRight : ChevronLeft);
    const label = t(forward ? "common.next" : "common.previous");
    return (
      <button
        type="button"
        data-no-drag
        className="lb-scroll-button lb-focus"
        style={{ flexBasis: SCROLL_BUTTON_SIZE }}
        aria-label={label}
        title={label}
        disabled={!edges.includes(forward ? "end" : "start")}
        onClick={() => page(forward)}
      >
        <Arrow size={15} strokeWidth={2.2} aria-hidden />
      </button>
    );
  }

  // ------------------------------------------------------------ pointer: reorder & edge snap

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, [data-no-drag]")) return;
    // An app icon moves on its own (PinnedRunningApps); a vertical pull on it still snaps the dock.
    const itemEl = target.closest("[data-app-id]") ? null : target.closest<HTMLElement>("[data-instance]");
    pending.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId, itemId: itemEl?.dataset.instance ?? null, started: false, release: null };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = pending.current;
    // A side dock is placed from Settings / the menu: no reorder or edge-snap drags there.
    if (!p || !layout || vertical) return;
    // No button down: the release went elsewhere. Cancel instead of letting a hover start (or keep) a drag.
    if ((e.buttons & 1) === 0) {
      if (p.started) finishPointer();
      else pending.current = null;
      return;
    }
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;

    if (!p.started) {
      const horizontal = Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy) * 1.2;
      const vertical = Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx);
      if (!horizontal && !vertical) return;
      p.started = true;
      // A drag whose pointerup never reaches the pill (capture lost, window blurred) still ends.
      p.release = pushDragCapture((ev) => finishRef.current(ev instanceof PointerEvent ? ev : undefined));
      pillRef.current?.setPointerCapture(e.pointerId);
      const tearable = vertical && p.itemId && layout.find((it) => it.instanceId === p.itemId)?.widgetId === "media";
      if (tearable && p.itemId) {
        setDrag({ kind: "tear", id: p.itemId, dx, dy, x: e.clientX, y: e.clientY });
      } else if (horizontal && p.itemId) {
        const rects = layout.map((it) => itemRefs.current.get(it.instanceId)?.getBoundingClientRect() ?? new DOMRect());
        const from = layout.findIndex((it) => it.instanceId === p.itemId);
        setDrag({ kind: "reorder", id: p.itemId, from, to: from, dx, rects, settling: false });
      } else if (vertical) {
        setDrag({ kind: "snap", dy, screenY: e.screenY });
      } else {
        // Horizontal drag on the pill background: nothing to reorder.
        p.release();
        pending.current = null;
      }
      return;
    }

    setDrag((d) => {
      if (!d) return d;
      if (d.kind === "snap") return { ...d, dy, screenY: e.screenY };
      if (d.kind === "tear") return { ...d, dx, dy, x: e.clientX, y: e.clientY };
      if (d.settling) return d;
      const dragged = d.rects[d.from];
      const center = dragged.left + dragged.width / 2 + dx;
      // Items before the dragged one in layout order: left of it in LTR, right of it in RTL.
      const rtl = isRtl();
      let to = 0;
      d.rects.forEach((r, i) => {
        const mid = r.left + r.width / 2;
        if (i !== d.from && (rtl ? mid > center : mid < center)) to += 1;
      });
      return { ...d, dx, to };
    });
  };

  // No event: the drag was cut short (window blur, watchdog); it is cancelled rather than dropped somewhere.
  const finishPointer = (e?: { pointerId: number; screenX: number; screenY: number }) => {
    const p = pending.current;
    pending.current = null;
    if (!p?.started) return;
    swallowNextClick();
    try {
      if (e) pillRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* capture already released */
    }
    const current = drag;
    if (current?.kind === "tear") {
      setDrag(null);
      p.release?.();
      if (e && Math.abs(current.dy) > TEAR_DISTANCE) {
        // Open under the cursor, kept above the bottom drop zone so it does not dock straight back.
        const dpr = window.devicePixelRatio || 1;
        const y = Math.min(e.screenY - 30, window.screen.height - 320);
        setMiniPlayerSpot((e.screenX - 165) * dpr, y * dpr);
        void broadcast("miniplayer:detach", null);
      }
      return;
    }
    if (current?.kind === "snap") {
      setDrag(null);
      p.release?.();
      if (e && Math.abs(current.dy) > 40) void ipc.snapDockToCursor().catch(() => undefined);
      return;
    }
    if (current?.kind === "reorder" && layout) {
      const { from, to, rects } = current;
      const width = rects[from].width;
      // Moving toward the screen's right: the item ends flush with the target's right edge.
      const rightward = isRtl() ? to < from : to > from;
      const finalLeft = to === from ? rects[from].left : rightward ? rects[to].right - width : rects[to].left;
      setDrag({ ...current, dx: finalLeft - rects[from].left, settling: true });
      window.setTimeout(() => {
        const next = [...layout];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        setInstant(true);
        setDrag(null);
        if (from !== to) persist(next);
        requestAnimationFrame(() => requestAnimationFrame(() => setInstant(false)));
        p.release?.();
      }, 190);
      return;
    }
    p.release?.();
    setDrag(null);
  };
  finishRef.current = finishPointer;

  const itemStyle = (index: number, id: string): CSSProperties => {
    // The tile stays in place, faded: the bar's scroller would clip it once out; the ghost below follows the cursor.
    if (drag?.kind === "tear" && id === drag.id) return { opacity: 0.35, transition: "opacity 120ms ease" };
    if (!drag || drag.kind !== "reorder") return { transition: instant ? "none" : SPRING };
    if (id === drag.id) {
      return {
        transform: `translateX(${drag.dx}px) scale(${drag.settling ? 1 : 1.04})`,
        transition: drag.settling ? "transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)" : "none",
        zIndex: 10,
        filter: drag.settling ? undefined : "drop-shadow(0 6px 14px rgba(0,0,0,0.35))",
      };
    }
    // Neighbours make room toward the dragged item's old slot: leftward in LTR, rightward in RTL.
    const shift = (drag.rects[drag.from].width + size.gap) * (isRtl() ? -1 : 1);
    let offset = 0;
    if (drag.from < drag.to && index > drag.from && index <= drag.to) offset = -shift;
    if (drag.from > drag.to && index >= drag.to && index < drag.from) offset = shift;
    return { transform: `translateX(${offset}px)`, transition: SPRING };
  };

  // ------------------------------------------------------------ context menu

  const menuItems = (instanceId: string | null): MenuItem[] => {
    const items: MenuItem[] = [];
    const inst = instanceId ? layout?.find((l) => l.instanceId === instanceId) : undefined;
    const def = inst ? getWidget(inst.widgetId) : undefined;
    if (inst && def && layout) {
      const name = widgetName(def, i18n);
      if (def.sizes.length > 1) {
        items.push({
          id: "size",
          label: t("menu.widgetSize", { name }),
          icon: Maximize2,
          submenu: def.sizes.map((s: Span) => ({
            id: `size-${s}`,
            label: s,
            checked: inst.span === s,
            onSelect: () => persist(layout.map((l) => (l.instanceId === inst.instanceId ? { ...l, span: s } : l))),
          })),
        });
      }
      items.push({
        id: "remove",
        label: t("menu.removeWidget", { name }),
        icon: Trash2,
        danger: true,
        onSelect: () => persist(layout.filter((l) => l.instanceId !== inst.instanceId)),
      });
    }
    items.push(
      { id: "add", label: t("menu.addWidgets"), icon: LayoutGrid, separatorBefore: items.length > 0, onSelect: () => void ipc.openWindow("picker") },
      {
        id: "style",
        label: t("menu.style"),
        icon: Palette,
        submenu: THEME_ORDER.map((id) => ({
          id: `theme-${id}`,
          label: t(`theme.${id}.name`),
          checked: settings?.theme === id,
          onSelect: () => void patchSettings((s) => ({ ...s, theme: id })),
        })),
      },
      {
        id: "dock-size",
        label: t("menu.size"),
        icon: Ruler,
        submenu: SIZE_ORDER.map((sz) => ({
          id: `dock-size-${sz}`,
          label: t(`size.${sz}`),
          checked: settings?.size === sz,
          onSelect: () => void patchSettings((s) => ({ ...s, size: sz })),
        })),
      },
      {
        id: "position",
        label: t("menu.position"),
        icon: Layers,
        submenu: [
          { id: "pos-bottom", label: t("menu.bottom"), icon: PanelBottom, checked: position === "bottom", onSelect: () => void ipc.setDockPosition("bottom") },
          { id: "pos-top", label: t("menu.top"), icon: PanelTop, checked: position === "top", onSelect: () => void ipc.setDockPosition("top") },
          { id: "pos-left", label: t("menu.left"), icon: PanelLeft, checked: position === "left", onSelect: () => void ipc.setDockPosition("left") },
          { id: "pos-right", label: t("menu.right"), icon: PanelRight, checked: position === "right", onSelect: () => void ipc.setDockPosition("right") },
        ],
      },
      {
        id: "language",
        label: t("menu.language"),
        icon: Languages,
        submenu: LANGUAGES.map((l) => ({
          id: `lang-${l.id}`,
          label: l.label,
          checked: i18n.lang === l.id,
          onSelect: () => void patchSettings((s) => ({ ...s, language: l.id })),
        })),
      },
      { id: "automations", label: t("menu.automations"), icon: Zap, onSelect: () => openSettings("automations") },
      { id: "settings", label: t("menu.settings"), icon: SettingsIcon, onSelect: () => openSettings("general") },
      // The snapshot is taken now, before Settings opens over the dock's state.
      { id: "report", label: t("report.title"), icon: Bug, onSelect: () => void ipc.openBugReport() },
      { id: "quit", label: t("menu.quit"), icon: Power, danger: true, separatorBefore: true, onSelect: () => void ipc.restoreTaskbarAndQuit() },
    );
    return items;
  };

  const positionRef = useRef(position);
  positionRef.current = position;
  // The glass capsule swells over the hovered icon only while the shader is live; elsewhere the
  // icons must fit the rigid capsule.
  const bulgeRef = useRef(0);
  bulgeRef.current = glass && glassActive && bulgeOn ? GLASS_BULGE : 0;
  useEffect(() => {
    const pill = pillRef.current;
    if (!pill) return;
    return attachMagnifier(pill, {
      edge: () => positionRef.current,
      bulge: () => bulgeRef.current,
      label: magLabelRef.current,
      onActiveChange: setMagnifying,
    });
  }, []);

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const itemEl = (e.target as HTMLElement).closest<HTMLElement>("[data-instance]");
    setMenu({ x: e.clientX, y: e.clientY, instanceId: itemEl?.dataset.instance ?? null });
  };

  // ------------------------------------------------------------ render

  const hidden = fullscreen;
  const snapDy = drag?.kind === "snap" ? drag.dy : 0;
  const ambientVars = Object.fromEntries([0, 1, 2].map((i) => [`--lb-amb-${i + 1}`, ambient[i] ?? ambient[0] ?? "transparent"]));
  const pillStyle: CSSProperties = {
    ...ambientVars,
    ["--lb-radius" as string]: `${dockRadius}px`,
    ["--lb-card-radius" as string]: `${concentric(dockRadius, size.padding)}px`,
    // Side dock: 25 % thicker than the preset (square tiles and icons grow with it; Large = 65 px, inside
    // the backend's 80 px VERTICAL_THICKNESS column).
    ...(vertical && { ["--lb-height" as string]: `${size.height * SIDE_SCALE}px`, ["--lb-icon" as string]: `${Math.round(size.icon * SIDE_SCALE)}px` }),
    height: vertical ? undefined : "var(--lb-height)",
    width: vertical ? "var(--lb-height)" : full ? "100%" : undefined,
    justifyContent: full ? "center" : undefined,
    padding: vertical ? "var(--lb-padding-x) var(--lb-padding)" : "var(--lb-padding) var(--lb-padding-x)",
    // Leave room for the absolute Show Desktop button on a full-width bar.
    ...(full && { paddingInline: "max(16px, var(--lb-padding-x))" }),
    maxWidth: "100%",
    maxHeight: "100%",
    // Exit: quick ease-in sink toward the edge with a soft blur (done before the backend's 300 ms
    // SW_HIDE). Entry: slightly longer rise with a small overshoot, scaled from the docked edge.
    transform: hidden
      ? vertical
        ? `translateX(${position === "right" ? 110 : -110}%) scale(0.94)`
        : `translateY(${position === "bottom" ? 110 : -110}%) scale(0.94)`
      : `translateY(${snapDy}px)`,
    transformOrigin: { bottom: "50% 100%", top: "50% 0%", left: "0% 50%", right: "100% 50%" }[position],
    opacity: hidden ? 0 : 1,
    filter: hidden ? "blur(6px)" : "none",
    transition:
      drag?.kind === "snap"
        ? "none"
        : `${
            hidden
              ? "transform 260ms cubic-bezier(0.4, 0, 1, 1), opacity 220ms ease-in, filter 220ms ease-in"
              : "transform 460ms cubic-bezier(0.22, 1.18, 0.36, 1), opacity 260ms ease-out, filter 320ms ease-out"
          }, background-color 220ms ease, border-color 220ms ease, box-shadow 220ms ease, --lb-amb-1 600ms ease, --lb-amb-2 600ms ease, --lb-amb-3 600ms ease`,
    background: glass ? (glassActive ? "transparent" : solid || !frameLate ? undefined : "rgba(22, 22, 26, 0.72)") : undefined,
    // The shader paints its own rim light; the CSS border is only for the fallback surface.
    borderColor: glass && glassActive ? "transparent" : undefined,
    backdropFilter: theme.usesGlassShader ? "none" : undefined,
  };

  const snapTarget = drag?.kind === "snap" && Math.abs(drag.dy) > 40 ? edgeForScreenY(drag.screenY) : null;

  return (
    // Full-window wrapper: never a click target itself (only the pill and its flyouts take the pointer).
    <div
      className="pointer-events-none flex h-full w-full justify-center"
      style={{
        alignItems: vertical ? "center" : position === "bottom" ? "flex-end" : "flex-start",
        justifyContent: vertical ? (position === "left" ? "flex-start" : "flex-end") : undefined,
        paddingBottom: position === "bottom" ? edgeGap : 0,
        paddingTop: position === "top" ? edgeGap : 0,
        paddingLeft: position === "left" ? edgeGap : 0,
        paddingRight: position === "right" ? edgeGap : 0,
      }}
    >
      <div
        ref={pillRef}
        className={`lb-pill pointer-events-auto relative flex items-center${vertical ? " flex-col" : ""}${clear ? " lb-clear" : ""}`}
        data-orient={vertical ? "vertical" : undefined}
        data-full={full ? position : undefined}
        data-outline={settings?.barOutline === false ? "off" : undefined}
        data-ambient={ambient.length > 0 ? "on" : "off"}
        data-glass={glass && glassActive ? (solid ? "solid" : "live") : undefined}
        style={pillStyle}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onContextMenu={onContextMenu}
      >
        {glass && (
          <LiquidGlassCanvas
            key={solid ? "solid" : "live"}
            radius={dockRadius}
            frost={frost}
            ambient={flat ? GLASS_TINTS.clear : solid ? music : ambient}
            tintFill={music.length > 0 ? 0 : 1}
            bulge={bulgeOn}
            solid={solid}
            onActiveChange={setGlassActive}
          />
        )}
        {/* Ambiance Musique: diffuse cover-tinted light inside the bar (fades out with no music). */}
        <div aria-hidden className="lb-ambient" />
        <div
          ref={headroomRef}
          aria-hidden
          className={`pointer-events-none absolute ${vertical ? "inset-y-0" : "inset-x-0"}`}
          // Toward the screen centre only: below a bottom dock it covered the strip down to the screen edge, where
          // nothing of ours is drawn and a maximized browser keeps its video controls.
          style={{ [position]: 0, [INNER_SIDE[position]]: -MAG_HEADROOM }}
        />
        <WindowsButton />
        <LiveIsland position={position} />
        <div ref={magLabelRef} className="lb-mag-label" style={position === "bottom" ? { bottom: `calc(100% + ${MAG_HEADROOM}px)` } : { top: `calc(100% + ${MAG_HEADROOM}px)` }} />
        {scrollButton(false)}
        {/* Vertical headroom inside the horizontal scroller so magnified icons are not clipped. */}
        <div
          ref={scrollRef}
          data-fade={edges || undefined}
          className={`lb-strip lb-noscroll relative flex items-center ${vertical ? "min-h-0 flex-col overflow-y-auto" : "min-w-0 overflow-x-auto"}`}
          style={
            vertical
              ? { gap: "var(--lb-gap)", width: `calc(100% + ${2 * MAG_HEADROOM}px)`, paddingInline: MAG_HEADROOM, marginInline: -MAG_HEADROOM }
              : { gap: "var(--lb-gap)", height: `calc(100% + ${2 * MAG_HEADROOM}px)`, paddingBlock: MAG_HEADROOM, marginBlock: -MAG_HEADROOM }
          }
        >
          {(layout ?? []).map((item, index) => {
            const def = getWidget(item.widgetId);
            if (!def || settings?.disabledModules?.includes(def.id)) return null;
            // Side dock: every tile at 1x1; widgets that only exist wide stay in the layout but are not shown.
            const span = !vertical || item.span === "auto" ? item.span : def.sizes.includes("1x1") ? "1x1" : null;
            if (!span) return null;
            const Component = def.component;
            return (
              <div
                key={item.instanceId}
                data-instance={item.instanceId}
                data-widget={item.widgetId}
                ref={(el) => {
                  if (el) itemRefs.current.set(item.instanceId, el);
                  else itemRefs.current.delete(item.instanceId);
                }}
                className={`relative flex shrink-0 items-center ${vertical ? "w-full justify-center" : "h-full"}`}
                style={itemStyle(index, item.instanceId)}
              >
                <WidgetBoundary span={span}>
                  <Component instance={item} span={span} />
                </WidgetBoundary>
              </div>
            );
          })}
          {layout && layout.length === 0 && (
            <button className="lb-card flex h-full items-center gap-2 border-none px-4" onClick={() => void ipc.openWindow("picker")}>
              <LayoutGrid size={15} /> {t("dock.addWidgets")}
            </button>
          )}
        </div>
        {scrollButton(true)}
        {/* Thin « show desktop » strip at the end of the bar (right / bottom), like Windows: Windows' own toggle, like Win+D. */}
        <button
          className="lb-desktop-strip lb-focus"
          onClick={() => void ipc.openWinxItem("desktop").catch(() => undefined)}
          aria-label={t("dock.showDesktop")}
          title={t("dock.showDesktop")}
        />
        {drag?.kind === "tear" && <TearGhost x={drag.x} y={drag.y} out={Math.abs(drag.dy) > TEAR_DISTANCE} />}
        {snapTarget && snapTarget !== position && (
          <div
            className="lb-menu pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap px-3 py-1.5"
            style={position === "bottom" ? { bottom: "calc(100% + 10px)" } : { top: "calc(100% + 10px)" }}
          >
            {snapTarget === "top" ? t("dock.releaseTop") : t("dock.releaseBottom")}
          </div>
        )}
      </div>
      {searchPalette && !hasSearch && (
        <SearchWidget instance={SEARCH_PALETTE} span="1x1" palette={{ anchor: pillRef, onClose: () => setSearchPalette(false) }} />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.instanceId)}
          preferUp={position === "bottom"}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
