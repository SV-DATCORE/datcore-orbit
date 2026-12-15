// Windows-taskbar-style hover previews above a running app icon: a frosted card with one live
// thumbnail per open window (refreshed while open). Click a thumbnail -> that window to the front
// (restored if minimized); hover × -> WM_CLOSE. The card slides between adjacent icons instead of
// re-opening. A transparent bridge under the card keeps the pointer "inside" while crossing the gap
// from the icon, since the dock window is click-through outside its hit regions.
// Windows that are not minimized also get a live DWM thumbnail drawn by Windows over their box
// (`set_live_thumbnails`), so video and typing move in real time; the PNG stays underneath as fallback.

import { Maximize2, Minus, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppIcon } from "./AppIcon";
import { useHub } from "../engine/DataHub";
import { useI18n } from "../i18n";
import { clamp } from "../lib/format";
import { useHitRegion } from "../lib/hitRegions";
import { MAG_HEADROOM } from "../lib/magnify";
import { ipc } from "../lib/ipc";
import type { AppEntry, WindowPreview } from "../types/orbit";

/** Thumbnail box (CSS px); the backend renders at 2x for HiDPI. */
const THUMB_W = 200;
const THUMB_H = 120;
const GAP = 6;
/** Card radius 22, padding 8 -> item radius 14; item padding 6 -> image radius 8 (concentric). */
const CARD_RADIUS = 22;
const CARD_PAD = 8;
const ITEM_RADIUS = CARD_RADIUS - CARD_PAD;
const ITEM_PAD = 6;
/** Space between the icon and the card: clears the magnified icon. */
const LIFT = MAG_HEADROOM + 6;
const REFRESH_MS = 1500;

/** Last previews per app, so reopening / sliding back shows thumbnails at once. */
const cache = new Map<string, WindowPreview[]>();

function seedPreviews(app: AppEntry): WindowPreview[] {
  const saved = cache.get(app.id);
  return app.windows.map((w) => {
    const previous = saved?.find((item) => item.hwnd === w.hwnd && item.title === w.title);
    return { ...w, thumbnail: w.isMinimized ? null : previous?.thumbnail ?? null };
  });
}

