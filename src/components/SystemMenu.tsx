// The Windows button at the far left of the dock, right against the app icons, and its menu laid out
// like the Windows 11 Start menu in glass: app search on top, the Orbit pins as an « Épinglé » grid,
// option rows with liquid glass switches (network, Bluetooth, Mode Clear, Ambiance Musique, Do not
// disturb) and Windows settings, and the user + power footer (lock, sleep, restart and shut down, the last two behind an
// in-menu confirmation). Closes on an outside click or Escape.

import {
  ArrowLeft,
  Bluetooth,
  ImagePlus,
  ChevronRight,
  LayoutGrid,
  EthernetPort,
  Lock,
  Moon,
  Droplets,
  Ellipsis,
  Gamepad2,
  Headphones,
  Keyboard,
  Laptop,
  Mouse,
  Plus,
  RefreshCw,
  ScreenShare,
  Smartphone,
  WifiHigh,
  WifiLow,
  WifiZero,
  MoonStar,
  Music2,
  PanelsTopLeft,
  Power,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  User,
  Wifi,
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { AppIcon } from "./AppIcon";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { LiquidGlassToggle } from "./LiquidGlassToggle";
import { PanelBackdrop, type BackdropState } from "./PanelBackdrop";
import { Popover, openSettings } from "./ui";
import { useI18n } from "../i18n";
import { patchSettings, useAppList, useSettings } from "../lib/hooks";
import { orderApps } from "../lib/dockApps";
import { acquireWinKey, canElevate, errorMessage, ipc, isExtraDock, subscribe } from "../lib/ipc";
import { uninstallItem } from "../lib/uninstall";
import { useRadios } from "../widgets/SystemWidgets";
import { EXTENSIONS, StillFrame, mayAnimate } from "../widgets/MediaFrameWidget";
import { useHub } from "../engine/DataHub";
import { clamp } from "../lib/format";
import { APP_ICON_URL, MATTE_THEMES, ICON_TILE_BACKGROUND, THEMES } from "../engine/ThemeEngine";
import type { AppHit, BtDevice, WifiNetwork } from "../types/orbit";

/** Icons share one stroke weight across the button and the menu. */
const STROKE = 1.75;
/** Start-menu surface: radius 24, padding 14 -> inner tiles and rows use 24 - 14 = 10. */
const RADIUS = 24;
const PAD = 14;
const INNER = RADIUS - PAD;
/** Width of the Start-style menu (the native-options list keeps the same card). */
const MENU_WIDTH = 540;
/** Pinned grid: 6 columns x 2 rows, like the Windows 11 Start menu. */
const PINNED_MAX = 12;

const SURFACE: CSSProperties = {
  borderRadius: RADIUS,
  padding: PAD,
  background: "var(--lb-menu)",
  border: "1px solid rgb(255 255 255 / 0.14)",
  boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.16), inset 0 0 0 1px rgb(255 255 255 / 0.03), var(--lb-shadow)",
  backdropFilter: "blur(30px) saturate(170%)",
  WebkitBackdropFilter: "blur(30px) saturate(170%)",
};

type PowerKind = "lock" | "sleep" | "restart" | "shutdown";


/** One app in the « Épinglé » grid / search results: icon over a two-line-max name, like Start. */
function AppCell({ name, iconKey, onClick, onContextMenu, active, testId }: { name: string; iconKey: string; onClick: (e: React.MouseEvent) => void; onContextMenu: (e: React.MouseEvent) => void; active?: boolean; testId: string }) {
  return (
    <button
      data-testid={testId}
      data-active={active || undefined}
      title={name}
      className="lb-row lb-focus flex min-w-0 flex-col items-center gap-1.5 border-none bg-transparent px-1 pb-1.5 pt-2.5"
      style={{ borderRadius: INNER, color: "var(--lb-text)" }}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      <AppIcon iconKey={iconKey} size={30} />
      <span className="line-clamp-2 w-full text-center text-[11px] leading-tight">{name}</span>
    </button>
  );
}

/** One option at the bottom of the Start menu: icon, name and the liquid glass switch (or a chevron for
 *  links such as Ethernet / Windows settings). The whole row toggles; the switch mirrors it. */
