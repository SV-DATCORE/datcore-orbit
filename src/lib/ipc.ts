// Typed wrappers around every Tauri command and cross-window event.

import { invoke } from "@tauri-apps/api/core";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  UsbDrive,
  AccountStatus,
  AppEntry,
  AppAudio,
  AppHit,
  BrightnessDisplay,
  ClipItem,
  KeyboardLayoutEntry,
  MicState,
  RecentItem,
  BrowserProfile,
  SunTimes,
  SystemDetails,
  TopProcesses,
  PathHit,
  TrayAction,
  TrayIcon,
  TrayOutcome,
  AudioState,
  DockLayout,
  DockPosition,
  LayoutItem,
  MediaState,
  ProviderId,
  ProviderResult,
  GeoPlace,
  Mosque,
  ScreenTimeDay,
  Settings,
  TaskbarMode,
  TelemetrySample,
  Todo,
  ToastSpec,
  WindowPreview,
  WifiNetwork,
  BtDevice,
  Desktops,
  HungApp,
  ShelfItem,
} from "../types/orbit";

/** An extra dock on another screen (« Dock sur tous les écrans »): no live glass, no auto-hide, no genie targets. */
export const isExtraDock = new URLSearchParams(window.location.search).has("extra");

export type HitRect = [number, number, number, number];
export type StartupApp = { id: string; name: string; paused: boolean };
export type StartupReport = {
  dockMs: number | null;
  trialAvailable: boolean;
  trialPending: boolean;
  priorityEnabled: boolean;
  signIns: { exclusive: boolean; scheduled: boolean; priority: boolean; waitMs: number | null; dockMs: number; traySeen: boolean }[];
};

