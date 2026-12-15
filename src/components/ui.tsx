// Shared visual primitives for widgets.

import { Component, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Settings2 } from "lucide-react";
import { useHitRegion } from "../lib/hitRegions";
import { ipc } from "../lib/ipc";
import { useI18n } from "../i18n";
import { usePreview } from "../lib/hooks";
import { useHub } from "../engine/DataHub";
import { clamp } from "../lib/format";
import { noteAction } from "../lib/reportErrors";
import type { ProviderId, Span } from "../types/orbit";

export function spanCss(span: Span): CSSProperties {
  const units = span === "1x1" ? 1 : span === "2x1" ? 2 : span === "3x1" ? 3 : 0;
  const height = "var(--lb-cell)";
  if (!units) return { height };
  return { width: `calc(var(--lb-unit) * ${units} + var(--lb-gap) * ${units - 1})`, height };
}

/**
 * Top-left of a `w`×`h` card opening beside `r` on the screen-centre side of a left / right dock,
 * vertically centred on it and clamped to the window (nothing clips off-screen).
 */
export function placeBeside(r: DOMRect, w: number, h: number, position: "left" | "right", gap = 10): { left: number; top: number } {
  const left = position === "left" ? r.right + gap : r.left - gap - w;
  return {
    left: clamp(left, 8, window.innerWidth - w - 8),
    top: clamp(r.top + r.height / 2 - h / 2, 8, window.innerHeight - h - 8),
  };
}

export function WidgetCard(props: {
  span: Span;
  children: ReactNode;
  onClick?: () => void;
  onWheel?: (e: React.WheelEvent) => void;
  className?: string;
  title?: string;
  cardRef?: RefObject<HTMLDivElement | null>;
  padded?: boolean;
  /** Highlight (AI quota warnings): amber ring for "warn", red for "critical". */
  alert?: "warn" | "critical" | null;
  /** Fit the 1x1 capsule to an icon or to an icon with its value. */
  fit?: "icon" | "value";
}) {
  const { span, children, onClick, onWheel, className = "", title, cardRef, padded = true, alert } = props;
  const fit = span === "1x1" ? props.fit : undefined;
  return (
    <div
      ref={cardRef}
      title={title}
      onClick={onClick}
      onWheel={onWheel}
      data-alert={alert ?? undefined}
      data-fit={fit}
      data-span={span}
      className={`lb-card relative flex shrink-0 items-center overflow-hidden ${padded && !fit ? "lb-padded" : ""} ${className}`}
      style={fit ? { height: spanCss(span).height } : spanCss(span)}
    >
      {children}
    </div>
  );
}

type BoundaryProps = { span: Span; resetKey: unknown; children: ReactNode };

/** A widget that throws while rendering becomes a warning tile (right-click still removes it); React would unmount the whole dock. */
class Boundary extends Component<BoundaryProps, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidUpdate(prev: BoundaryProps) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <WidgetCard span={this.props.span} title={this.state.error.message} className="justify-center">
        <AlertTriangle size={15} strokeWidth={2.4} style={{ color: "var(--lb-amber)" }} />
      </WidgetCard>
    );
  }
}

export function WidgetBoundary(props: { span: Span; children: ReactNode }) {
  // A settings change is what usually fixes a broken widget (a bad time zone): it retries then.
  const settings = useHub((s) => s.settings);
  return (
    <Boundary span={props.span} resetKey={settings}>
      {props.children}
    </Boundary>
  );
}

/**
 * A live value inside a capsule that hugs its content (`WidgetCard fit`): the slot keeps the width of `widest`, so
 * 9 % -> 12 % -> 100 % never resizes the capsule, the dock pill and its glass canvas (each resize re-captured the backdrop).
 */
export function StableValue(props: { widest: ReactNode; children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <span className={`lb-stable inline-grid text-end ${props.className ?? ""}`} style={props.style}>
      <span aria-hidden className="invisible [grid-area:1/1]">{props.widest}</span>
      <span className="truncate [grid-area:1/1]">{props.children}</span>
    </span>
  );
}