export function WindowPreviewCard(props: {
  app: AppEntry;
  anchor: DOMRect;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onDone: () => void;
}) {
  const { app, anchor, onPointerEnter, onPointerLeave, onDone } = props;
  const { t } = useI18n();
  const position = useHub((s) => s.position);
  const ref = useRef<HTMLDivElement | null>(null);
  const [items, setItems] = useState<WindowPreview[]>(() => seedPreviews(app));
  const windowIds = app.windows.map((w) => w.hwnd).sort().join(",");
  const [left, setLeft] = useState<number | null>(null);
  // Protect the card while hovered, even if a lost pointerleave leaves it mounted.
  useHitRegion(ref);

  // Fresh thumbnails now and while the card stays open.
  useLayoutEffect(() => {
    setItems(seedPreviews(app));
    let alive = true;
    let timer = 0;
    const load = () => {
      void ipc
        .getAppWindowPreviews(app.id)
        .then((list) => {
          if (!alive) return;
          cache.set(app.id, list);
          if (cache.size > 24) cache.delete(cache.keys().next().value as string);
          setItems(list);
          if (list.length === 0) onDone();
        })
        .catch(() => undefined)
        .finally(() => {
          if (alive) timer = window.setTimeout(load, REFRESH_MS);
        });
    };
    load();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // Changing focus should not reload every thumbnail. Reload when group membership changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.id, windowIds, onDone]);

  const width = items.length * THUMB_W + Math.max(0, items.length - 1) * GAP + 2 * CARD_PAD + 2 * ITEM_PAD * items.length;
  const maxWidth = window.innerWidth - 16;
  const cardWidth = Math.min(width, maxWidth);

  useLayoutEffect(() => {
    setLeft(clamp(anchor.left + anchor.width / 2 - cardWidth / 2, 8, window.innerWidth - cardWidth - 8));
  }, [anchor, cardWidth]);

  // The magnifier's name label would sit under the card.
  useEffect(() => {
    document.documentElement.dataset.preview = "on";
    return () => {
      delete document.documentElement.dataset.preview;
    };
  }, []);

  const focus = (hwnd: number) => {
    onDone();
    void ipc.focusAppWindow(hwnd).catch(() => undefined);
  };
  const command = (w: WindowPreview, action: "minimize" | "maximize") => {
    if (action === "maximize") onDone();
    void ipc
      .appWindowCommand(w.hwnd, action)
      .then(() => (action === "maximize" ? ipc.focusAppWindow(w.hwnd) : undefined))
      .catch(() => undefined);
  };
  const close = (hwnd: number) => {
    const rest = items.filter((w) => w.hwnd !== hwnd);
    setItems(rest);
    cache.set(app.id, rest);
    if (rest.length === 0) onDone();
    void ipc.closeAppWindow(hwnd).catch(() => undefined);
  };

  // Live thumbnails over the boxes that are fully visible (the strip scrolls when there are many windows),
  // sent once the card's pop-in or slide has settled. Unmount removes them all.
  const boxes = useRef(new Map<number, HTMLElement>());
  const liveKey = items.map((w) => `${w.hwnd}:${w.isMinimized ? 1 : 0}`).join(",");
  useEffect(() => {
    if (left === null) return;
    // DWM thumbnails sit over the page and do not follow its transforms: the previous ones stayed where the card
    // was while it slid to the next icon, spilling out of it. Off at once; the PNG under them shows meanwhile.
    void ipc.setLiveThumbnails([]).catch(() => undefined);
    const send = () => {
      const card = ref.current?.querySelector(".lb-preview-card")?.getBoundingClientRect();
      const out: [number, [number, number, number, number]][] = [];
      // Inside the box's rounded corners: a thumbnail is a square-cornered rectangle that nothing clips.
      const inset = Math.ceil((ITEM_RADIUS - ITEM_PAD) * 0.3);
      for (const w of items) {
        const el = boxes.current.get(w.hwnd);
        if (w.isMinimized || !el || !card) continue;
        const r = el.getBoundingClientRect();
        if (r.left < card.left - 0.5 || r.right > card.right + 0.5) continue;
        out.push([w.hwnd, [r.left + inset, r.top + inset, r.width - 2 * inset, r.height - 2 * inset]]);
      }
      void ipc.setLiveThumbnails(out).catch(() => undefined);
    };
    const timer = window.setTimeout(send, 260);
    const root = ref.current;
    const strip = root?.querySelector(".lb-preview-card");
    strip?.addEventListener("scroll", send, { passive: true });
    // A slow frame can stretch the 220 ms slide past the timer: re-measure where it really ended.
    // Only the card's own slide / pop-in (a hovered item's colour fade bubbles up too).
    const settled = (e: Event) => (e.target === root || e.target === strip) && send();
    root?.addEventListener("transitionend", settled);
    root?.addEventListener("animationend", settled);
    return () => {
      window.clearTimeout(timer);
      strip?.removeEventListener("scroll", send);
      root?.removeEventListener("transitionend", settled);
      root?.removeEventListener("animationend", settled);
    };
    // items is read through liveKey (thumbnail refreshes alone must not re-send).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveKey, left]);
  useEffect(() => () => void ipc.setLiveThumbnails([]).catch(() => undefined), []);

  const bottom = position === "bottom";
  // Placed with a transform so the slide to a neighbouring icon runs on the compositor (`.lb-preview`).
  const style: React.CSSProperties = bottom
    ? { bottom: window.innerHeight - anchor.top, paddingBottom: LIFT }
    : { top: anchor.bottom, paddingTop: LIFT };

  return createPortal(
    <div
      ref={ref}
      data-testid="window-preview"
      className="lb-preview fixed z-50"
      style={{ ...style, left: 0, transform: `translateX(${left ?? 0}px)`, width: cardWidth, visibility: left === null ? "hidden" : "visible" }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div
        role="group"
        aria-label={t("preview.label", { name: app.name })}
        className={`lb-preview-card lb-noscroll flex overflow-x-auto ${bottom ? "lb-preview-up" : "lb-preview-down"}`}
        style={{ gap: GAP, padding: CARD_PAD, borderRadius: CARD_RADIUS }}
      >
        {items.map((w) => (
          <div key={w.hwnd} className="lb-preview-item relative shrink-0" style={{ borderRadius: ITEM_RADIUS, padding: ITEM_PAD }} data-active={w.isActive}>
            <button
              data-testid="window-preview-item"
              className="lb-focus flex w-full flex-col gap-1.5 border-none bg-transparent p-0 text-start"
              style={{ width: THUMB_W }}
              title={w.title}
              onClick={() => focus(w.hwnd)}
            >
              <span className="flex w-full min-w-0 items-center gap-1.5 pe-[66px]">
                <AppIcon iconKey={app.iconKey} size={14} />
                <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium">{w.title || app.name}</span>
              </span>
              <span
                ref={(el) => {
                  if (el) boxes.current.set(w.hwnd, el);
                  else boxes.current.delete(w.hwnd);
                }}
                className="flex items-center justify-center overflow-hidden"
                style={{ width: THUMB_W, height: THUMB_H, borderRadius: ITEM_RADIUS - ITEM_PAD, background: "rgb(0 0 0 / 0.28)" }}
              >
                {w.thumbnail ? (
                  <img src={w.thumbnail} alt="" draggable={false} className="max-h-full max-w-full object-contain" />
                ) : (
                  <span className="flex flex-col items-center gap-1.5 lb-muted">
                    <AppIcon iconKey={app.iconKey} size={36} />
                    {w.isMinimized && <span className="text-[10.5px]">{t("preview.minimized")}</span>}
                  </span>
                )}
              </span>
            </button>
            <span className="absolute end-1.5 top-1.5 flex gap-0.5">
              {(["minimize", "maximize"] as const).map((action) => {
                const Icon = action === "minimize" ? Minus : Maximize2;
                const label = t(action === "minimize" ? "preview.minimize" : "preview.maximize", { title: w.title || app.name });
                return (
                  <button
                    key={action}
                    data-testid={`window-preview-${action}`}
                    className="lb-preview-close lb-preview-ctl lb-focus flex h-5 w-5 items-center justify-center border-none"
                    style={{ borderRadius: ITEM_RADIUS - ITEM_PAD }}
                    aria-label={label}
                    title={label}
                    disabled={action === "minimize" && w.isMinimized}
                    onClick={(e) => {
                      e.stopPropagation();
                      command(w, action);
                    }}
                  >
                    <Icon size={12} strokeWidth={2.2} />
                  </button>
                );
              })}
              <button
                data-testid="window-preview-close"
                className="lb-preview-close lb-focus flex h-5 w-5 items-center justify-center border-none"
                style={{ borderRadius: ITEM_RADIUS - ITEM_PAD }}
                aria-label={t("preview.close", { title: w.title || app.name })}
                title={t("preview.close", { title: w.title || app.name })}
                onClick={(e) => {
                  e.stopPropagation();
                  close(w.hwnd);
                }}
              >
                <X size={13} strokeWidth={2.2} />
              </button>
            </span>
          </div>
        ))}
      </div>
    </div>,
    document.body,
  );
}