export const ipc = {
  getSettings: () => invoke<Settings>("get_settings"),
  updateSettings: (settings: Settings) => invoke<Settings>("update_settings", { settings }),
  getDockLayout: () => invoke<DockLayout>("get_dock_layout"),
  geocodeCity: (query: string, language: string) => invoke<GeoPlace[]>("geocode_city", { query, language }),
  searchMawaqitMosques: (query: string) => invoke<Mosque[]>("search_mawaqit_mosques", { query }),
  notifyNative: (title: string, body: string) => invoke<void>("notify_native", { title, body }),
  addLocalEvent: (title: string, start: string, end: string) => invoke<void>("add_local_event", { title, start, end }),
  deleteLocalEvent: (uid: string) => invoke<void>("delete_local_event", { uid }),
  /** `rects` in CSS px; `cssWidth` = window.innerWidth (the backend derives the real scale from it). */
  setHitRegions: (rects: HitRect[], captureAll: boolean, hold: boolean, cssWidth: number) =>
    invoke<void>("set_hit_regions", { rects, captureAll, hold, cssWidth }),
  snapDockToCursor: () => invoke<DockPosition>("snap_dock_to_cursor"),
  setDockPosition: (position: DockPosition) => invoke<void>("set_dock_position", { position }),
  setTaskbarMode: (mode: TaskbarMode) => invoke<void>("set_taskbar_mode", { mode }),
  restoreTaskbarAndQuit: () => invoke<void>("restore_taskbar_and_quit"),
  openWindow: (label: "picker" | "settings" | "setup" | "mini-player", tab?: string) => invoke<void>("open_window", { label, tab: tab ?? null }),
  closeWindow: async (label: "picker" | "settings" | "setup" | "mini-player") => {
    // Closing our own window: play the CSS exit (index.css, data-closing) before it is destroyed.
    const root = document.documentElement;
    if (root.dataset.window === label && root.dataset.closing !== "true") {
      root.dataset.closing = "true";
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      await new Promise((r) => window.setTimeout(r, reduce ? 90 : 170));
    }
    return invoke<void>("close_window", { label });
  },

  setGlassRect: (rect: HitRect) => invoke<void>("set_glass_rect", { rect }),
  overlayReady: () => invoke<void>("overlay_ready"),
  /** Show an Orbit toast; the backend creates the toast window on demand. */
  pushToast: (spec: ToastSpec) => invoke<void>("push_toast", { spec }),
  toastTakePending: () => invoke<ToastSpec[]>("toast_take_pending"),
  toastIdle: () => invoke<void>("toast_idle"),
  /** This window shows live telemetry (a hardware tile, Quick Toggles, the Windows menu) or no longer does, and the
   *  costly parts it reads: the backend queries no other. */
  setTelemetryDemand: (wanted: boolean, parts: TelemetryPart[]) => invoke<void>("set_telemetry_demand", { wanted, parts }),
  getGlassStatus: () => invoke<string>("get_glass_status"),
  /** The signed-in user's display name, as the Windows Start menu shows it. */
  userDisplayName: () => invoke<string>("user_display_name"),
  /** The Start menu card's rect (CSS px) while open, null once closed: the desktop behind it is captured. */
  setMenuBackdrop: (rect: [number, number, number, number] | null) => invoke<void>("set_menu_backdrop", { rect, cssWidth: window.innerWidth }),

  listApps: () => invoke<AppEntry[]>("list_apps"),
  getAppIcon: (key: string) => invoke<string | null>("get_app_icon", { key }),
  /** `icon`: the dock icon's screen rect [l, t, r, b] in physical px, for the genie minimize / restore. */
  activateWindow: (hwnd: number, icon?: [number, number, number, number]) => invoke<void>("activate_window", { hwnd, icon: icon ?? null }),
  /** Pointer down on a dock icon: the genie snapshot starts before the click lands. */
  geniePrepare: (hwnd: number) => invoke<void>("genie_prepare", { hwnd }),
  /** Settings preview: a stand-in window pours into the dock and back at the current speed. */
  previewWindowAnimation: () => invoke<void>("preview_window_animation"),
  /** Each dock-listed window's icon rect (screen px): target of the title-bar minimize genie. */
  setDockIconRects: (icons: [number, [number, number, number, number]][]) => invoke<void>("set_dock_icon_rects", { icons }),
  getAppWindowPreviews: (appId: string) => invoke<WindowPreview[]>("get_app_window_previews", { appId }),
  focusAppWindow: (hwnd: number) => invoke<void>("focus_app_window", { hwnd }),
  closeAppWindow: (hwnd: number) => invoke<void>("close_app_window", { hwnd }),
  endAppTask: (hwnds: number[]) => invoke<void>("end_app_task", { hwnds }),
  /** Main dock only: lone Windows key -> `search:open` (hook installed) or Start (removed). */
  setWinKeySearch: (enabled: boolean) => invoke<void>("set_win_key_search", { enabled }),
  /** The page handled lone Windows key press `press`: without it the backend gives the key back to Windows. */
  winKeyAck: (press: number) => invoke<void>("winkey_ack", { press }),
  /** `null`: this is the latest version; else the version now downloading (it installs and relaunches Orbit). */
  checkForUpdate: () => invoke<string | null>("check_for_update"),
  isSessionShell: () => invoke<boolean>("is_session_shell"),
  startupReport: () => invoke<StartupReport>("startup_report"),
  setSignInTrial: (enabled: boolean) => invoke<void>("set_sign_in_trial", { enabled }),
  setPriorityStart: (enabled: boolean) => invoke<void>("set_priority_start", { enabled }),
  listStartupApps: () => invoke<StartupApp[]>("list_startup_apps"),
  setStartupAppPaused: (id: string, paused: boolean) =>
    invoke<void>("set_startup_app_paused", { id, paused }),
  launchApp: (path: string) => invoke<void>("launch_app", { path }),
  /** « Nouvelle fenêtre »: starts the app again (a browser with its new-window switch), never focuses the open one. */
  launchNewWindow: (path: string) => invoke<void>("launch_new_window", { path }),
  /** "off", "on", or "taken" when another app already owns Alt+Space. */
  searchHotkeyStatus: () => invoke<"off" | "on" | "taken">("search_hotkey_status"),
  openFilesWith: (path: string, files: string[]) => invoke<void>("open_files_with", { path, files }),
  pinApp: (target: string, name: string, iconKey: string) => invoke<void>("pin_app", { target, name, iconKey }),
  unpinApp: (target: string) => invoke<void>("unpin_app", { target }),
  pinPaths: (paths: string[]) => invoke<number>("pin_paths", { paths }),
  pickProgram: () => invoke<string | null>("pick_program"),
  shelfDrag: (path: string) => invoke<void>("shelf_drag", { path }),
  openTarget: (target: string) => invoke<void>("open_target", { target }),
  searchInstalledApps: (query: string) => invoke<AppHit[]>("search_installed_apps", { query }),

  audioState: () => invoke<AudioState>("audio_state"),
  audioSetVolume: (volume: number) => invoke<AudioState>("audio_set_volume", { volume: Math.round(Math.min(100, Math.max(0, volume))) }),
  audioStep: (delta: number) => invoke<AudioState>("audio_step", { delta }),
  /** null toggles. */
  audioSetMute: (muted: boolean | null) => invoke<AudioState>("audio_set_mute", { muted }),
  audioSetDevice: (id: string) => invoke<AudioState>("audio_set_device", { id }),
  getAudioSessions: () => invoke<AppAudio[]>("get_audio_sessions"),
  setAppVolume: (pid: number, volume: number) => invoke<AppAudio[]>("set_app_volume", { pid, volume: Math.round(Math.min(100, Math.max(0, volume))) }),
  setAppMute: (pid: number, muted: boolean) => invoke<AppAudio[]>("set_app_mute", { pid, muted }),

  completePath: (query: string) => invoke<PathHit[]>("complete_path", { query }),
  openPath: (path: string) => invoke<void>("open_path", { path }),
  getBrightness: () => invoke<BrightnessDisplay[]>("get_brightness"),
  setBrightness: (id: string, percent: number) => invoke<BrightnessDisplay>("set_brightness", { id, percent: Math.round(Math.min(100, Math.max(0, percent))) }),

  getTrayIcons: () => invoke<TrayIcon[]>("get_tray_icons"),
  trayIconAction: (icon: TrayIcon, action: TrayAction, ticket?: number) =>
    invoke<TrayOutcome>("tray_icon_action", { id: icon.id, expectedExe: icon.exe, action, ticket: ticket ?? null }),

  mediaState: () => invoke<MediaState>("media_state"),
  mediaCommand: (action: "toggle" | "pause" | "play" | "next" | "previous") => invoke<void>("media_command", { action }),
  mediaPause: () => invoke<void>("media_pause"),
  mediaOpenSource: () => invoke<string>("media_open_source"),
  mediaSeek: (positionMs: number) => invoke<void>("media_seek", { positionMs: Math.max(0, Math.round(positionMs)) }),

  /** Starts the clipboard listener on first call. */
  clipboardList: () => invoke<ClipItem[]>("clipboard_list"),
  /** "pasted" into the last focused app, or "copied" when there was none. */
  clipboardPaste: (id: number) => invoke<"pasted" | "copied">("clipboard_paste", { id }),
  clipboardPin: (id: number, pinned: boolean) => invoke<ClipItem[]>("clipboard_pin", { id, pinned }),
  clipboardDelete: (id: number) => invoke<ClipItem[]>("clipboard_delete", { id }),
  clipboardClear: () => invoke<ClipItem[]>("clipboard_clear"),
  systemDetails: () => invoke<SystemDetails>("system_details"),
  clearRam: () => invoke<number>("clear_ram"),
  micState: () => invoke<MicState>("mic_state"),
  micSetMute: (muted: boolean) => invoke<MicState>("mic_set_mute", { muted }),
  topProcesses: () => invoke<TopProcesses>("top_processes"),
  recentFiles: () => invoke<RecentItem[]>("recent_files"),
  /** Only paths from `recentFiles`; programs and scripts are revealed, never run. */
  openRecent: (path: string) => invoke<void>("open_recent", { path }),
  sunTimes: () => invoke<SunTimes>("sun_times"),

  getScreenTime: (day?: string) => invoke<ScreenTimeDay>("get_screen_time", { day: day ?? null }),
  setRadio: (kind: "wifi" | "bluetooth", on: boolean) => invoke<void>("set_radio", { kind, on }),
  setHotspot: (on: boolean) => invoke<void>("set_hotspot", { on }),
  keyboardLayouts: () => invoke<KeyboardLayoutEntry[]>("keyboard_layouts"),
  /** Only a keyboard from `keyboardLayouts`; the backend refuses any other. */
  setKeyboardLayout: (hkl: number) => invoke<void>("set_keyboard_layout", { hkl }),
  /** Restart / shutdown must be confirmed in the UI first. */
  openWinxItem: (id: string) => invoke<void>("open_winx_item", { id }),
  powerAction: (action: "lock" | "sleep" | "restart" | "shutdown") => invoke<void>("power_action", { action }),

  getProviders: () => invoke<ProviderResult[]>("get_providers"),
  refreshProvider: (id: ProviderId) => invoke<ProviderResult>("refresh_provider", { id }),
  setSecret: (name: string, value: string) => invoke<string[]>("set_secret", { name, value }),
  getSecretNames: () => invoke<string[]>("get_secret_names"),
  accountStatus: (provider: AccountStatus["provider"]) => invoke<AccountStatus>("account_status", { provider }),
  accountLogin: (provider: AccountStatus["provider"]) => invoke<void>("account_login", { provider }),

  getLayout: () => invoke<LayoutItem[] | null>("get_layout"),
  saveLayout: (layout: LayoutItem[]) => invoke<void>("save_layout", { layout }),
  getNote: (id: string) => invoke<string>("get_note", { id }),
  saveNote: (id: string, content: string) => invoke<void>("save_note", { id, content }),
  listTodos: (list: string) => invoke<Todo[]>("list_todos", { list }),
  addTodo: (list: string, text: string) => invoke<Todo[]>("add_todo", { list, text }),
  setTodoDone: (list: string, id: number, done: boolean) => invoke<Todo[]>("set_todo_done", { list, id, done }),
  deleteTodo: (list: string, id: number) => invoke<Todo[]>("delete_todo", { list, id }),
  clearDoneTodos: (list: string) => invoke<Todo[]>("clear_done_todos", { list }),
  usbDrives: () => invoke<UsbDrive[]>("usb_drives"),
  usbEject: (id: string) => invoke<void>("usb_eject", { id }),
  /** Raw bytes over IPC (no JSON number array); returns the stored file name. */
  mediaFrameSave: (bytes: Uint8Array, ext: string, replace: string | null) =>
    invoke<string>("media_frame_save", bytes, { headers: { "x-ext": ext, "x-replace": replace ?? "" } }),
  mediaFrameDelete: (name: string) => invoke<void>("media_frame_delete", { name }),

  /** Rejects with "location" when Windows hides SSIDs from desktop apps (location privacy). */
  wifiNetworks: (rescan: boolean) => invoke<WifiNetwork[]>("wifi_networks", { rescan }),
  /** Rejects with "password" for a secured network Windows has no profile for. */
  wifiConnect: (ssid: string) => invoke<void>("wifi_connect", { ssid }),
  wifiDisconnect: () => invoke<void>("wifi_disconnect"),
  bluetoothDevices: () => invoke<BtDevice[]>("bluetooth_devices"),
  bluetoothNearby: () => invoke<BtDevice[]>("bluetooth_nearby"),
  bluetoothPair: (id: string) => invoke<void>("bluetooth_pair", { id }),
  virtualDesktops: () => invoke<Desktops>("virtual_desktops"),
  /** index = go there; step = -1 / +1; neither = new desktop. */
  switchDesktop: (target: { index?: number; step?: number }) => invoke<Desktops>("switch_desktop", { index: target.index ?? null, step: target.step ?? null }),
  appWindowCommand: (hwnd: number, action: "minimize" | "maximize") => invoke<void>("app_window_command", { hwnd, action }),
  /** CSS-px rects of the preview boxes; [] removes every live thumbnail. */
  setLiveThumbnails: (items: [number, [number, number, number, number]][]) => invoke<void>("set_live_thumbnails", { items, cssWidth: window.innerWidth }),
  hungApps: () => invoke<HungApp[]>("hung_apps"),
  /** Confirmed in the UI first. */
  endHungApp: (pid: number) => invoke<void>("end_hung_app", { pid }),
  launchAppAdmin: (path: string) => invoke<void>("launch_app_admin", { path }),
  uninstallApp: (path: string, name: string) => invoke<"started" | "removed" | "settings">("uninstall_app", { path, name }),
  appRecentFiles: (exe: string) => invoke<RecentItem[]>("app_recent_files", { exe }),
  browserProfiles: (path: string) => invoke<BrowserProfile[]>("browser_profiles", { path }),
  /** `profile` null: a new profile, to sign in with another account. */
  launchBrowserProfile: (path: string, profile: string | null) => invoke<void>("launch_browser_profile", { path, profile }),
  shelfList: () => invoke<ShelfItem[]>("shelf_list"),
  shelfAdd: (paths: string[]) => invoke<ShelfItem[]>("shelf_add", { paths }),
  /** null clears the shelf (files are never touched). */
  shelfRemove: (path: string | null) => invoke<ShelfItem[]>("shelf_remove", { path }),
  shelfOpen: (path: string) => invoke<void>("shelf_open", { path }),
  shelfCopy: (path: string | null) => invoke<void>("shelf_copy", { path }),
  /** Written to the recipes folder under %APPDATA%/datcore-orbit and shown in Explorer; returns the path. */
  exportRecipe: (name: string, recipe: object) => invoke<string>("export_recipe", { name, recipe }),
  /** Takes a diagnostic snapshot, then opens Settings on the bug report page. */
  openBugReport: () => invoke<void>("open_bug_report"),
  /** Redacted system + Orbit state (the hotkey's snapshot when it is fresh). */
  bugReportSnapshot: () => invoke<Record<string, unknown>>("bug_report_snapshot"),
  /** Written to Downloads (redacted again) and shown in Explorer; returns the path. */
  saveBugReport: (report: string) => invoke<string>("save_bug_report", { report }),
  /** Feeds the last-50-errors ring the bug report includes. */
  reportClientError: (level: "warn" | "error", message: string) => invoke<void>("report_client_error", { level, message }),
  /** Feeds the bug report's activity trail (memory only). */
  reportAction: (what: string) => invoke<void>("report_action", { what }),
};