function OptionRow(props: { icon: LucideIcon; label: string; title: string; checked?: boolean | null; busy?: boolean; onClick: () => void; testId: string; onMore?: () => void; moreLabel?: string }) {
  const { icon: Icon, label, title, checked, busy, onClick, testId, onMore, moreLabel } = props;
  const isSwitch = checked !== undefined;
  return (
    <div
      data-testid={testId}
      title={title}
      className="lb-row flex min-w-0 items-center gap-2.5 py-1.5 ps-2.5 pe-2"
      style={{ borderRadius: INNER, background: "rgb(255 255 255 / 0.05)", boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.07)", opacity: busy ? 0.6 : 1 }}
    >
      <Icon size={16} strokeWidth={STROKE} className="shrink-0" style={{ color: checked ? "var(--lb-accent)" : "var(--lb-muted)" }} />
      <span className="min-w-0 flex-1 truncate text-[12px] font-medium">{label}</span>
      {onMore && (
        <button data-testid={`${testId}-more`} className="lb-icon-btn lb-focus h-6 w-6 shrink-0" style={{ borderRadius: INNER - 4 }} aria-label={moreLabel} title={moreLabel} onClick={onMore}>
          <Ellipsis size={15} strokeWidth={STROKE} />
        </button>
      )}
      {isSwitch ? (
        <LiquidGlassToggle size={20} label={label} onText="" offText="" checked={checked === true} disabled={busy || checked === null} onChange={onClick} />
      ) : (
        <button className="lb-icon-btn lb-focus h-7 w-7 shrink-0" style={{ borderRadius: INNER - 3 }} aria-label={title} onClick={onClick}>
          <ChevronRight className="rtl-flip" size={15} strokeWidth={STROKE} />
        </button>
      )}
    </div>
  );
}

/** Footer icon button (Orbit settings, native options, power). */
function FooterButton({ icon: Icon, label, onClick, testId, expanded }: { icon: LucideIcon; label: string; onClick: () => void; testId: string; expanded?: boolean }) {
  return (
    <button data-testid={testId} title={label} aria-label={label} aria-expanded={expanded} className="lb-icon-btn lb-focus h-9 w-9" style={{ borderRadius: INNER }} onClick={onClick}>
      <Icon size={17} strokeWidth={STROKE} />
    </button>
  );
}

// shortcut: labels are the requested French strings, not i18n keys; move them to translations.ts if the menu must follow the UI language.
const WINX = [
  "apps", "power-options", "eventvwr", "system", "devmgmt", "network", "diskmgmt", "compmgmt", "terminal", "terminal-admin",
  null,
  "taskmgr", "settings", "explorer", "search", "run",
  null,
] as const;

function WinxRow({ label, onClick, testId, chevron, expanded }: { label: string; onClick: () => void; testId: string; chevron?: boolean; expanded?: boolean }) {
  return (
    <button
      data-testid={testId}
      aria-expanded={expanded}
      className="lb-row lb-focus flex w-full items-center gap-2.5 border-none bg-transparent px-2 py-[5px] text-start"
      style={{ borderRadius: INNER }}
      onClick={onClick}
    >
      <span className="min-w-0 flex-1 truncate text-[12px] font-medium">{label}</span>
      {chevron && <ChevronRight size={14} strokeWidth={STROKE} className="rtl-flip shrink-0 lb-faint" style={{ transform: expanded ? "rotate(90deg)" : undefined, transition: "transform 160ms ease" }} />}
    </button>
  );
}

const Separator = () => <div className="mx-1.5 my-1 h-px" style={{ background: "var(--lb-track)" }} />;

/** The radio switch a sub-view shows in its header when it stands alone (Quick Toggles flyout). */
export interface RadioSwitch {
  on: boolean | null;
  busy: boolean;
  onToggle: () => void;
}

/** Header of a sub-view: back arrow + title (title alone without `onBack`), optional action and radio switch. */
function SubHeader({ title, onBack, action, radio }: { title: string; onBack?: () => void; action?: { label: string; icon: LucideIcon; onClick: () => void; spinning?: boolean }; radio?: RadioSwitch }) {
  const Action = action?.icon;
  return (
    <div className="flex items-center gap-1">
      {onBack ? (
        <button data-testid="sub-back" className="lb-row lb-focus flex min-w-0 flex-1 items-center gap-2 border-none bg-transparent px-2 py-1.5 text-start" style={{ borderRadius: INNER }} onClick={onBack} autoFocus>
          <ArrowLeft size={15} strokeWidth={STROKE} className="rtl-flip shrink-0 lb-muted" />
          <span className="truncate text-[12px] font-semibold">{title}</span>
        </button>
      ) : (
        <span className="min-w-0 flex-1 truncate px-2 py-1.5 text-[13px] font-semibold">{title}</span>
      )}
      {action && Action && (
        <button className="lb-icon-btn lb-focus h-7 w-7 shrink-0" style={{ borderRadius: INNER - 3 }} aria-label={action.label} title={action.label} onClick={action.onClick}>
          <Action size={14} strokeWidth={STROKE} className={action.spinning ? "animate-spin" : undefined} />
        </button>
      )}
      {radio && (
        <span className="ms-1 me-1 flex shrink-0">
          <LiquidGlassToggle size={20} label={title} onText="" offText="" checked={radio.on === true} disabled={radio.busy || radio.on === null} onChange={radio.onToggle} />
        </span>
      )}
    </div>
  );
}

const signalIcon = (signal: number): LucideIcon => (signal >= 75 ? Wifi : signal >= 50 ? WifiHigh : signal >= 25 ? WifiLow : WifiZero);

/** « Wi-Fi … »: visible networks, connect with a saved (or open) profile, disconnect. A secured network
 *  Windows has no profile for needs its password typed in Windows' own Wi-Fi page. */
export function WifiView({ radioOn, onBack, openPage, radio }: { radioOn: boolean | null; onBack?: () => void; openPage: (uri: string) => void; radio?: RadioSwitch }) {
  const { t } = useI18n();
  const [nets, setNets] = useState<WifiNetwork[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const load = useCallback((rescan: boolean) => {
    if (rescan) setScanning(true);
    ipc
      .wifiNetworks(rescan)
      .then((list) => {
        if (!alive.current) return;
        setNets(list);
        setError(null);
      })
      .catch((e) => alive.current && setError(errorMessage(e)))
      .finally(() => {
        // A scan settles within ~4 s: read the list again once it has.
        if (rescan)
          window.setTimeout(() => {
            if (!alive.current) return;
            setScanning(false);
            load(false);
          }, 4000);
      });
  }, []);
  useEffect(() => {
    if (radioOn !== false) load(true);
  }, [load, radioOn]);

  const act = (net: WifiNetwork) => {
    setBusy(net.ssid);
    const call = net.connected ? ipc.wifiDisconnect() : ipc.wifiConnect(net.ssid);
    call
      .then(() =>
        window.setTimeout(() => {
          if (!alive.current) return;
          setBusy(null);
          load(false);
        }, 2500),
      )
      .catch((e) => {
        setBusy(null);
        if (errorMessage(e) === "password") openPage("ms-settings:network-wifi");
        else setError(errorMessage(e));
      });
  };

  const note = (text: string, link?: { label: string; uri: string }) => (
    <div className="px-2.5 py-5 text-center text-[12px] leading-snug lb-muted">
      {text}
      {link && (
        <button className="lb-focus mt-2 block w-full border-none bg-transparent text-[12px] font-semibold" style={{ color: "var(--lb-accent)" }} onClick={() => openPage(link.uri)}>
          {link.label}
        </button>
      )}
    </div>
  );

  return (
    <div role="dialog" aria-label={t("sysmenu.wifi")} data-testid="wifi-view">
      <SubHeader title={t("sysmenu.wifi")} onBack={onBack} radio={radio} action={radioOn === false ? undefined : { label: t("net.rescan"), icon: RefreshCw, onClick: () => load(true), spinning: scanning }} />
      <Separator />
      {radioOn === false ? (
        note(t("net.wifiOff"))
      ) : error === "location" ? (
        note(t("net.location"), { label: t("net.locationOpen"), uri: "ms-settings:privacy-location" })
      ) : error && !nets ? (
        note(error)
      ) : !nets ? (
        note(t("net.scanning"))
      ) : nets.length === 0 ? (
        note(t("net.empty"))
      ) : (
        <div className="max-h-[296px] overflow-y-auto" role="list" aria-label={t("net.networks")}>
          {nets.map((n) => {
            const Icon = signalIcon(n.signal);
            const state = n.connected ? t("sysmenu.connected") : n.saved ? t("net.saved") : n.secured ? t("net.secured") : t("net.open");
            return (
              <div key={n.ssid} role="listitem" data-testid="wifi-net" className="lb-row flex items-center gap-2.5 px-2 py-[5px]" style={{ borderRadius: INNER, opacity: busy && busy !== n.ssid ? 0.55 : 1 }}>
                <Icon size={16} strokeWidth={STROKE} className="shrink-0" style={{ color: n.connected ? "var(--lb-accent)" : "var(--lb-muted)" }} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-medium">{n.ssid}</span>
                  <span className="flex items-center gap-1 text-[10.5px] lb-muted">
                    {n.secured && <Lock size={9} strokeWidth={2.2} className="shrink-0" />}
                    {state}
                  </span>
                </span>
                <button
                  className="lb-focus shrink-0 border-none px-2.5 py-1 text-[11px] font-semibold"
                  style={{ borderRadius: INNER - 4, background: n.connected ? "rgb(255 255 255 / 0.08)" : "var(--lb-accent)", color: n.connected ? "var(--lb-text)" : "#fff" }}
                  disabled={busy !== null}
                  onClick={() => act(n)}
                >
                  {busy === n.ssid ? "…" : n.connected ? t("net.disconnect") : t("net.connect")}
                </button>
              </div>
            );
          })}
        </div>
      )}
      {error && nets && error !== "location" && (
        <div className="px-2.5 pb-1 text-[11px]" style={{ color: "var(--lb-red)" }}>
          {error}
        </div>
      )}
      <Separator />
      <WinxRow testId="wifi-settings" label={t("sysmenu.openSettings", { label: t("sysmenu.wifi") })} chevron onClick={() => openPage("ms-settings:network-wifi")} />
    </div>
  );
}

const BT_ICONS: Record<string, LucideIcon> = { audio: Headphones, mouse: Mouse, keyboard: Keyboard, phone: Smartphone, controller: Gamepad2, computer: Laptop };

/** « Bluetooth … »: paired devices and whether each is connected, then the devices nearby with « Pair ». Windows has
 *  no public API for another app to connect a paired device, so a paired row opens Windows' Bluetooth page; a device
 *  that needs a PIN to pair does too. */
export function BluetoothView({ radioOn, onBack, openPage, radio }: { radioOn: boolean | null; onBack?: () => void; openPage: (uri: string) => void; radio?: RadioSwitch }) {
  const { t } = useI18n();
  const [devices, setDevices] = useState<BtDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pairing, setPairing] = useState<string | null>(null);
  // Nearby devices come from a ~6 s scan, apart from the paired list (instant). null = scanning.
  const [found, setFound] = useState<BtDevice[] | null>([]);
  const scan = useRef(0);
  const load = useCallback(() => {
    setError(null);
    ipc
      .bluetoothDevices()
      .then(setDevices)
      .catch((e) => setError(errorMessage(e)));
    const id = ++scan.current; // a rescan or a closed view drops an older scan's answer
    if (radioOn === false) return setFound([]);
    setFound(null);
    ipc
      .bluetoothNearby()
      .then((d) => scan.current === id && setFound(d))
      .catch(() => scan.current === id && setFound([]));
  }, [radioOn]);
  // Reloaded when the radio comes on: nothing is listed nearby while it is off.
  useEffect(() => {
    load();
    return () => void scan.current++;
  }, [load]);
  const pair = (d: BtDevice) => {
    setPairing(d.id);
    ipc
      .bluetoothPair(d.id)
      .then(load)
      .catch((e) => (errorMessage(e) === "pin" ? openPage("ms-settings:bluetooth") : setError(errorMessage(e))))
      .finally(() => setPairing(null));
  };
  const paired = devices?.filter((d) => d.paired) ?? [];
  const scanning = found === null && radioOn !== false;
  const nearby = radioOn === false ? [] : (found ?? []);

  const empty = (text: string) => <div className="px-2.5 py-5 text-center text-[12px] lb-muted">{text}</div>;

  return (
    <div role="dialog" aria-label={t("sysmenu.bluetooth")} data-testid="bt-view">
      <SubHeader title={t("sysmenu.bluetooth")} onBack={onBack} radio={radio} action={{ label: t("net.rescan"), icon: RefreshCw, onClick: load }} />
      <Separator />
      {radioOn === false && <div className="px-2.5 pb-1 pt-1 text-[11px] lb-muted">{t("bt.off")}</div>}
      {error ? (
        empty(error)
      ) : !devices ? (
        empty(t("common.loading"))
      ) : paired.length === 0 && nearby.length === 0 && !scanning ? (
        empty(t("bt.empty"))
      ) : (
        <div className="max-h-[296px] overflow-y-auto">
        <div role="list" aria-label={t("bt.devices")}>
          {paired.map((d) => {
            const Icon = BT_ICONS[d.kind] ?? Bluetooth;
            return (
              <button
                key={d.id}
                role="listitem"
                data-testid="bt-device"
                className="lb-row lb-focus flex w-full items-center gap-2.5 border-none bg-transparent px-2 py-[5px] text-start"
                style={{ borderRadius: INNER, color: "var(--lb-text)" }}
                title={t("bt.manage")}
                onClick={() => openPage("ms-settings:bluetooth")}
              >
                <Icon size={16} strokeWidth={STROKE} className="shrink-0" style={{ color: d.connected ? "var(--lb-accent)" : "var(--lb-muted)" }} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-medium">{d.name}</span>
                  <span className="block text-[10.5px] lb-muted">{d.connected ? t("sysmenu.connected") : t("bt.paired")}</span>
                </span>
                <ChevronRight size={14} strokeWidth={STROKE} className="rtl-flip shrink-0 lb-faint" />
              </button>
            );
          })}
        </div>
        {(nearby.length > 0 || scanning) && (
          <div role="list" aria-label={t("bt.nearby")} aria-busy={scanning}>
            <div className="px-2 pb-0.5 pt-1.5 text-[10.5px] font-semibold uppercase tracking-wide lb-muted">{t("bt.nearby")}</div>
            {scanning && <div className="px-2 py-[5px] text-[11px] lb-muted">{t("bt.searching")}</div>}
            {nearby.map((d) => {
              const Icon = BT_ICONS[d.kind] ?? Bluetooth;
              return (
                <div key={d.id} role="listitem" data-testid="bt-nearby" className="lb-row flex items-center gap-2.5 px-2 py-[5px]" style={{ borderRadius: INNER, opacity: pairing && pairing !== d.id ? 0.55 : 1 }}>
                  <Icon size={16} strokeWidth={STROKE} className="shrink-0 lb-muted" />
                  <span className="min-w-0 flex-1 truncate text-[12px] font-medium">{d.name}</span>
                  <button
                    className="lb-focus shrink-0 border-none px-2.5 py-1 text-[11px] font-semibold"
                    style={{ borderRadius: INNER - 4, background: "var(--lb-accent)", color: "#fff" }}
                    disabled={pairing !== null}
                    onClick={() => pair(d)}
                  >
                    {pairing === d.id ? "…" : t("bt.pair")}
                  </button>
                </div>
              );
            })}
          </div>
        )}
        </div>
      )}
      <Separator />
      <button className="lb-row lb-focus flex w-full items-center gap-2.5 border-none bg-transparent px-2 py-[5px] text-start" style={{ borderRadius: INNER, color: "var(--lb-text)" }} onClick={() => openPage("ms-settings:bluetooth")}>
        <Plus size={15} strokeWidth={STROKE} className="shrink-0 lb-muted" />
        <span className="text-[12px] font-medium">{t("bt.add")}</span>
      </button>
    </div>
  );
}

function SystemMenuBody({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const settings = useSettings();
  const { state, toggle, busy, last } = useRadios();
  const [confirm, setConfirm] = useState<"restart" | "shutdown" | null>(null);
  const [view, setView] = useState<"main" | "winx" | "wifi" | "bluetooth">("main");
  const [powerOpen, setPowerOpen] = useState(false);
  const [powerMenu, setPowerMenu] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<AppHit[]>([]);
  const apps = useAppList("menu");
  const pinned = orderApps(apps, settings?.appOrder ?? [])
    .flatMap((a) => a.pinnedPath ? [{ name: a.name, path: a.pinnedPath, iconKey: a.iconKey }] : [])
    .slice(0, PINNED_MAX);
  const [userName, setUserName] = useState("");
  const [cellMenu, setCellMenu] = useState<{ x: number; y: number; path: string; name: string } | null>(null);
  const firstRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    // Start opens with the caret in the search box; the native-options list focuses its first row.
    if (view === "main") searchRef.current?.focus({ preventScroll: true });
    else if (view === "winx") firstRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, [view]);

  useEffect(() => {
    void ipc.userDisplayName().then(setUserName).catch(() => undefined);
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!q) return;
    let alive = true;
    // Short debounce: the index answers fast, this only spares a call per keystroke.
    const timer = window.setTimeout(() => {
      void ipc
        .searchInstalledApps(q)
        .then((r) => alive && setResults(r))
        .catch(() => alive && setResults([]));
    }, 90);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  const winx = (id: string, label: string) => {
    onClose();
    ipc.openWinxItem(id).catch((err) => {
      void ipc.pushToast({ id: `winx-${id}`, kind: "system", title: t("sysmenu.failed", { action: label }), subtitle: errorMessage(err) });
    });
  };

  const settingsPage = (uri: string) => {
    onClose();
    void ipc.openTarget(uri).catch(() => undefined);
  };

  const power = (kind: PowerKind) => {
    onClose();
    ipc.powerAction(kind).catch((err) => {
      void ipc.pushToast({ id: `power-${kind}`, kind: "system", title: t("sysmenu.failed", { action: t(`sysmenu.${kind}`) }), subtitle: errorMessage(err) });
    });
  };

  const networkType = last?.networkType ?? "disconnected";
  const wifi = state("wifi");
  const wifiStatus = wifi === null ? t("sysmenu.unavailable") : networkType === "wifi" ? (last?.networkAdapter ? `${t("sysmenu.connected")} · ${last.networkAdapter}` : t("sysmenu.connected")) : wifi ? t("sysmenu.on") : t("sysmenu.off");
  const ethernet = networkType === "ethernet";
  const bluetooth = state("bluetooth");

  const powerItems: { kind: PowerKind; icon: LucideIcon }[] = [
    { kind: "lock", icon: Lock },
    { kind: "sleep", icon: MoonStar },
    { kind: "restart", icon: RotateCcw },
    { kind: "shutdown", icon: Power },
  ];

  if (view === "wifi") return <WifiView radioOn={wifi} onBack={() => setView("main")} openPage={settingsPage} />;
  if (view === "bluetooth") return <BluetoothView radioOn={bluetooth} onBack={() => setView("main")} openPage={settingsPage} />;

  if (view === "winx") {
    return (
      <div role="dialog" aria-label={t("sysmenu.winx")} data-testid="winx-menu" ref={firstRef}>
        <button
          data-testid="winx-back"
          className="lb-row lb-focus flex w-full items-center gap-2 border-none bg-transparent px-2 py-1.5 text-start"
          style={{ borderRadius: INNER }}
          onClick={() => setView("main")}
        >
          <ArrowLeft size={15} strokeWidth={STROKE} className="rtl-flip shrink-0 lb-muted" />
          <span className="text-[12px] font-semibold">{t("sysmenu.winx")}</span>
        </button>
        <Separator />
        {WINX.map((id, i) => (id ? <WinxRow key={id} testId={`winx-${id}`} label={t(`winx.${id}`)} onClick={() => winx(id, t(`winx.${id}`))} /> : <Separator key={`sep-${i}`} />))}
        <WinxRow testId="winx-power" label={t("winx.power")} chevron expanded={powerOpen} onClick={() => setPowerOpen((o) => !o)} />
        {powerOpen && (
          <div className="ps-3" role="group" aria-label={t("winx.power")}>
            {confirm ? (
              <div data-testid="sysmenu-confirm" className="px-1.5 pb-1 pt-1.5" role="alertdialog" aria-label={t(`sysmenu.${confirm}`)}>
                <div className="pb-2.5 text-[12px] leading-snug">{confirm === "restart" ? t("sysmenu.confirmRestart") : t("sysmenu.confirmShutdown")}</div>
                <div className="flex items-center justify-end gap-3">
                  <button className="lb-focus border-none bg-transparent px-1 py-1 text-[12px] lb-muted" onClick={() => setConfirm(null)} autoFocus>
                    {t("sysmenu.cancel")}
                  </button>
                  <button
                    data-testid="sysmenu-confirm-ok"
                    className="lb-focus border-none px-3 py-1.5 text-[12px] font-semibold"
                    style={{ borderRadius: INNER - 2, background: "var(--lb-red)", color: "#fff" }}
                    onClick={() => power(confirm)}
                  >
                    {t(`sysmenu.${confirm}`)}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <WinxRow testId="winx-signout" label={t("winx.signout")} onClick={() => winx("signout", t("winx.signout"))} />
                <WinxRow testId="winx-sleep" label={t("sysmenu.sleep")} onClick={() => power("sleep")} />
                <WinxRow testId="winx-shutdown" label={t("sysmenu.shutdown")} onClick={() => setConfirm("shutdown")} />
                <WinxRow testId="winx-restart" label={t("sysmenu.restart")} onClick={() => setConfirm("restart")} />
              </>
            )}
          </div>
        )}
        <WinxRow testId="winx-desktop" label={t("winx.desktop")} onClick={() => winx("desktop", t("winx.desktop"))} />
      </div>
    );
  }

  /** `admin`: Ctrl+Shift+click / Ctrl+Shift+Enter or the right-click menu, as on Start. */
  const launch = (path: string, admin = false) => {
    onClose();
    (admin && canElevate(path) ? ipc.launchAppAdmin(path) : ipc.launchApp(path)).catch((err) => void ipc.pushToast({ id: `launch-${path}`, kind: "system", title: t("sysmenu.failed", { action: path }), subtitle: errorMessage(err) }));
  };
  const hits = query.trim() ? results : null;
  const cellProps = (path: string, name: string) => ({
    onClick: (e: React.MouseEvent) => launch(path, e.ctrlKey && e.shiftKey),
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setCellMenu({ x: e.clientX, y: e.clientY, path, name });
    },
  });

  return (
    <div role="dialog" aria-label={t("sysmenu.title")} data-testid="system-menu" className="relative">
      {/* Search, as on Start: typing switches the grid to matching apps; Enter opens the first. */}
      <label className="flex h-10 items-center gap-2.5 rounded-full px-4" style={{ background: "rgb(0 0 0 / 0.22)", boxShadow: "inset 0 1px 2px rgb(0 0 0 / 0.35), inset 0 0 0 1px rgb(255 255 255 / 0.1)" }}>
        <Search size={16} strokeWidth={2.2} className="shrink-0" style={{ color: "var(--lb-accent)" }} />
        <input
          ref={searchRef}
          data-testid="sysmenu-search"
          value={query}
          spellCheck={false}
          placeholder={t("sysmenu.searchPlaceholder")}
          aria-label={t("sysmenu.searchPlaceholder")}
          className="min-w-0 flex-1 border-none bg-transparent text-[13px] outline-none placeholder:text-[var(--lb-muted)]"
          style={{ color: "var(--lb-text)" }}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && hits?.[0]) launch(hits[0].path, e.ctrlKey && e.shiftKey);
            if (e.key === "Escape" && query) {
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
            }
          }}
        />
      </label>

      <div className="flex items-baseline px-2 pb-1 pt-4">
        <span className="flex-1 text-[13px] font-semibold">{hits ? t("sysmenu.results") : t("sysmenu.pinned")}</span>
      </div>
      <div className="grid min-h-[150px] grid-cols-6 content-start gap-1" role="list">
        {hits
          ? hits.slice(0, PINNED_MAX).map((hit, i) => <AppCell key={hit.path} testId="sysmenu-hit" name={hit.name} iconKey={hit.path} active={i === 0} {...cellProps(hit.path, hit.name)} />)
          : pinned.map((app) => <AppCell key={app.path} testId="sysmenu-pin" name={app.name} iconKey={app.iconKey} {...cellProps(app.path, app.name)} />)}
        {(hits ? hits.length === 0 : pinned.length === 0) && (
          <div className="col-span-6 px-2 py-6 text-center text-[12px] lb-muted">{hits ? t("search.noResults") : t("sysmenu.noPins")}</div>
        )}
      </div>
      {cellMenu && (
        <ContextMenu
          x={cellMenu.x}
          y={cellMenu.y}
          preferUp={false}
          onClose={() => setCellMenu(null)}
          items={[
            { id: "admin", label: t("apps.runAsAdmin"), icon: ShieldCheck, disabled: !canElevate(cellMenu.path), onSelect: () => launch(cellMenu.path, true) },
            uninstallItem(cellMenu.path, cellMenu.name, (message) => void ipc.pushToast({ id: `uninstall-${cellMenu.path}`, kind: "system", title: message }), onClose),
          ]}
        />
      )}

      {/* Options, each with the liquid glass switch (two columns, so the menu still fits above the dock). */}
      <div className="mt-2 grid grid-cols-2 gap-1.5" role="group" aria-label={t("sysmenu.appearance")}>
        {ethernet ? (
          <OptionRow testId="sysmenu-ethernet" icon={EthernetPort} label={t("sysmenu.ethernet")} title={`${t("sysmenu.ethernet")} · ${t("sysmenu.connected")}`} onClick={() => settingsPage("ms-settings:network-ethernet")} onMore={wifi === null ? undefined : () => setView("wifi")} moreLabel={t("net.networks")} />
        ) : (
          <OptionRow testId="sysmenu-wifi" icon={wifi === false ? WifiOff : Wifi} label={t("sysmenu.wifi")} title={`${t("sysmenu.wifi")} · ${wifiStatus}`} checked={wifi} busy={busy === "wifi"} onClick={() => void toggle("wifi")} onMore={() => setView("wifi")} moreLabel={t("net.networks")} />
        )}
        <OptionRow
          testId="sysmenu-bluetooth"
          icon={Bluetooth}
          label={t("sysmenu.bluetooth")}
          title={`${t("sysmenu.bluetooth")} · ${bluetooth === null ? t("sysmenu.unavailable") : bluetooth ? t("sysmenu.on") : t("sysmenu.off")}`}
          checked={bluetooth}
          busy={busy === "bluetooth"}
          onClick={() => void toggle("bluetooth")}
          onMore={() => setView("bluetooth")}
          moreLabel={t("bt.devices")}
        />
        <OptionRow testId="sysmenu-clear" icon={PanelsTopLeft} label={t("sysmenu.clear")} title={t("sysmenu.clearHint")} checked={settings?.clearMode ?? false} onClick={() => void patchSettings((x) => ({ ...x, clearMode: !x.clearMode }))} />
        <OptionRow testId="sysmenu-ambiance" icon={Music2} label={t("sysmenu.ambiance")} title={t("sysmenu.ambianceHint")} checked={settings?.musicAmbiance ?? false} onClick={() => void patchSettings((x) => ({ ...x, musicAmbiance: !x.musicAmbiance }))} />
        <OptionRow testId="sysmenu-dnd" icon={Moon} label={t("sysmenu.dnd")} title={t("sysmenu.dndHint")} checked={settings?.doNotDisturb ?? false} onClick={() => void patchSettings((x) => ({ ...x, doNotDisturb: !x.doNotDisturb }))} />
        <OptionRow testId="sysmenu-bulge" icon={Droplets} label={t("sysmenu.bulge")} title={t("sysmenu.bulgeHint")} checked={settings?.glassBulge ?? true} onClick={() => void patchSettings((x) => ({ ...x, glassBulge: !(x.glassBulge ?? true) }))} />
        <OptionRow testId="sysmenu-capture" icon={ScreenShare} label={t("sysmenu.captureVisible")} title={t("sysmenu.captureVisibleHint")} checked={settings?.captureVisible ?? false} onClick={() => void patchSettings((x) => ({ ...x, captureVisible: !x.captureVisible }))} />
        <OptionRow testId="sysmenu-windows-settings" icon={Settings} label={t("sysmenu.windowsSettings")} title={t("sysmenu.windowsSettings")} onClick={() => settingsPage("ms-settings:")} />
      </div>

      {/* Footer band, as on Start: the user on the left, settings and power on the right. */}
      <div className="-mx-[14px] -mb-[14px] mt-3 flex items-center gap-1 px-4 py-2.5" style={{ background: "rgb(0 0 0 / 0.2)", borderTop: "1px solid rgb(255 255 255 / 0.08)", borderRadius: `0 0 ${RADIUS}px ${RADIUS}px` }}>
        <button
          data-testid="sysmenu-account"
          className="lb-row lb-focus flex min-w-0 items-center gap-2.5 border-none bg-transparent py-1 ps-1 pe-3"
          style={{ borderRadius: 999, color: "var(--lb-text)" }}
          title={t("sysmenu.account")}
          onClick={() => settingsPage("ms-settings:yourinfo")}
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full" style={{ background: "rgb(255 255 255 / 0.85)", color: "#3a3a40" }}>
            <User size={17} strokeWidth={2.2} />
          </span>
          <span className="truncate text-[12.5px] font-medium">{userName}</span>
        </button>
        <span className="flex-1" />
        <FooterButton testId="sysmenu-orbit-settings" icon={SlidersHorizontal} label={t("sysmenu.orbitSettings")} onClick={() => { onClose(); openSettings("general"); }} />
        <FooterButton testId="sysmenu-winx" icon={LayoutGrid} label={t("sysmenu.winx")} onClick={() => setView("winx")} />
        <FooterButton testId="sysmenu-power" icon={Power} label={t("sysmenu.power")} expanded={powerMenu} onClick={() => { setPowerMenu((o) => !o); setConfirm(null); }} />
      </div>

      {/* Power flyout above the power button, as on Start. */}
      {powerMenu && (
        <div data-testid="sysmenu-power-menu" role="menu" aria-label={t("sysmenu.power")} className="absolute bottom-[46px] end-0 z-10 w-[220px] p-1.5" style={{ ...SURFACE, padding: 6, borderRadius: 14 }}>
          {confirm ? (
            <div data-testid="sysmenu-confirm" className="px-1.5 pb-1 pt-1.5" role="alertdialog" aria-label={t(`sysmenu.${confirm}`)}>
              <div className="pb-2.5 text-[12px] leading-snug">{confirm === "restart" ? t("sysmenu.confirmRestart") : t("sysmenu.confirmShutdown")}</div>
              <div className="flex items-center justify-end gap-3">
                <button data-testid="sysmenu-confirm-cancel" className="lb-focus border-none bg-transparent px-1 py-1 text-[12px] lb-muted" onClick={() => setConfirm(null)} autoFocus>
                  {t("sysmenu.cancel")}
                </button>
                <button
                  data-testid="sysmenu-confirm-ok"
                  className="lb-focus border-none px-3 py-1.5 text-[12px] font-semibold"
                  style={{ borderRadius: 8, background: "var(--lb-red)", color: "#fff" }}
                  onClick={() => power(confirm)}
                >
                  {t(`sysmenu.${confirm}`)}
                </button>
              </div>
            </div>
          ) : (
            powerItems.map(({ kind, icon: Icon }) => (
              <button
                key={kind}
                role="menuitem"
                data-testid={`sysmenu-${kind}`}
                className="lb-row lb-focus flex w-full items-center gap-2.5 border-none bg-transparent px-2.5 py-2 text-start"
                style={{ borderRadius: 8, color: kind === "shutdown" ? "var(--lb-red)" : "var(--lb-text)" }}
                onClick={() => (kind === "restart" || kind === "shutdown" ? setConfirm(kind) : power(kind))}
              >
                <Icon size={16} strokeWidth={STROKE} />
                <span className="text-[12.5px]">{kind === "sleep" ? t("sysmenu.sleepFull") : t(`sysmenu.${kind}`)}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Real glass under the Start menu (glass themes): the backend captures the desktop behind the card (the
 * panel region Settings uses; Settings keeps it while open) and this paints it blurred, saturated and
 * dimmed by its luminance, under a light sheen and the specular rim. Until a frame lands (or without
 * capture) the card keeps its frosted `--lb-menu` surface.
 */
function MenuGlass() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [state, setState] = useState<BackdropState>("pending");
  useEffect(() => {
    const card = ref.current?.parentElement;
    if (!card) return;
    let timer = 0;
    const send = () => {
      window.clearTimeout(timer);
      // After the liquid opening (440 ms): the card is scaled while it plays.
      timer = window.setTimeout(() => {
        const r = card.getBoundingClientRect();
        if (!isExtraDock) void ipc.setMenuBackdrop([r.left, r.top, r.width, r.height]).catch(() => undefined);
      }, 480);
    };
    const observer = new ResizeObserver(send);
    observer.observe(card);
    send();
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      void ipc.setMenuBackdrop(null).catch(() => undefined);
    };
  }, []);
  return (
    <div
      ref={ref}
      aria-hidden
      data-state={state}
      className="lb-menu-glass lb-glass-rim pointer-events-none overflow-hidden"
      // Inline: `.lb-glass-rim` sets `position: relative`, which would collapse the layer to 0 px.
      style={{ position: "absolute", inset: 0, borderRadius: RADIUS }}
    >
      <PanelBackdrop onState={setState} />
      <div className="lb-menu-glass-veil absolute inset-0" />
    </div>
  );
}

/** Natural width / height of `url` (null until loaded, or with no url); the decoded picture is dropped at once. */
export function WindowsButton() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement | null>(null);
  const settings = useSettings();
  const glass = settings ? (THEMES[settings.theme]?.usesGlassShader ?? false) && !settings.clearMode : false;
  const winKey = settings?.winKeyMenu === true && !isExtraDock;
  // « La touche Windows ouvre le menu Orbit »: every lone Win press toggles this menu like Start (the backend
  // already brought the dock to the front, so the search box gets the caret). It flips the real open state, so a
  // menu closed by a click outside or Esc opens again on the next press. Windows Start never opens from a lone press.
  useEffect(() => (winKey ? acquireWinKey() : undefined), [winKey]);
  useEffect(() => (winKey ? subscribe("winkey:press", () => setOpen((o) => !o)) : undefined), [winKey]);

  // Custom picture (right-click menu): a GIF / PNG / JPG / WebP stored like the Image Frame widget's
  // (`widget_media`, served by wgmedia://, settings keep only the file name). Square tile or a wide banner.
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [hover, setHover] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const position = useHub((s) => s.position);
  const hidden = useHub((s) => s.fullscreen);
  const image = settings?.startButtonImagePath ?? null;
  const url = image ? convertFileSrc(image, "wgmedia") : null;
  const sideDock = position === "left" || position === "right";
  const matte = settings && MATTE_THEMES.includes(settings.theme);
  const fit = settings?.startButtonFit === "contain" ? "contain" : "cover";
  // Stretch the tile when the button is widened, keeping the planet square.
  const iconTile = {
    background: ICON_TILE_BACKGROUND,
    borderColor: "transparent",
    boxShadow: "none",
    borderRadius: "calc((var(--lb-height) - 2 * var(--lb-padding) - 2px) * 0.22)",
  };
  // Width in square tiles, dragged from the button's end edge (live while dragging, saved on release).
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const ratio = sideDock ? 1 : (dragRatio ?? clamp(settings?.startButtonWidth ?? 1, 1, 4));
  const startDrag = (e: ReactPointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const tile = (ref.current?.getBoundingClientRect().width ?? 1) / ratio;
    const x0 = e.clientX;
    const dir = document.dir === "rtl" ? -1 : 1;
    let last = ratio;
    const move = (ev: PointerEvent) => {
      last = Math.round(clamp(ratio + (dir * (ev.clientX - x0)) / tile, 1, 4) * 20) / 20;
      setDragRatio(last);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      void patchSettings((s) => ({ ...s, startButtonWidth: last })).finally(() => setDragRatio(null));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const eco = settings?.ecoMode === true;

  const fail = (message: string) =>
    void ipc.pushToast({ id: "start-button-image", kind: "system", title: t("startbtn.change"), subtitle: message }).catch(() => undefined);
  const upload = async (file: File) => {
    const ext = EXTENSIONS[file.type];
    if (!ext) return fail(t("frame.badType"));
    try {
      const name = await ipc.mediaFrameSave(new Uint8Array(await file.arrayBuffer()), ext, image);
      await patchSettings((s) => ({ ...s, startButtonImagePath: name }));
    } catch (e) {
      fail(errorMessage(e));
    }
  };
  const reset = () => {
    if (image) void ipc.mediaFrameDelete(image).catch(() => undefined);
    void patchSettings((s) => ({ ...s, startButtonImagePath: null }));
  };
  const menuItems: MenuItem[] = [
    { id: "image", label: t("startbtn.change"), icon: ImagePlus, onSelect: () => fileRef.current?.click() },
    { id: "cover", label: t("frame.cover"), checked: url !== null && fit === "cover", disabled: !url, separatorBefore: true, onSelect: () => void patchSettings((s) => ({ ...s, startButtonFit: "cover" })) },
    { id: "contain", label: t("frame.contain"), checked: url !== null && fit === "contain", disabled: !url, onSelect: () => void patchSettings((s) => ({ ...s, startButtonFit: "contain" })) },
    ...(url ? [{ id: "reset", label: t("startbtn.reset"), icon: RotateCcw, separatorBefore: true, onSelect: reset }] : []),
  ];

  return (
    <>
      <button
        ref={ref}
        data-testid="windows-button"
        data-no-drag
        className={`lb-winbtn lb-focus flex shrink-0 items-center justify-center${url ? " overflow-hidden" : ""}`}
        style={{ ...(ratio !== 1 ? { width: `calc((var(--lb-height) - 2 * var(--lb-padding) - 2px) * ${ratio})` } : null), ...(matte && !url ? iconTile : null) }}
        title={t("sysmenu.button")}
        aria-label={t("sysmenu.button")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onContextMenu={(e) => {
          // The Start button's own menu, not the dock's.
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        onPointerEnter={() => setHover(true)}
        onPointerLeave={() => setHover(false)}
      >
        {!url ? (
          <img src={APP_ICON_URL} alt="" draggable={false} className="aspect-square h-full shrink-0" />
        ) : hidden ? null : eco && !hover && mayAnimate(url) ? (
          // « Mode économie »: an animated picture plays only under the pointer, like the Image Frame.
          <StillFrame url={url} fit={fit} ratio={ratio} />
        ) : (
          <img src={url} alt="" draggable={false} className="absolute inset-0 h-full w-full" style={{ objectFit: fit, padding: fit === "contain" ? 3 : 0 }} />
        )}
        {!sideDock && (
          // Drag this edge to widen / narrow the button, like resizing a widget.
          <span aria-hidden className="lb-winbtn-grip" onPointerDown={startDrag} onClick={(e) => e.stopPropagation()} />
        )}
      </button>
      {/* Outside the menu: the file dialog blurs the dock, which closes the menu before the input's change event. */}
      <input
        ref={fileRef}
        type="file"
        accept="image/gif,image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void upload(file);
        }}
      />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} preferUp={position === "bottom"} onClose={() => setMenu(null)} />}
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} width={MENU_WIDTH} surface={SURFACE} testId="system-menu-popover">
        {glass && <MenuGlass />}
        <div className="relative">
          <SystemMenuBody onClose={() => setOpen(false)} />
        </div>
      </Popover>
    </>
  );
}