export function ProgressBar(props: { value: number; color?: string; height?: number; className?: string }) {
  const { value, color = "var(--lb-accent)", height = 4, className = "" } = props;
  return (
    <div className={`w-full overflow-hidden rounded-full ${className}`} style={{ height, background: "var(--lb-track)" }}>
      <div
        className="h-full rounded-full"
        style={{ width: `${clamp(value, 0, 100)}%`, background: color, transition: "width 600ms cubic-bezier(0.2, 0.8, 0.2, 1)" }}
      />
    </div>
  );
}

export function usageColor(percent: number, base = "var(--lb-green)"): string {
  if (percent >= 90) return "var(--lb-red)";
  if (percent >= 70) return "var(--lb-amber)";
  return base;
}

export function Sparkline(props: { values: number[]; width: number; height: number; color?: string; fill?: boolean; max?: number }) {
  const { values, width, height, color = "var(--lb-accent)", fill = true, max } = props;
  if (values.length < 2) return <svg width={width} height={height} aria-hidden />;
  const hi = max ?? Math.max(...values, 1e-9);
  const lo = max !== undefined ? 0 : Math.min(...values, 0);
  const span = hi - lo || 1;
  const step = width / (values.length - 1);
  const pts = values.map((v, i) => [i * step, height - 1 - ((v - lo) / span) * (height - 2)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `${line} L${width},${height} L0,${height} Z`;
  const gid = `spark-${Math.abs(values.length * 31 + Math.round(hi * 7))}-${width}`;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden style={{ overflow: "visible" }}>
      {fill && (
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.35} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
      )}
      {fill && <path d={area} fill={`url(#${gid})`} />}
      <path d={line} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function Ring(props: { value: number; size: number; stroke?: number; color?: string; children?: ReactNode }) {
  const { value, size, stroke = 4, color = "var(--lb-accent)", children } = props;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = clamp(value, 0, 100) / 100;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--lb-track)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${c * v} ${c}`}
          style={{ transition: "stroke-dasharray 700ms cubic-bezier(0.2, 0.8, 0.2, 1)" }}
        />
      </svg>
      {children && <div className="absolute inset-0 flex items-center justify-center">{children}</div>}
    </div>
  );
}

/** Open Settings on `tab`. The window is created on demand, so the tab travels in its URL; an
 *  already-open window is told to switch by the backend. */
export function openSettings(tab = "general"): void {
  void ipc.openWindow("settings", tab);
}

/** Unconfigured / error states shared by every provider widget. */
export function ProviderState(props: {
  span: Span;
  providerId: ProviderId;
  glyph: ReactNode;
  name: string;
  status: string;
  error: string | null;
  tab?: string;
}) {
  const { span, glyph, name, status, error, tab = "accounts" } = props;
  const preview = usePreview();
  const { t } = useI18n();
  const loading = status === "loading";
  return (
    <WidgetCard span={span} onClick={preview || loading ? undefined : () => openSettings(tab)} title={error ?? undefined}>
      <div className="flex min-w-0 items-center gap-2">
        <div className="shrink-0">{glyph}</div>
        <div className="min-w-0 leading-tight">
          <div className="truncate font-semibold">{name}</div>
          <div className="flex items-center gap-1 truncate lb-muted" style={{ fontSize: "var(--lb-small)" }}>
            {loading ? (
              <span style={{ animation: "lb-pulse 1.4s steps(10) infinite" }}>{t("common.loading")}</span>
            ) : status === "error" ? (
              <>
                <AlertTriangle size={10} className="shrink-0" style={{ color: "var(--lb-amber)" }} />
                <span className="truncate">{error ?? t("common.error")}</span>
              </>
            ) : (
              <>
                <Settings2 size={10} className="shrink-0" />
                <span className="truncate">{t("common.setup")}</span>
              </>
            )}
          </div>
        </div>
      </div>
    </WidgetCard>
  );
}

const OPEN_MS = 180;
const CLOSE_MS = 120;

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Sober open / close: the card fades in while it rises 6 px out of its tile and settles from 97 %
 * (transform + opacity only); closing plays it back faster. Web Animations API, no React render per frame.
 */
function CardFlow(props: { anchor: RefObject<HTMLElement | null>; card: RefObject<HTMLDivElement | null>; closing: boolean; onDone: () => void }) {
  const { anchor, card, closing } = props;
  const onDone = useRef(props.onDone);
  onDone.current = props.onDone;

  useLayoutEffect(() => {
    const cardEl = card.current;
    const a = anchor.current?.getBoundingClientRect();
    const p = cardEl?.getBoundingClientRect();
    if (!cardEl || !a || !p || p.width === 0) {
      onDone.current();
      return;
    }
    // Start nudged toward the tile (above it: down; below it: up).
    const dy = p.top + p.height / 2 < a.top + a.height / 2 ? 6 : -6;
    const hidden: Keyframe = { opacity: 0, transform: `translateY(${dy}px) scale(0.97)` };
    const shown: Keyframe = { opacity: 1, transform: "none" };
    const duration = closing ? CLOSE_MS : OPEN_MS;
    const anim = cardEl.animate(closing ? [shown, hidden] : [hidden, shown], {
      duration,
      easing: closing ? "cubic-bezier(0.4, 0, 1, 1)" : "cubic-bezier(0.2, 0, 0, 1)",
      fill: closing ? "forwards" : "backwards",
    });
    // A timer, not `finished`: a paused or replaced animation must never leave the card stuck.
    const timer = window.setTimeout(() => onDone.current(), duration + 20);
    return () => {
      window.clearTimeout(timer);
      anim.cancel();
    };
  }, [anchor, card, closing]);
  return null;
}

/**
 * Popover rendered above (bottom dock) or below (top dock) its anchor, inside the dock window.
 * Opens and closes with a short fade + rise (`CardFlow`); reduced motion skips it.
 */
export function Popover(props: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  /** Native child menus can own focus while their parent stays open. */
  onWindowBlur?: () => void;
  width: number;
  children: ReactNode;
  /** Custom surface: no default menu background / padding (the caller styles it). */
  surface?: CSSProperties;
  testId?: string;
}) {
  const { anchor, open, onClose, onWindowBlur = onClose, width, children, surface, testId } = props;
  const position = useHub((s) => s.position);
  const ref = useRef<HTMLDivElement | null>(null);
  const [style, setStyle] = useState<CSSProperties>({ visibility: "hidden" });
  // Stays mounted through the closing flow; `flow` (re)starts the card motion on each open / close.
  const [mounted, setMounted] = useState(open);
  const [flow, setFlow] = useState<"in" | "out" | null>(null);
  const wasOpen = useRef(open);
  // `mounted`: the card is not in the DOM yet on the render where `open` flips, so register once it is.
  useHitRegion(ref, open && mounted, true);

  useLayoutEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    // Side docks only pop (CSS).
    const motion = !prefersReducedMotion() && (position === "bottom" || position === "top");
    if (open) {
      noteAction(`opened flyout ${anchor.current?.closest<HTMLElement>("[data-widget]")?.dataset.widget ?? testId ?? "popover"}`);
      setMounted(true);
      setFlow(motion ? "in" : null);
    } else if (motion) {
      setFlow("out");
    } else {
      setMounted(false);
    }
  }, [open]);

  useLayoutEffect(() => {
    const el = anchor.current;
    if (!open || !el) return;
    let placed = "";
    const place = () => {
      const r = el.getBoundingClientRect();
      const left = clamp(r.left + r.width / 2 - width / 2, 8, window.innerWidth - width - 8);
      const side = position === "left" || position === "right" ? position : null;
      const next: CSSProperties = side
        ? { ...placeBeside(r, width, ref.current?.offsetHeight ?? 0, side), width }
        : position === "bottom"
          // Cap to the room left on screen; the card scrolls instead of running off the top / bottom edge.
          ? { left, bottom: window.innerHeight - r.top + 10, width, maxHeight: r.top - 18, overflowY: "auto", overflowX: "hidden" }
          : { left, top: r.bottom + 10, width, maxHeight: window.innerHeight - r.bottom - 18, overflowY: "auto", overflowX: "hidden" };
      // Scrolling inside the card lands here too: re-render only when the card really has to move.
      const key = JSON.stringify(next);
      if (key === placed) return;
      placed = key;
      setStyle(next);
    };
    place();
    // The tile moves when the dock changes width while the card is open (an app opens, another
    // screen / DPI relayout): follow it. Event-driven, no per-frame measuring.
    const resized = new ResizeObserver(place);
    resized.observe(el.closest(".lb-pill") ?? document.documentElement, { box: "border-box" });
    // Beside a side dock the card is centred on its tile: re-centre when its content grows.
    if (ref.current) resized.observe(ref.current, { box: "border-box" });
    window.addEventListener("resize", place);
    // A full dock scrolls its strip under the wheel: scroll events do not bubble, so capture them.
    window.addEventListener("scroll", place, true);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, anchor, width, position, mounted]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      // A context menu opened from inside the popover (portaled to <body>) belongs to it.
      if (ref.current?.contains(target) || anchor.current?.contains(target) || (target as Element).closest?.('[role="menu"]')) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onBlur = () => onWindowBlur();
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [open, onClose, onWindowBlur, anchor]);

  const positioned = style.visibility !== "hidden";
  if (!mounted || (!open && !positioned)) return null;
  const closing = !open;
  return createPortal(
    <>
      <div
        ref={ref}
        // A closing card is already gone for queries and the pointer; only its picture remains.
        data-testid={closing ? undefined : testId}
        // Always set: dropping it after the flow would restart the CSS pop-in and flash the card.
        data-liquid=""
        className={surface ? "lb-pop fixed z-50" : "lb-menu lb-pop fixed z-50 p-3"}
        style={{
          ...surface,
          ...style,
          transformOrigin: { bottom: "bottom center", top: "top center", left: "center left", right: "center right" }[position],
          color: "var(--lb-text)",
          pointerEvents: closing ? "none" : undefined,
        }}
        onPointerDown={(e) => e.stopPropagation()}
        // Portaled, but React still bubbles to the dock: the wheel must scroll the popover, not the dock.
        onWheel={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
      >
        {children}
      </div>
      {positioned && flow && (
        <CardFlow
          key={flow}
          anchor={anchor}
          card={ref}
          closing={flow === "out"}
          onDone={() => (flow === "out" ? setMounted(false) : setFlow(null))}
        />
      )}
    </>,
    document.body,
  );
}

// ---------------------------------------------------------------- provider glyphs (original artwork)

function Tile(props: { bg: string; children: ReactNode; size?: number }) {
  const size = props.size ?? 22;
  return (
    <div className="flex shrink-0 items-center justify-center rounded-[7px]" style={{ width: size, height: size, background: props.bg }}>
      {props.children}
    </div>
  );
}

export function BrandGlyph(props: { id: string; size?: number }) {
  const s = props.size ?? 22;
  const inner = Math.round(s * 0.64);
  switch (props.id) {
    case "claude":
      return (
        <Tile bg="#D97757" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round">
            {Array.from({ length: 8 }, (_, i) => {
              const a = (i * Math.PI) / 4;
              return <line key={i} x1={12 + Math.cos(a) * 3} y1={12 + Math.sin(a) * 3} x2={12 + Math.cos(a) * 10} y2={12 + Math.sin(a) * 10} />;
            })}
          </svg>
        </Tile>
      );
    case "gemini":
      return (
        <Tile bg="linear-gradient(135deg,#4F8DF7,#9B72F2 60%,#D96570)" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24">
            <path d="M12 1.5c.6 5.6 4.9 9.9 10.5 10.5-5.6.6-9.9 4.9-10.5 10.5C11.4 16.9 7.1 12.6 1.5 12 7.1 11.4 11.4 7.1 12 1.5z" fill="#fff" />
          </svg>
        </Tile>
      );
    case "chatgpt":
      return (
        <Tile bg="#10A37F" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2">
            <path d="M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z" />
            <circle cx="12" cy="12" r="2.6" />
          </svg>
        </Tile>
      );
    case "grok":
      return (
        <Tile bg="#111" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round">
            <circle cx="12" cy="12" r="8" />
            <line x1="6" y1="18" x2="18" y2="6" />
          </svg>
        </Tile>
      );
    case "deepseek":
      return (
        <Tile bg="#4D6BFE" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round">
            <path d="M3 14c3-5 6-5 9 0s6 5 9 0" />
            <circle cx="17" cy="8" r="1.2" fill="#fff" />
          </svg>
        </Tile>
      );
    case "glm":
      return (
        <Tile bg="#1F2A44" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="none" stroke="#8AB4FF" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 6h12L6 18h12" />
          </svg>
        </Tile>
      );
    case "stripe":
      return <Letter bg="#635BFF" letter="S" size={s} />;
    case "polar":
      return (
        <Tile bg="#0B0B0F" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2">
            <circle cx="12" cy="12" r="8" />
            <ellipse cx="12" cy="12" rx="3.5" ry="8" />
          </svg>
        </Tile>
      );
    case "dodo":
      return <Letter bg="#F5B100" letter="D" size={s} color="#111" />;
    case "datafast":
      return (
        <Tile bg="#E5484D" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="#fff">
            <path d="M13 2L4 14h7l-1 8 9-12h-7z" />
          </svg>
        </Tile>
      );
    case "gmail":
      return (
        <Tile bg="#fff" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="none" strokeWidth="2.4" strokeLinejoin="round">
            <path d="M3 6.5V18h4V10l5 4 5-4v8h4V6.5l-9 6.5z" stroke="#EA4335" />
          </svg>
        </Tile>
      );
    case "x":
      return <Letter bg="#000" letter="𝕏" size={s} />;
    case "youtube":
      return (
        <Tile bg="#FF0033" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="#fff">
            <path d="M9 7.5v9l7.5-4.5z" />
          </svg>
        </Tile>
      );
    case "instagram":
      return (
        <Tile bg="linear-gradient(45deg,#FEDA75,#FA7E1E 30%,#D62976 60%,#962FBF 85%,#4F5BD5)" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2">
            <rect x="4" y="4" width="16" height="16" rx="5" />
            <circle cx="12" cy="12" r="3.6" />
            <circle cx="17" cy="7" r="0.8" fill="#fff" />
          </svg>
        </Tile>
      );
    case "tiktok":
      return (
        <Tile bg="#000" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="#fff">
            <path d="M16.6 3c.4 2.3 1.8 3.8 4.1 4v3.1a7.4 7.4 0 0 1-4-1.2v6.3a5.8 5.8 0 1 1-5.8-5.8c.3 0 .6 0 .9.1v3.2a2.7 2.7 0 1 0 1.8 2.5V3z" />
          </svg>
        </Tile>
      );
    case "github":
      return (
        <Tile bg="#24292F" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round">
            <circle cx="12" cy="10" r="6" />
            <path d="M9 21v-3.5M15 21v-3.5M9 17.5c-3 .7-4-1-4.5-2" />
          </svg>
        </Tile>
      );
    case "leetcode":
      return (
        <Tile bg="#1A1A1A" size={s}>
          <svg width={inner} height={inner} viewBox="0 0 24 24" fill="none" stroke="#FFA116" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 4L7 11.5l7 7.5" />
            <path d="M10 12h9" stroke="#B3B3B3" />
          </svg>
        </Tile>
      );
    default:
      return <Letter bg="var(--lb-card-hover)" letter={props.id.slice(0, 1).toUpperCase()} size={s} />;
  }
}

function Letter(props: { bg: string; letter: string; size: number; color?: string }) {
  return (
    <Tile bg={props.bg} size={props.size}>
      <span style={{ color: props.color ?? "#fff", fontWeight: 800, fontSize: props.size * 0.56, lineHeight: 1 }}>{props.letter}</span>
    </Tile>
  );
}
