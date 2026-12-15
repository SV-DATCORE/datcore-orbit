// Pinned taskbar shortcuts + live top-level windows, with running / focused indicator dots.
// Click: launch (not running) · focus / minimize (one window) · window list (several windows).
// Middle-click: open the app if it is not running, close its windows (WM_CLOSE, never a kill) if it is.
// Wheel over a running app: that app's mixer volume (`appVolumeStep` per notch) with a "45 %" chip.
// Hover a running app: live window previews (WindowPreviewCard).
// Drop files from Explorer on an icon: open them with that app (`open_files_with`).
// Right-click: Open / Run as administrator / browser profiles / close windows · Pin to / Unpin from Orbit. Order is stable: pins first (their saved
// order), then unpinned apps in launch order (backend `LAUNCH_ORDER`); focus only moves the indicator.
// Drag an icon sideways to move it (`appOrder` in settings, RTL-aware); `appsMax` caps how many are shown.

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AppWindow as AppWindowIcon, Clock, FolderOpen, OctagonX, Pin, PinOff, Plus, ShieldCheck, UserRound, VolumeX, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useIcon } from "../components/AppIcon";
import { ContextMenu, type MenuItem } from "../components/ContextMenu";
import { Popover } from "../components/ui";
import { WindowPreviewCard } from "../components/WindowPreviewCard";
import { getHub, useHub } from "../engine/DataHub";
import { useI18n } from "../i18n";
import { canElevate, errorMessage, ipc, isExtraDock } from "../lib/ipc";
import { patchSettings, useAppList, usePreview, useSettings } from "../lib/hooks";
import { exeKey, moveId, orderApps, stepVolume } from "../lib/dockApps";
import { pushDragCapture } from "../lib/hitRegions";
import { isRtl } from "../lib/rtl";
import type { AppAudio, AppEntry, BrowserProfile, RecentItem, WidgetProps } from "../types/orbit";

type ScreenRect = [number, number, number, number];
/** A dock element's rect in physical screen px, given the dock window's inner position. */
/** The dock's client origin (physical px) and its real CSS -> physical scale: the client width over
 *  `innerWidth`, never `devicePixelRatio` alone (stale or zoomed on mixed-DPI setups). Bounding rects are
 *  viewport coordinates, so this holds in RTL too. */
async function screenOrigin(): Promise<{ x: number; y: number; scale: number }> {
  const win = getCurrentWindow();
  const [o, s] = await Promise.all([win.innerPosition(), win.innerSize()]);
  return { x: o.x, y: o.y, scale: window.innerWidth > 0 ? s.width / window.innerWidth : devicePixelRatio };
}

function toScreen(r: DOMRect, origin: { x: number; y: number; scale: number }): ScreenRect {
  const d = origin.scale;
  return [origin.x + r.left * d, origin.y + r.top * d, origin.x + r.right * d, origin.y + r.bottom * d].map(Math.round) as ScreenRect;
}

/** Mixer sessions, re-read at most every 2 s while the wheel turns (shared by every icon). */
let audioSessions: { list: AppAudio[]; at: number } = { list: [], at: 0 };

/** Pointer handlers the strip gives each icon for drag-to-move. */
interface DragHandlers {
  onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>, id: string) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerUp: () => void;
  /** True once, right after a drag ended: the click that follows is not a launch. */
  consumeClick: () => boolean;
}

/** First hover waits this long; moving to an adjacent running app while a card is open is instant. */
const PREVIEW_DELAY_MS = 200;
/** Grace period to reach the card from the icon (or slide to a neighbour) before it closes. */
const PREVIEW_GRACE_MS = 250;

