// « Afficher les icônes cachées »: one rounded glass tile with a chevron (^ docked at the bottom, v at
// the top), directly left of the clock tile. No tray icon lives in the bar itself; the chevron opens
// a dark frosted card floating 10px above it with every notification-area app, Orbit included,
// in a 5-column grid of crisp icons (name tooltip on hover).
//
// Right click asks the app for its own menu. Shift + right click always uses Orbit's controls.
// The Windows taskbar and overflow flyout stay hidden.

import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ExternalLink, Power, Settings, type LucideIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Popover, placeBeside } from "../components/ui";
import { UsbDriveRows, useUsbDrives } from "./UsbEjectWidget";
import { useHub } from "../engine/DataHub";
import { StopNotice, TrayGlyph, useTrayIcons, useTrayStop } from "../components/BackgroundApps";
import { useI18n } from "../i18n";
import { useCapture } from "../lib/hitRegions";
import { errorMessage, ipc } from "../lib/ipc";
import { usePreview } from "../lib/hooks";
import type { TrayAction, TrayIcon, WidgetProps } from "../types/orbit";

const SAMPLE: TrayIcon[] = [
  { id: "s0", name: "Orbit", exe: "", iconPng: null, isHiddenOverflow: true, canQuit: false, isSelf: true },
  { id: "s1", name: "Riot Client", exe: "", iconPng: null, isHiddenOverflow: true, canQuit: true, isSelf: false },
  { id: "s2", name: "Discord", exe: "", iconPng: null, isHiddenOverflow: true, canQuit: true, isSelf: false },
  { id: "s3", name: "AMD Software", exe: "", iconPng: null, isHiddenOverflow: true, canQuit: true, isSelf: false },
];

/** Smaller glyphs with a full 24px pointer target, including at the edges. */
const COLUMNS = 5;
const CELL = 24;
const ICON = 18;
const GAP = 4;
const PAD = 8;
const CARD_WIDTH = COLUMNS * CELL + (COLUMNS - 1) * GAP + 2 * PAD + 2;
/** A click that closes an app menu over the card gives Orbit the focus a moment later. */
const MENU_FOCUS_SETTLE_MS = 150;

const CARD_SURFACE: CSSProperties = {
  borderRadius: 14,
  // The theme's popover finish (clear glossy sheen on the liquid-glass themes).
  background: "var(--lb-menu)",
  backdropFilter: "blur(30px) saturate(160%)",
  WebkitBackdropFilter: "blur(30px) saturate(160%)",
  border: "var(--lb-border)",
  boxShadow: "0 18px 50px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.25), inset 0 1px 0 rgb(255 255 255 / 0.14)",
  padding: PAD,
};

type TrayTarget = Pick<TrayIcon, "id" | "exe" | "isSelf"> & { index: number };

// Explorer can reuse a slot after an app exits. Never transfer an open menu to its replacement.
function currentIcon(list: TrayIcon[], target: TrayTarget | null) {
  if (!target) return null;
  const icon = list[target.index];
  return icon && icon.id === target.id && icon.exe === target.exe && icon.isSelf === target.isSelf ? icon : null;
}

interface MenuState {
  icon: TrayIcon;
  /** Anchor: the icon's rect at the time of the right click. */
  rect: DOMRect;
}