/** Events crossing window boundaries. */
export interface AppEvents {
  "settings:changed": Settings;
  "dock:position-changed": DockPosition;
  "dock:layout": DockLayout;
  "dock:fullscreen": boolean;
  /** Dock auto-hidden (pointer left); only the dock window slides away for it. */
  "dock:autohide": boolean;
  /** Secondary dock visibility, combining fullscreen and auto-hide for that window only. */
  "dock:autohide-extra": [string, boolean];
  /** Backend watchdog: a hold (flyout, preview, drag) outlived the pointer, the buttons and focus in the dock with
   *  this label, which then closes what it has open. */
  "dock:release-holds": string;
  "layout:changed": { source: string; layout: LayoutItem[] };
  "provider:update": ProviderResult;
  "telemetry:sample": TelemetrySample;
  /** `coverKept`: the cover did not change and was left out (`thumbnail` is null); keep the current one. */
  "media:state": MediaState & { coverKept?: boolean };
  "clipboard:changed": ClipItem[];
  "audio:state": AudioState;
  "account:connected": AccountStatus;
  "glass:frame": number;
  "glass:panel": number;
  "apps:foreground": number;
  "apps:pins-changed": null;
  /** A volume arrived or was removed (USB widget re-lists). */
  "usb:changed": null;
  /** The laptop panel's brightness changed outside Orbit (Fn keys, Windows' slider), in percent. */
  "brightness:changed": number;
  /** The launcher index changed (app installed / removed); payload = app count. */
  "apps-index-updated": number;
  "toast:push": ToastSpec;
  "settings:navigate": string;
  "automation:test": { rule: "preMeetingPause" | "aiLimitWarning" | "revenueMilestone" | "renewalReminder" };
  "automation:test-result": { rule: string; ok: boolean; message: string };
  "automation:reset": null;
  /** The floating music player stopped moving: its outer rect, screen physical px (the dock checks for a drop). */
  "miniplayer:dropped": { x: number; y: number; width: number; height: number };
  /** The dock took the floating player back (it was dropped on the bar). */
  "miniplayer:attach": null;
  /** The music tile was pulled out of the bar: detach it into the floating player. */
  "miniplayer:detach": null;
  /** A lone Windows key press (backend `win_key`): the Orbit menu (`winKeyMenu`) toggles, or the Search widget opens. */
  "winkey:press": number;
  /** Alt+Space (`searchHotkey`): the dock with this label, on the cursor's screen, opens its search. */
  "search:summon": string;
  /** The update `checkForUpdate` started (backend `updater.rs`): its download, the installer starting, or why it failed. */
  "update:status": UpdateStatus;
}