function AppButton(props: {
  app: AppEntry;
  onError: (msg: string) => void;
  onHoverStart: (app: AppEntry, el: HTMLElement) => void;
  onHoverEnd: () => void;
  onDismissPreview: () => void;
  dropTarget: boolean;
  /** Bumped each time files are dropped on this icon. */
  dropCount: number;
  drag: DragHandlers;
  /** `translate` while an icon is dragged (this one follows the pointer, neighbours make room). */
  dragStyle?: React.CSSProperties;
}) {
  const { app, onError, onHoverStart, onHoverEnd, onDismissPreview, dropTarget, dropCount, drag, dragStyle } = props;
  const { t } = useI18n();
  // Focus changes the order of windows. Keep the same fallback while possible.
  const handle = app.windows.reduce((min, w) => Math.min(min, w.hwnd), Infinity);
  const icon = useIcon(app.iconKey, Number.isFinite(handle) ? `hwnd:${handle}` : app.exePath ?? "");
  const [menu, setMenu] = useState(false);
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const ref = useRef<HTMLButtonElement | null>(null);
  const running = app.windows.length > 0;
  const grouped = app.windows.length > 1;
  const label = grouped ? `${app.name} (${app.windows.length})` : app.name;
  const allMinimized = running && app.windows.every((w) => w.isMinimized);
  useEffect(() => {
    if (!grouped) setMenu(false);
  }, [grouped]);

  // macOS dock motion: the icon bounces while its app opens (click or file drop), nothing else.
  const [bouncing, setBouncing] = useState(false);
  const bounceSince = useRef(0);
  const bounce = () => {
    bounceSince.current = Date.now();
    setBouncing(true);
  };
  useEffect(() => {
    if (dropCount > 0) bounce();
  }, [dropCount]);

  const launching = useRef(false);
  /** `newWindow`: « Nouvelle fenêtre » on a running app, which must open one rather than focus the open window. */
  const launch = (newWindow = false) => {
    const target = app.launchPath;
    // One launch in flight per icon: repeated clicks on a slow app no longer stack launch threads.
    if (!target || launching.current) return;
    launching.current = true;
    bounce();
    (newWindow ? ipc.launchNewWindow(target) : ipc.launchApp(target))
      .catch((e) => {
        setBouncing(false);
        onError(errorMessage(e));
      })
      .finally(() => (launching.current = false));
  };
  const imgClass = `lb-dock-img ${dropTarget ? "lb-drop-target" : ""} ${bouncing ? "lb-dock-launch" : ""}`;
  const away = getHub().position === "top" ? 1 : -1;

  /** The icon on screen (physical px): where the genie minimizes to and restores from. */
  const iconRect = async (): Promise<ScreenRect | undefined> => {
    const el = ref.current?.querySelector("[data-mag-icon]");
    const origin = await screenOrigin().catch(() => null);
    return el && origin ? toScreen(el.getBoundingClientRect(), origin) : undefined;
  };
  const activate = (hwnd: number) =>
    void iconRect()
      .then((rect) => ipc.activateWindow(hwnd, getHub().settings?.macosWindowAnimation === false ? undefined : rect))
      .catch((e) => onError(errorMessage(e)));

  // The click minimizes when this window is in front: its genie snapshot starts on the press.
  const press = () => {
    if (app.windows.length === 1 && !app.windows[0].isMinimized && getHub().settings?.macosWindowAnimation !== false) {
      void ipc.geniePrepare(app.windows[0].hwnd).catch(() => undefined);
    }
  };

  // Wheel: this app's own mixer volume. A stopped app keeps the dock's horizontal scroll.
  const [chip, setChip] = useState<number | "none" | null>(null);
  const chipTimer = useRef(0);
  const lastWheel = useRef(0);
  useEffect(() => () => window.clearTimeout(chipTimer.current), []);
  const showChip = (v: number | "none") => {
    setChip(v);
    window.clearTimeout(chipTimer.current);
    chipTimer.current = window.setTimeout(() => setChip(null), 1200);
  };
  const inPreview = usePreview();
  const onWheel = async (e: React.WheelEvent) => {
    if (inPreview || !running || e.deltaY === 0) return;
    e.stopPropagation();
    const now = performance.now();
    if (now - lastWheel.current < 25) return; // one step per notch, not per trackpad sample
    lastWheel.current = now;
    if (Date.now() - audioSessions.at > 2000) audioSessions = { list: await ipc.getAudioSessions().catch(() => []), at: Date.now() };
    const key = app.exePath ? exeKey(app.exePath) : "";
    const session = key ? audioSessions.list.find((a) => !a.isSystem && exeKey(a.exe) === key) : undefined;
    if (!session) return showChip("none");
    session.volume = stepVolume(session.volume, e.deltaY, getHub().settings?.appVolumeStep ?? 5);
    showChip(session.volume);
    ipc.setAppVolume(session.pid, session.volume).catch((err) => onError(errorMessage(err)));
  };
  const closeAll = () => app.windows.forEach((w) => ipc.closeAppWindow(w.hwnd).catch((e) => onError(errorMessage(e))));

  const click = () => {
    if (drag.consumeClick()) return;
    onDismissPreview();
    if (!running) return launch();
    if (app.windows.length === 1) return activate(app.windows[0].hwnd);
    setMenu((m) => !m);
  };

  const pinned = app.pinnedPath !== null;
  const target = app.launchPath;
  const elevatable = !!target && canElevate(target, app.exePath);
  const openProfile = (dir: string | null) => target && ipc.launchBrowserProfile(target, dir).catch((e) => onError(errorMessage(e)));
  const ctxItems: MenuItem[] = [
    { id: "open", label: running ? t("apps.newWindow") : t("apps.open"), icon: AppWindowIcon, disabled: !target, onSelect: () => launch(running) },
    { id: "admin", label: t("apps.runAsAdmin"), icon: ShieldCheck, disabled: !elevatable, onSelect: () => target && ipc.launchAppAdmin(target).catch((e) => onError(errorMessage(e))) },
    // A browser: a window in another profile, or a new profile to sign in with a second account.
    ...(profiles.length
      ? [{
          id: "profiles",
          label: t("apps.profiles"),
          icon: UserRound,
          submenu: [
            ...profiles.map((p) => ({ id: `profile-${p.dir}`, label: p.name, onSelect: () => void openProfile(p.dir) })),
            { id: "profile-new", label: t("apps.newProfile"), separatorBefore: true, onSelect: () => void openProfile(null) },
          ],
        }]
      : []),
    { id: "location", label: t("apps.openLocation"), icon: FolderOpen, disabled: !app.exePath, onSelect: () => app.exePath && ipc.openPath(app.exePath).catch((e) => onError(errorMessage(e))) },
    ...(recent.length
      ? [{
          id: "recent",
          label: t("apps.recentFiles"),
          icon: Clock,
          submenu: recent.map((r) => ({ id: `recent-${r.path}`, label: r.name, onSelect: () => void ipc.openRecent(r.path).catch((e) => onError(errorMessage(e))) })),
        }]
      : []),
    ...(running
      ? [{
          id: "close",
          label: app.windows.length === 1 ? t("apps.closeWindow") : t("apps.closeWindows"),
          icon: X,
          onSelect: closeAll,
        },
        // Like Windows 11's taskbar (#33). Confirmed in a one-item submenu: unsaved work is lost.
        {
          id: "end-task",
          label: t("apps.endTask"),
          icon: OctagonX,
          danger: true,
          submenu: [{
            id: "end-task-confirm",
            label: t("apps.endTaskConfirm", { name: app.name }),
            icon: OctagonX,
            danger: true,
            onSelect: () => void ipc.endAppTask(app.windows.map((w) => w.hwnd)).catch((e) => onError(errorMessage(e))),
          }],
        }]
      : []),
    pinned
      ? { id: "unpin", label: t("apps.unpin"), icon: PinOff, separatorBefore: true, onSelect: () => ipc.unpinApp(app.pinnedPath!).catch((e) => onError(errorMessage(e))) }
      : {
          id: "pin",
          label: t("apps.pin"),
          icon: Pin,
          separatorBefore: true,
          disabled: !app.launchPath,
          onSelect: () => app.launchPath && ipc.pinApp(app.launchPath, app.name, app.iconKey).catch((e) => onError(errorMessage(e))),
        },
    // Any program, not only the ones Orbit found: Windows' open dialog (.exe / .lnk).
    {
      id: "add-app",
      label: t("apps.addApp"),
      icon: Plus,
      onSelect: () =>
        void ipc
          .pickProgram()
          .then((path) => (path ? ipc.pinPaths([path]) : undefined))
          .catch((e) => onError(errorMessage(e))),
    },
  ];

  return (
    <>
      <button
        ref={ref}
        data-mag=""
        data-mag-label={label}
        data-app-id={app.id}
        aria-label={label}
        className="lb-icon-btn lb-focus relative flex h-full shrink-0 flex-col items-center justify-center rounded-[12px]"
        style={{ width: "calc(var(--lb-icon) + 9px)", ...dragStyle }}
        title={app.windows.length === 1 ? app.windows[0].title || app.name : label}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          press();
          drag.onPointerDown(e, app.id);
        }}
        onPointerMove={drag.onPointerMove}
        onPointerUp={drag.onPointerUp}
        onPointerCancel={drag.onPointerUp}
        onWheel={(e) => void onWheel(e)}
        // No autoscroll cursor on the middle button.
        onMouseDown={(e) => e.button === 1 && e.preventDefault()}
        onClick={click}
        onPointerEnter={(e) => onHoverStart(app, e.currentTarget)}
        onPointerLeave={onHoverEnd}
        onContextMenu={(e) => {
          // Our own menu, not the dock's layout menu.
          e.preventDefault();
          e.stopPropagation();
          onDismissPreview();
          setCtx({ x: e.clientX, y: e.clientY });
          setRecent([]);
          setProfiles([]);
          if (app.launchPath) void ipc.browserProfiles(app.launchPath).then(setProfiles).catch(() => undefined);
          if (app.exePath) void ipc.appRecentFiles(app.exePath).then(setRecent).catch(() => undefined);
        }}
        onAuxClick={(e) => {
          if (e.button !== 1) return;
          onDismissPreview();
          if (running) closeAll();
          else launch();
        }}
      >
        <span
          data-mag-icon=""
          className="flex items-center justify-center"
          style={{ width: "var(--lb-icon)", height: "var(--lb-icon)", ["--lb-away" as string]: away }}
          // The bounce runs until the app has a window (checked once per hop, so it always lands), 10 s at most.
          onAnimationIteration={() => (running || Date.now() - bounceSince.current > 10_000) && setBouncing(false)}
        >
          {icon ? (
            <img
              src={icon}
              alt=""
              draggable={false}
              className={imgClass}
              style={{ width: "var(--lb-icon)", height: "var(--lb-icon)", opacity: allMinimized ? 0.72 : 1, imageRendering: "auto" }}
            />
          ) : (
            <AppWindowIcon style={{ width: "var(--lb-icon)", height: "var(--lb-icon)" }} className={`lb-muted ${imgClass}`} />
          )}
        </span>
        <span
          aria-hidden
          className="absolute bottom-[2px] left-1/2 flex h-[3px] -translate-x-1/2 gap-[2px]"
          style={{ color: app.isActive ? "var(--lb-accent)" : "var(--lb-muted)", opacity: running ? 1 : 0 }}
        >
          <span className="rounded-full bg-current" style={{
            width: app.isActive ? (grouped ? 9 : 14) : running ? 4 : 0,
            transition: "width 220ms cubic-bezier(0.2, 0.9, 0.3, 1.2)",
          }} />
          {grouped && <span className="w-[3px] rounded-full bg-current" />}
        </span>
        {chip !== null && (
          <span aria-live="polite" className="lb-media-volume pointer-events-none" style={{ inset: 2, padding: 0, borderRadius: 10 }}>
            {chip === "none" ? <VolumeX size={15} strokeWidth={2.4} aria-label={t("apps.noAudio", { name: app.name })} /> : <span className="tabular-nums">{chip}%</span>}
          </span>
        )}
      </button>
      <Popover anchor={ref} open={menu} onClose={() => setMenu(false)} width={260}>
        <div className="mb-1 truncate px-1 font-semibold">{label}</div>
        {app.windows.map((w) => (
          <button
            key={w.hwnd}
            className="lb-card flex w-full items-center gap-2 rounded-lg border-none px-2 py-1.5 text-start"
            onClick={() => {
              setMenu(false);
              activate(w.hwnd);
            }}
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: w.isActive ? "var(--lb-accent)" : "var(--lb-muted)" }} />
            <span className={`truncate ${w.isMinimized ? "lb-muted" : ""}`}>{w.title || app.name}</span>
          </button>
        ))}
        {target && (
          <button className="lb-card mt-1 w-full rounded-lg border-none px-2 py-1.5 text-start lb-muted" onClick={() => { setMenu(false); launch(true); }}>
            {t("apps.newWindow")}
          </button>
        )}
      </Popover>
      {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={ctxItems} preferUp={getHub().position === "bottom"} onClose={() => setCtx(null)} />}
    </>
  );
}