function TrayMenu(props: { menu: MenuState; onAction: (icon: TrayIcon, action: TrayAction) => void; onClose: () => void }) {
  const { menu, onAction, onClose } = props;
  const { t } = useI18n();
  const position = useHub((s) => s.position);
  const ref = useRef<HTMLDivElement | null>(null);
  const width = 228;
  const [style, setStyle] = useState<CSSProperties>({ visibility: "hidden", width });
  useCapture(true);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight;
    const r = menu.rect;
    const left = Math.min(Math.max(8, r.left + r.width / 2 - width / 2), window.innerWidth - width - 8);
    if (position === "left" || position === "right") {
      setStyle({ ...placeBeside(r, width, h, position), width });
      return;
    }
    const top = position === "bottom" ? Math.max(8, r.top - h - 10) : Math.min(window.innerHeight - h - 8, r.bottom + 10);
    setStyle({ left, top, width });
  }, [menu, position]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const t0 = window.setTimeout(() => {
      document.addEventListener("pointerdown", onDown, true);
      document.addEventListener("contextmenu", onDown as unknown as EventListener, true);
    }, 0);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onClose);
    return () => {
      window.clearTimeout(t0);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("contextmenu", onDown as unknown as EventListener, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const items: { action: TrayAction; label: string; icon: LucideIcon; danger?: boolean }[] = [
    { action: "open", label: t("tray.open"), icon: ExternalLink },
    { action: "settings", label: t("tray.settings"), icon: Settings },
  ];
  if (menu.icon.isSelf || menu.icon.canQuit) items.push({ action: "quit", label: t("tray.quit"), icon: Power, danger: true });

  return createPortal(
    <div
      ref={ref}
      role="menu"
      data-testid="tray-menu"
      className="lb-menu lb-pop fixed z-[100] p-1.5"
      style={{ ...style, borderRadius: 14, color: "var(--lb-text)" }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div data-testid="tray-menu-header" className="flex items-center gap-2.5 px-2.5 pb-2 pt-1.5">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center">
          <TrayGlyph icon={menu.icon} size={22} />
        </span>
        <span className="min-w-0 flex-1 truncate font-semibold" title={menu.icon.name}>
          {menu.icon.name}
        </span>
      </div>
      <div className="mx-2 mb-1 h-px" style={{ background: "var(--lb-track)" }} />
      {items.map((item) => (
        <button
          key={item.action}
          role="menuitem"
          data-testid={`tray-menu-${item.action}`}
          className="lb-menu-row flex h-[30px] w-full items-center gap-2.5 rounded-[8px] border-none bg-transparent px-2.5 text-start"
          style={{ color: item.danger ? "var(--lb-red)" : "inherit" }}
          onClick={() => {
            onClose();
            onAction(menu.icon, item.action);
          }}
        >
          <item.icon size={14} className="shrink-0 opacity-80" />
          <span className="flex-1 truncate">{item.label}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}

export function HiddenTrayButton({ preview: previewProp }: WidgetProps) {
  const { t } = useI18n();
  const preview = usePreview() || Boolean(previewProp);
  const position = useHub((s) => s.position);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const hidden = useHub((s) => s.fullscreen);
  const { icons, loaded, failed, load } = useTrayIcons(open && !hidden && !preview);
  const control = useTrayStop(load);
  const { dismiss } = control;
  const [error, setError] = useState<string | null>(null);
  // Viewport coordinates: the name lives in a portal above the card, so the card never clips it (a single row
  // of icons left no room below a top-row icon) and never scrolls sideways under a long one.
  const list = preview ? SAMPLE : icons;
  const [tip, setTip] = useState<(TrayTarget & { x: number; y: number; below: boolean }) | null>(null);
  const [menu, setMenu] = useState<(TrayTarget & { rect: DOMRect }) | null>(null);
  const menuRequest = useRef(0);
  const nativeMenu = useRef(false);
  const tipIcon = currentIcon(list, tip);
  const menuIcon = currentIcon(list, menu);
  useLayoutEffect(() => {
    if (tip && !tipIcon) setTip(null);
    if (menu && !menuIcon) setMenu(null);
  }, [tip, tipIcon, menu, menuIcon]);
  const tipRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el || !tip) return;
    const max = Math.max(8, window.innerWidth - el.offsetWidth - 8);
    el.style.left = `${Math.min(max, Math.max(8, tip.x - el.offsetWidth / 2))}px`;
  }, [tip, tipIcon?.name]);

  const closeCard = useCallback(() => {
    menuRequest.current++;
    nativeMenu.current = false;
    setOpen(false);
    setMenu(null);
    setTip(null);
    dismiss();
  }, [dismiss]);
  const closeMenu = useCallback(() => setMenu(null), []);
  // USB drives live in this card too: listed under the icons while something is plugged in.
  const usb = useUsbDrives(preview);
  // Closing a window sometimes transfers focus. Keep the result visible.
  const closing = control.state?.kind === "busy";
  const closeCardUnlessQuitting = useCallback(() => { if (!closing) closeCard(); }, [closing, closeCard]);
  const onWindowBlur = useCallback(() => {
    if (!nativeMenu.current) closeCardUnlessQuitting();
  }, [closeCardUnlessQuitting]);

  const run = (icon: TrayIcon, action: TrayAction) => {
    if (preview) return;
    setError(null);
    if (icon.isSelf) {
      if (action === "quit") void ipc.restoreTaskbarAndQuit();
      else void ipc.openWindow("settings").catch((e) => setError(errorMessage(e)));
      return;
    }
    if (action === "quit") void control.stop(icon);
    else void ipc.trayIconAction(icon, action).catch((e) => setError(errorMessage(e)));
  };

  // Points where the hidden icons open: toward the screen centre.
  const Chevron = { bottom: ChevronUp, top: ChevronDown, left: ChevronRight, right: ChevronLeft }[position];
  const label = t("tray.showHidden");

  return (
    <div className="flex h-full shrink-0 items-center">
      <button
        ref={anchor}
        data-testid="tray-chevron"
        className="lb-card lb-tray-chevron lb-focus relative flex h-full shrink-0 items-center justify-center border-none"
        style={{ width: "max(24px, var(--lb-cell))", ["--lb-chevron-nudge" as string]: position === "bottom" ? "-1px" : "1px" }}
        title={error ?? label}
        aria-label={label}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          if (preview) return;
          setMenu(null);
          if (open) closeCard();
          else setOpen(true);
        }}
      >
        <Chevron size={14} strokeWidth={2.2} className="lb-muted" />
        {error && <span className="absolute end-[5px] top-[6px] h-1.5 w-1.5 rounded-full" style={{ background: "var(--lb-amber)" }} aria-hidden />}
      </button>
      <Popover anchor={anchor} open={open} onClose={closeCardUnlessQuitting} onWindowBlur={onWindowBlur} width={control.state ? 292 : CARD_WIDTH} surface={CARD_SURFACE} testId="tray-card">
        <StopNotice control={control} />
        {failed && <div role="alert" className="text-center text-[12px]">{t("sysmenu.unavailable")}</div>}
        <div data-testid="tray-panel" className="relative">
          {list.length > 0 ? (
            <div
              ref={gridRef}
              data-testid="tray-grid"
              className="grid justify-items-center"
              style={{ gridTemplateColumns: `repeat(${COLUMNS}, 1fr)`, gap: GAP }}
            >
              {list.map((icon, index) => (
                <button
                  key={icon.id}
                  data-testid="tray-icon"
                  disabled={control.blocked}
                  data-self={icon.isSelf ? "" : undefined}
                  className="lb-tray-cell lb-focus flex items-center justify-center border-none bg-transparent p-0"
                  style={{ width: CELL, height: CELL }}
                  aria-label={icon.name}
                  onPointerEnter={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    // Above the icon, unless the window's top edge is too close (36 px = the name + its 9 px gap).
                    const below = r.top < 36;
                    setTip({ index, id: icon.id, exe: icon.exe, isSelf: icon.isSelf, x: r.left + r.width / 2, y: below ? r.bottom : r.top, below });
                  }}
                  onPointerLeave={() => setTip(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeCard();
                    run(icon, "open");
                  }}
                  onContextMenu={async (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (control.blocked) return;
                    const request = ++menuRequest.current;
                    nativeMenu.current = false;
                    const rect = e.currentTarget.getBoundingClientRect();
                    setTip(null);
                    setMenu(null);
                    if (icon.canShowMenu && !icon.isSelf && !e.shiftKey) {
                      nativeMenu.current = true;
                      try {
                        // Resolves once the app's menu has closed.
                        await ipc.trayIconAction(icon, "menu");
                        // A click outside, a command or Escape leaves the focus elsewhere: close the card as Windows does.
                        window.setTimeout(() => {
                          if (request === menuRequest.current && !document.hasFocus()) closeCardUnlessQuitting();
                        }, MENU_FOCUS_SETTLE_MS);
                        return;
                      } catch (err) {
                        // A late reply must not reopen a dismissed popup or target a new process.
                        if (request !== menuRequest.current) return;
                        if (err === "tray_changed") {
                          void load();
                          return;
                        }
                      } finally {
                        if (request === menuRequest.current) nativeMenu.current = false;
                      }
                    }
                    setMenu({ index, id: icon.id, exe: icon.exe, isSelf: icon.isSelf, rect });
                  }}
                >
                  <TrayGlyph icon={icon} size={ICON} />
                </button>
              ))}
            </div>
          ) : (
            <div className="py-1 text-center" style={{ fontSize: "var(--lb-small)", color: "rgba(255, 255, 255, 0.6)" }}>
              {loaded ? t("tray.none") : t("tray.loading")}
            </div>
          )}
          {tip && tipIcon &&
            createPortal(
              <div ref={tipRef} data-testid="tray-tooltip" className="lb-tray-tip" data-below={tip.below ? "" : undefined} style={{ top: tip.y }}>
                {tipIcon.name}
              </div>,
              document.body,
            )}
        </div>
        {usb.drives && usb.drives.length > 0 && (
          <div data-testid="tray-usb" className="mt-3">
            <div className="mb-1.5 text-[11px] font-semibold" style={{ color: "rgba(255, 255, 255, 0.6)" }}>{t("widget.usb.name")}</div>
            {usb.error && <div className="mb-1.5 text-[11.5px]" style={{ color: "var(--lb-red)" }}>{usb.error}</div>}
            <UsbDriveRows drives={usb.drives} busy={usb.busy} onEject={usb.eject} />
          </div>
        )}
      </Popover>
      {menu && menuIcon && <TrayMenu menu={{ icon: menuIcon, rect: menu.rect }} onAction={run} onClose={closeMenu} />}
    </div>
  );
}