/** `percent` is null while the server gives no size; `attempt` counts from 1 (a dropped download is tried again). */
/** Costly telemetry read only while a tile shows it: GPU / VRAM / cores / temperature, radio states, connection type,
 *  free disk space. CPU, RAM, network rates, battery and keyboard layout are always sampled. */
export type TelemetryPart = "pdh" | "radios" | "network" | "disk";

export type UpdateStatus =
  | { phase: "downloading"; version: string; percent: number | null; attempt: number }
  | { phase: "installing"; version: string }
  | { phase: "failed"; version: string; error: string };

export function on<K extends keyof AppEvents>(event: K, handler: (payload: AppEvents[K]) => void): Promise<UnlistenFn> {
  return listen<AppEvents[K]>(event, (e) => handler(e.payload));
}

export function broadcast<K extends keyof AppEvents>(event: K, payload: AppEvents[K]): Promise<void> {
  return emit(event, payload);
}

/** Subscribe inside a React effect: returns a cleanup that handles the async unlisten. */
export function subscribe<K extends keyof AppEvents>(event: K, handler: (payload: AppEvents[K]) => void): () => void {
  let disposed = false;
  let unlisten: UnlistenFn | null = null;
  void on(event, handler).then((fn) => {
    if (disposed) fn();
    else unlisten = fn;
  });
  return () => {
    disposed = true;
    if (unlisten) unlisten();
  };
}

export function errorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return JSON.stringify(err);
}

/** Dock parts that want the lone Windows key (Start button, Search widget): the hook stays installed while at
 * least one of them holds it, and Start opens as usual once none does. */
let winKeyUsers = 0;
let winKeyAnswer: (() => void) | null = null;
export function acquireWinKey(): () => void {
  if (winKeyUsers++ === 0) {
    void ipc.setWinKeySearch(true).catch(() => undefined);
    // Every press is answered: a page that stopped answering (crashed, hung) gets Start handed back to Windows.
    winKeyAnswer = subscribe("winkey:press", (press) => void ipc.winKeyAck(press).catch(() => undefined));
  }
  return () => {
    if (--winKeyUsers > 0) return;
    void ipc.setWinKeySearch(false).catch(() => undefined);
    winKeyAnswer?.();
    winKeyAnswer = null;
  };
}

/** « Run as administrator » applies to desktop apps: not to internet shortcuts, web apps or Store apps. */
export const canElevate = (path: string, exe?: string | null) =>
  !/\.url$/i.test(path) && !(/^shell:/i.test(path) && /_crx_|!/.test(path)) && !/\\WindowsApps\\/i.test(exe ?? "");