export function PinnedRunningApps({ preview: previewProp }: WidgetProps) {
  const preview = usePreview() || Boolean(previewProp);
  const vertical = useHub((s) => s.position === "left" || s.position === "right");
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const apps = useAppList(preview ? "preview" : "dock", setError);
  const [hover, setHover] = useState<{ id: string; rect: DOMRect } | null>(null);
  const hoverRef = useRef(hover);
  hoverRef.current = hover;
  const openTimer = useRef(0);
  const closeTimer = useRef(0);

  const dismissPreview = useCallback(() => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    setHover(null);
  }, []);
  const scheduleClose = useCallback(() => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setHover(null), PREVIEW_GRACE_MS);
  }, []);
  const keepPreview = useCallback(() => window.clearTimeout(closeTimer.current), []);
  const hoverStart = useCallback(
    (app: AppEntry, el: HTMLElement) => {
      // Window previews open above / below the strip; a side dock goes straight to the window on click.
      if (preview || vertical || app.windows.length === 0) return scheduleClose();
      window.clearTimeout(openTimer.current);
      window.clearTimeout(closeTimer.current);
      const show = () => setHover({ id: app.id, rect: el.getBoundingClientRect() });
      if (hoverRef.current) show();
      else openTimer.current = window.setTimeout(show, PREVIEW_DELAY_MS);
    },
    [preview, vertical, scheduleClose],
  );
  useEffect(() => () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  }, []);
  // A blur also closes the preview when the WebView missed pointerleave.
  useEffect(() => {
    window.addEventListener("blur", dismissPreview);
    return () => window.removeEventListener("blur", dismissPreview);
  }, [dismissPreview]);
  const settings = useSettings();
  const ordered = orderApps(apps, settings?.appOrder ?? []);
  const shown = !preview && settings?.appsMax ? ordered.slice(0, settings.appsMax) : ordered;
  const hovered = hover ? shown.find((a) => a.id === hover.id && a.windows.length > 0) : undefined;
  useEffect(() => {
    if (hover && !hovered) dismissPreview();
  }, [hover, hovered, dismissPreview]);

  // Drag one icon sideways to a new slot. Slots are walked by screen `left` (the strip is mirrored in RTL).
  const stripRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<{ id: string; ids: string[]; from: number; to: number; dx: number; rects: DOMRect[] } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const press = useRef<{ x: number; y: number; id: string; started: boolean; release: (() => void) | null } | null>(null);
  const swallowClick = useRef(false);
  const upRef = useRef<() => void>(() => undefined);
  const shownIds = shown.map((a) => a.id);
  const handlers: DragHandlers = {
    onPointerDown: (e, id) => {
      if (preview || vertical || e.button !== 0) return;
      // A drag still open (its release lost) is ended first: overwriting it leaked its whole-window capture.
      if (press.current?.started) handlers.onPointerUp();
      press.current = { x: e.clientX, y: e.clientY, id, started: false, release: null };
    },
    onPointerMove: (e) => {
      const p = press.current;
      if (!p) return;
      // No button down: the press whose release went elsewhere is stale. A plain hover must never start a drag.
      if ((e.buttons & 1) === 0) {
        if (p.started) handlers.onPointerUp();
        else press.current = null;
        return;
      }
      const dx = e.clientX - p.x;
      if (!p.started) {
        if (Math.abs(dx) <= 6 || Math.abs(dx) <= Math.abs(e.clientY - p.y) * 1.2) return;
        const from = shownIds.indexOf(p.id);
        const buttons = [...(stripRef.current?.querySelectorAll<HTMLElement>(":scope > [data-app-id]") ?? [])];
        if (from < 0 || buttons.length !== shownIds.length) return void (press.current = null);
        // The dock's own drag (pointer capture on the pill) must not see this one.
        e.stopPropagation();
        p.started = true;
        p.release = pushDragCapture(() => upRef.current());
        e.currentTarget.setPointerCapture(e.pointerId);
        dismissPreview();
        setDrag({ id: p.id, ids: shownIds, from, to: from, dx, rects: buttons.map((b) => b.getBoundingClientRect()) });
        return;
      }
      e.stopPropagation();
      setDrag((d) => {
        if (!d) return d;
        const center = d.rects[d.from].left + d.rects[d.from].width / 2 + dx;
        const rtl = isRtl();
        const to = d.rects.reduce((n, r, i) => n + (i !== d.from && (rtl ? r.left + r.width / 2 > center : r.left + r.width / 2 < center) ? 1 : 0), 0);
        return { ...d, dx, to };
      });
    },
    onPointerUp: () => {
      const p = press.current;
      press.current = null;
      if (!p?.started) return;
      p.release?.();
      swallowClick.current = true;
      window.setTimeout(() => (swallowClick.current = false), 400);
      const d = dragRef.current;
      setDrag(null);
      if (!d || d.from === d.to) return;
      // A pin change on another display may have shifted the slots mid-drag.
      if (d.ids.length !== shownIds.length || d.ids.some((id, i) => id !== shownIds[i])) return;
      const appOrder = moveId(ordered.map((a) => a.id), d.from, d.to);
      void patchSettings((x) => ({ ...x, appOrder })).catch((err) => setError(errorMessage(err)));
    },
    consumeClick: () => {
      const was = swallowClick.current;
      swallowClick.current = false;
      return was;
    },
  };
  upRef.current = handlers.onPointerUp;
  const dragStyle = (index: number, id: string): React.CSSProperties | undefined => {
    if (!drag) return undefined;
    if (id === drag.id) return { translate: `${drag.dx}px 0`, zIndex: 10, transition: "none" };
    const shift = (drag.rects[drag.from].width + 2) * (isRtl() ? -1 : 1);
    let offset = 0;
    if (drag.from < drag.to && index > drag.from && index <= drag.to) offset = -shift;
    if (drag.from > drag.to && index >= drag.to && index < drag.from) offset = shift;
    return { translate: `${offset}px 0`, transition: "translate 220ms cubic-bezier(0.2, 0.9, 0.3, 1.15)" };
  };

  // Where each listed window's icon sits, so a click on the window's own minimize button can run the
  // genie without a round trip (backend `set_dock_icon_rects`). Sent only when it changed. Measured at rest:
  // after the reveal slide, an edge change or a pill resize (it was only re-measured when the app list changed,
  // so the genie aimed at old spots, or at nothing after a change while hidden). While slid away the last
  // resting rects stay (the genie lands where the dock comes back); the backend skips it behind a fullscreen app.
  const sentIcons = useRef("");
  const genie = settings?.macosWindowAnimation !== false;
  const slidAway = useHub((s) => s.fullscreen);
  useEffect(() => {
    if (slidAway) dismissPreview();
  }, [slidAway, dismissPreview]);
  const edge = useHub((s) => s.position);
  const [relaid, setRelaid] = useState(0);
  useEffect(() => {
    const pill = stripRef.current?.closest(".lb-pill");
    if (preview || isExtraDock || !pill) return;
    let timer = 0;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setRelaid((n) => n + 1), 300);
    });
    observer.observe(pill);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [preview]);
  useEffect(() => {
    if (preview || isExtraDock || slidAway) return;
    let alive = true;
    // Bounding rects include the pill's slide transform: wait for the reveal (460 ms) to settle.
    const timer = window.setTimeout(() => {
      void screenOrigin()
        .then((origin) => {
          if (!alive) return;
          const icons = !genie
            ? []
            : apps.flatMap((a) => {
                const el = document.querySelector(`[data-app-id="${CSS.escape(a.id)}"] [data-mag-icon]`);
                if (!el) return [];
                const rect = toScreen(el.getBoundingClientRect(), origin);
                return a.windows.map((w): [number, ScreenRect] => [w.hwnd, rect]);
              });
          const key = JSON.stringify(icons);
          if (key === sentIcons.current) return;
          sentIcons.current = key;
          void ipc.setDockIconRects(icons).catch(() => undefined);
        })
        .catch(() => undefined);
    }, 500);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [apps, preview, genie, slidAway, edge, relaid]);

  // Files dragged from Explorer: Tauri's native drop handler gives real paths (HTML5 drop does not).
  const [dropId, setDropId] = useState<string | null>(null);
  const [drops, setDrops] = useState<Record<string, number>>({});
  const appsRef = useRef(apps);
  appsRef.current = apps;
  useEffect(() => {
    if (preview) return;
    const hit = (p: { x: number; y: number }) =>
      document.elementFromPoint(p.x / devicePixelRatio, p.y / devicePixelRatio)?.closest<HTMLElement>("[data-app-id]")?.dataset.appId ?? null;
    const onStrip = (p: { x: number; y: number }) => {
      const r = stripRef.current?.getBoundingClientRect();
      const x = p.x / devicePixelRatio;
      const y = p.y / devicePixelRatio;
      // A little slack: the bar's padding around the icons counts too.
      return !!r && x >= r.left - 24 && x <= r.right + 24 && y >= r.top - 24 && y <= r.bottom + 24;
    };
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "leave") return setDropId(null);
      const id = hit(payload.position);
      if (payload.type !== "drop") return setDropId(id);
      setDropId(null);
      const app = appsRef.current.find((a) => a.id === id);
      // Programs (.exe / .lnk) dropped on the bar but not on an icon: pinned to the dock.
      const programs = payload.paths.filter((p) => /\.(exe|lnk)$/i.test(p));
      if (!app && programs.length > 0 && onStrip(payload.position)) {
        ipc.pinPaths(programs).catch((e) => setError(errorMessage(e)));
        return;
      }
      const target = app?.launchPath ?? app?.exePath;
      if (!app || !target || payload.paths.length === 0) return;
      setDrops((d) => ({ ...d, [app.id]: (d[app.id] ?? 0) + 1 }));
      ipc.openFilesWith(target, payload.paths).catch((e) => setError(errorMessage(e)));
    });
    return () => void off.then((f) => f());
  }, [preview]);
  // A file held over a running app's icon brings its window forward, like the Windows taskbar (#26): the file
  // can then be dropped into the app itself.
  useEffect(() => {
    const app = dropId ? appsRef.current.find((a) => a.id === dropId) : undefined;
    const win = app?.windows.find((w) => w.isActive) ?? app?.windows[0];
    if (!win) return;
    const timer = window.setTimeout(() => void ipc.focusAppWindow(win.hwnd).catch(() => undefined), 700);
    return () => window.clearTimeout(timer);
  }, [dropId]);

  return (
    <div className={`flex shrink-0 items-center ${vertical ? "w-full flex-col" : "h-full"}`} title={error ?? undefined}>
      <div ref={stripRef} data-mag-group="apps" className={`flex items-center gap-[2px] ${vertical ? "w-full flex-col" : "h-full"}`}>
        {shown.map((app, i) => (
          <AppButton key={app.id} app={app} onError={setError} onHoverStart={hoverStart} onHoverEnd={scheduleClose} onDismissPreview={dismissPreview} dropTarget={dropId === app.id} dropCount={drops[app.id] ?? 0} drag={handlers} dragStyle={dragStyle(i, app.id)} />
        ))}
        {apps.length === 0 && (vertical
          ? <AppWindowIcon size={16} className="lb-muted" aria-label={t("apps.none")} />
          : <div className="whitespace-nowrap px-2 lb-muted">{t("apps.none")}</div>
        )}
      </div>
      {!slidAway && hover && hovered && (
        <WindowPreviewCard app={hovered} anchor={hover.rect} onPointerEnter={keepPreview} onPointerLeave={scheduleClose} onDone={dismissPreview} />
      )}
      <div className="lb-apps-sep mx-[calc(var(--lb-gap)+2px)] h-[55%] w-px shrink-0" style={{ background: "var(--lb-track)" }} aria-hidden />
    </div>
  );
}
