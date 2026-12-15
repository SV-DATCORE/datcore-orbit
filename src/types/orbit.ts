// Shared TypeScript contracts between the Rust backend and every Orbit window.

import type { ComponentType } from "react";
import type { LucideIcon } from "lucide-react";

// ---------------------------------------------------------------- themes & sizes

/** Matte themes change the bar and menus while keeping the Orbit planet. */
export type ThemeId =
  | "liquid-glass" | "matte-glass" | "white" | "beige" | "black"
  | "obsidian" | "cobalt" | "purple" | "teal" | "frost" | "rose" | "orange" | "cerulean"
  /** Fully transparent: no fill on the bar or its pills, only a hairline; icons and text sit on the wallpaper. */
  | "transparent";
/** Extra small · Small (`compact`, its historic id) · Medium · Large. */
export type SizePreset = "xs" | "compact" | "medium" | "large";
export type DockPosition = "bottom" | "top" | "left" | "right";
export type TaskbarMode = "native" | "auto_hide" | "completely_hidden";
export type Language = "fr" | "en" | "es" | "ar" | "de" | "tr" | "ja" | "pt" | "it" | "ru" | "ko" | "zh" | "nl" | "fa";
/** « Window Animation Style » (genie.rs `Style`): "none" = instant, no transition at all. */
export type WindowAnimationStyle = "genie" | "pop" | "glide" | "windows" | "none";
/** Genie length preset: fast 190 ms, normal 260 ms, smooth 340 ms (other styles scale with it). */
export type WindowAnimationSpeed = "fast" | "normal" | "smooth";
export type GlassTint = "clear" | "azure" | "violet" | "mint" | "smoke" | "rose" | "amber" | "ocean";

export interface ThemeTokens {
  id: ThemeId;
  scheme: "dark" | "light";
  surface: string;
  border: string;
  card: string;
  /** Hairline drawn inside every widget card. */
  cardBorder: string;
  cardHover: string;
  text: string;
  muted: string;
  faint: string;
  track: string;
  backdrop: string;
  menu: string;
  shadow: string;
  usesGlassShader: boolean;
}

export interface SizeTokens {
  id: SizePreset;
  height: number;
  /** Vertical capsule padding (card height = height − 2 × padding). */
  padding: number;
  /** Horizontal capsule padding (along the bar). */
  padX: number;
  gap: number;
  unit: number;
  radius: number;
  cardRadius: number;
  icon: number;
  font: number;
  small: number;
  large: number;
}

// ---------------------------------------------------------------- settings (mirrors storage/settings.rs)

export interface WorldClock {
  label: string;
  timeZone: string;
}

export interface AutomationSettings {
  preMeetingPause: { enabled: boolean; minutes: number };
  aiLimitWarning: { enabled: boolean; thresholdPercent: number; criticalPercent: number; horizonHours: number };
  revenueMilestone: { enabled: boolean; milestones: number[] };
  renewalReminder: { enabled: boolean; hours: number; keywords: string[] };
}

export interface ProviderSettings {
  leetcodeUsername: string;
  githubUsername: string;
  xUsername: string;
  youtubeChannelId: string;
  instagramUserId: string;
  tiktokUsername: string;
  gmailAddress: string;
  apiCounterUrl: string;
  apiCounterJsonPath: string;
  apiCounterLabel: string;
  weatherLatitude: number;
  weatherLongitude: number;
  weatherCity: string;
  weatherFahrenheit: boolean;
  revenueGoal: number;
  deepseekBudget: number;
  grokBudget: number;
  useLocalCliCredentials: boolean;
  pollMinutes: number;
}

export interface Settings {
  theme: ThemeId;
  size: SizePreset;
  position: DockPosition;
  monitor: string | null;
  /** Picked in Settings › Dock: the dock stays on `monitor` instead of following the cursor to other screens. */
  monitorPinned: boolean;
  taskbarMode: TaskbarMode;
  hideOnFullscreen: boolean;
  /** Show the dock only while the desktop is in front (hidden over every app window). */
  desktopOnly?: boolean;
  /** Over a fullscreen app, a still cursor resting 650 ms at the docked edge peeks the dock (off by default). */
  fullscreenDwellReveal: boolean;
  dockAllMonitors: boolean;
  /** « Verre liquide sur tous les écrans »: extra docks get their own live capture (more CPU / RAM). */
  glassAllMonitors: boolean;
  /** « Masquer automatiquement le dock »: slides away when the cursor leaves, back at the screen edge. */
  autoHideDock: boolean;
  /** Time away from the bar before it starts sliding out, in milliseconds. */
  autoHideDelayMs: number;
  /** macOS genie when a dock window minimizes / restores; off = Windows' own animation. */
  macosWindowAnimation: boolean;
  windowAnimationStyle: WindowAnimationStyle;
  windowAnimationSpeed: WindowAnimationSpeed;
  /** Dock glass tint (shader ambient palette); cover-art colours take over while Ambiance Musique plays. */
  glassTint: GlassTint;
  /** First-launch Setup Wizard finished (false only on a fresh install). */
  hasCompletedSetup: boolean;
  simulation: boolean;
  doNotDisturb: boolean;
  launchAtLogin: boolean;
  /** « Mode économie (PC peu puissant) »: glass at 15 fps, slower hardware sampling. On by default on a low-end PC. */
  ecoMode: boolean;
  accent: string;
  language: Language;
  /** « Clair ↔ Givré »: 0 ultra-clear optical glass .. 1 deep matte frost (liquid-glass themes). */
  glassFrostLevel: number;
  /** « Mode Clear »: no bar background, each widget floats in its own capsule. */
  clearMode: boolean;
  /** « Ambiance Musique »: soft glow tinted by the playing track's cover art. */
  musicAmbiance: boolean;
  /** « Effet de bulle »: the capsule swells under the cursor (every theme). */
  glassBulge: boolean;
  /** « Visible dans les captures »: liquid glass over a still desktop snapshot so the dock shows in screenshots. */
  captureVisible: boolean;
  /** Module Manager: widget modules switched off (hidden from the dock and the picker; layout kept). */
  disabledModules: string[];
  /** "all" = every app window on the dock; "monitor" = only windows on the dock's monitor. */
  appsScope: "all" | "monitor";
  /** Dock app icons in this order (app ids); the others follow in their usual order. */
  appOrder: string[];
  /** How many app icons the dock shows (0 = all). */
  appsMax: number;
  /** Percent per wheel notch over a dock app icon: 1, 2 or 5. */
  appVolumeStep: number;
  /** A lone Windows key press opens Orbit search instead of Start. */
  winKeySearch: boolean;
  /** A lone Windows key press opens Orbit's Start menu instead of Windows' (wins over `winKeySearch`). */
  winKeyMenu: boolean;
  /** Alt+Space opens Orbit search (off by default: Windows' window menu and PowerToys Run use it). */
  searchHotkey: boolean;
  /** "float": windows go under the dock; "reserve": maximized windows stop above it (never with auto-hide). */
  windowOverlap: "float" | "reserve";
  /** Distance between the dock and its screen edge, logical px (0..48). */
  dockOffset: number;
  /** Top / bottom dock spans the whole screen edge with square corners, flush with it, like the Windows taskbar. */
  fullWidth: boolean;
  /** « Contour », every theme: border, inner lip, tile rings and glass rim on the bar (on by default). */
  barOutline: boolean;
  /** Clock format: "auto" follows the language, "12h" / "24h" in any language. */
  timeFormat: "auto" | "12h" | "24h";
  /** Start button picture: a stored media file name (wgmedia://), null = the default mark. */
  startButtonImagePath: string | null;
  /** Start button width in square tiles (1..4), dragged from its edge. */
  startButtonWidth: number;
  /** Settings › Avancé « CSS personnalisé »: the user's stylesheet, applied to the docks only (<= 32 KB). */
  customCss: string;
  /** How the picture fills the Start button. */
  startButtonFit: "cover" | "contain";
  /** Dock corner radius in px; cards stay concentric (radius − padding). */
  dockRadius: number;
  /** Liquid-glass refraction multiplier, 0.5 .. 2 (1 = calibrated). */
  glassRefraction: number;
  pomodoroFocusMinutes: number;
  pomodoroBreakMinutes: number;
  worldClocks: WorldClock[];
  automations: AutomationSettings;
  providers: ProviderSettings;
  prayer: PrayerSettings;
}

export type PrayerKey = "fajr" | "sunrise" | "dhuhr" | "asr" | "maghrib" | "isha";

export interface PrayerSettings {
  source: "mawaqit" | "city";
  mosqueSlug: string;
  mosqueName: string;
  city: string;
  latitude: number;
  longitude: number;
  /** Aladhan method: 3 MWL, 12 UOIF, 2 ISNA, 4 Umm al-Qura. */
  method: number;
  /** 0 (off), 5, 10 or 15. */
  reminderMinutes: number;
  alerts: PrayerKey[];
  chime: boolean;
  nativeToasts: boolean;
}

export interface PrayerDay {
  date: string;
  /** "HH:MM" in PrayerKey order. */
  times: string[];
  /** Mawaqit iqama for the 5 prayers: "+10" or "HH:MM". */
  iqama: string[] | null;
}

export interface PrayerData {
  source: "mawaqit" | "city";
  name: string;
  city: string;
  method: number;
  days: PrayerDay[];
  offline: boolean;
}

export interface GeoPlace {
  name: string;
  country: string;
  admin: string;
  latitude: number;
  longitude: number;
}

export interface Mosque {
  slug: string;
  name: string;
  location: string;
}

export interface DockLayout {
  position: DockPosition;
  dockHeight: number;
  popoverSpace: number;
  edgeMargin: number;
  scaleFactor: number;
  monitorName: string | null;
}

// ---------------------------------------------------------------- widgets

export type Span = "1x1" | "2x1" | "3x1" | "auto";

export type WidgetCategory =
  | "Apps"
  | "AI"
  | "Media"
  | "Productivity"
  | "Revenue"
  | "Social"
  | "Developer"
  | "System"
  | "Utilities";

export interface LayoutItem {
  instanceId: string;
  widgetId: string;
  span: Span;
}

export interface WidgetProps {
  instance: LayoutItem;
  span: Span;
  preview?: boolean;
}

export interface WidgetDefinition {
  id: string;
  name: string;
  description: string;
  category: WidgetCategory;
  sizes: Span[];
  defaultSize: Span;
  icon: LucideIcon;
  keywords: string[];
  providerId?: ProviderId;
  /** What the module reads or changes on this PC (Module Manager badges). */
  capabilities?: Capability[];
  component: ComponentType<WidgetProps>;
}

/** Module capability badges (Settings › Modules). */
export type Capability =
  | "clipboard:read"
  | "system:audio"
  | "system:display"
  | "system:power"
  | "system:windows"
  | "system:network"
  | "system:devices"
  | "fs:read"
  | "fs:appdata"
  | "network:fetch"
  | "account:token";

// ---------------------------------------------------------------- providers

export type ProviderId =
  | "claude"
  | "chatgpt"
  | "gemini"
  | "grok"
  | "deepseek"
  | "glm"
  | "stripe"
  | "polar"
  | "dodo"
  | "datafast"
  | "gmail"
  | "x"
  | "youtube"
  | "instagram"
  | "tiktok"
  | "github"
  | "leetcode"
  | "api_counter"
  | "weather"
  | "calendar"
  | "prayer";

export type ProviderStatus = "unconfigured" | "ok" | "error" | "simulated";

export interface ProviderResult<T = unknown> {
  id: ProviderId;
  status: ProviderStatus;
  data: T | null;
  error: string | null;
  fetchedAt: number;
}

export interface UsageTier {
  key: string;
  label: string;
  percent: number;
  resetsAt: string | null;
  windowSeconds: number | null;
}

export interface AiUsageData {
  provider: string;
  plan: string | null;
  tiers: UsageTier[];
  balance?: number;
  budget?: number;
  currency?: string;
}

export interface RevenueData {
  provider: string;
  currency: string;
  total30d: number;
  previous30d: number;
  net30d: number;
  deltaPercent: number;
  daily: number[];
  goal: number;
}

export interface GmailData {
  unread: number;
  today: number;
  account: string;
}

export interface SocialData {
  followers: number;
  deltaToday: number;
  handle: string;
  metric: "followers" | "subscribers";
}

export interface GithubData {
  login: string;
  weeks: number[][];
  total: number;
  notifications: number;
  notificationsMore: boolean;
}

export interface LeetcodeData {
  username: string;
  solved: number;
  easy: number;
  medium: number;
  hard: number;
  streak: number;
  maxStreak: number;
}

export interface ApiCounterData {
  value: number;
  deltaToday: number;
  label: string;
}

export interface WeatherHour {
  time: string;
  temp: number | null;
  code: number | null;
  precip: number | null;
}

export interface WeatherData {
  city: string;
  unit: "F" | "C";
  current: number | null;
  code: number | null;
  isDay: boolean;
  high: number | null;
  low: number | null;
  hourly: WeatherHour[];
  /** 7 days, today first. */
  daily?: WeatherDay[];
}

export interface WeatherDay {
  date: string;
  code: number | null;
  high: number | null;
  low: number | null;
}

export interface CalendarEvent {
  uid: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  url: string | null;
  calendar: string | null;
  /** Part of a repeating series (RRULE). */
  recurring?: boolean;
}

export interface CalendarData {
  events: CalendarEvent[];
}

// ---------------------------------------------------------------- native data

export interface AppWindow {
  hwnd: number;
  title: string;
  isMinimized: boolean;
  isActive: boolean;
}

export interface AppEntry {
  id: string;
  name: string;
  exePath: string | null;
  iconKey: string;
  pinnedPath: string | null;
  /** What Open / New window / Pin launch: the pin, the exe, or a web app's Start entry. */
  launchPath: string | null;
  windows: AppWindow[];
  isActive: boolean;
}

/** Taskbar-style hover preview of one app window. */
export interface WindowPreview {
  hwnd: number;
  title: string;
  isMinimized: boolean;
  isActive: boolean;
  /** PNG data URL; null when minimized or nothing could be rendered. */
  thumbnail: string | null;
}

export interface AudioDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

/** Default playback endpoint (WASAPI), pushed as "audio:state" on every change. */
export interface AudioState {
  available: boolean;
  /** 0–100 */
  volume: number;
  muted: boolean;
  deviceId: string;
  deviceName: string;
  devices: AudioDevice[];
}

/** One app in the per-app volume mixer (all of its WASAPI sessions). */
export interface AppAudio {
  pid: number;
  pids: number[];
  exe: string;
  /** Empty for the system-sounds session. */
  name: string;
  iconKey: string;
  isSystem: boolean;
  active: boolean;
  volume: number;
  muted: boolean;
}

/** A notification-area (tray) app, forwarded to its real tray icon on click. */
export interface TrayIcon {
  id: string;
  name: string;
  exe: string;
  /** PNG data URL. */
  iconPng: string | null;
  securityStatus?: "monitored" | "attention" | "unknown";
  isHiddenOverflow: boolean;
  /** The backend permits a quit request for this desktop app. */
  canQuit: boolean;
  /** The app's own menu can be requested: through its tray framework's window or the icon it announces. */
  canShowMenu?: boolean;
  /** Orbit's own entry: the dock handles Open / Settings / Quit itself. */
  isSelf: boolean;
}

export type TrayAction = "open" | "settings" | "menu" | "quit" | "forceQuit";

export type TrayOutcome = "focused" | "invoked" | "launched" | "shown" | "closed" | "terminated" | { stillOpen: number };

/** A local path typed in the launcher, or one of its completions. */
export interface PathHit {
  path: string;
  name: string;
  isDir: boolean;
  /** The typed path itself (not a completion). */
  exact: boolean;
}

/** A display whose brightness can be changed (WMI panel or DDC/CI monitor). */
export interface BrightnessDisplay {
  id: string;
  name: string;
  internal: boolean;
  percent: number;
}

/** Integrated launcher result (Start Menu / Desktop / packaged Store apps / App Paths). */
export interface AppHit {
  name: string;
  /** .lnk / .url / .exe / `shell:AppsFolder\<AUMID>`, also the icon key. */
  path: string;
  kind: "shortcut" | "packaged" | "app";
  folder: string | null;
}

export interface AccountStatus {
  provider: "claude" | "chatgpt" | "gemini";
  connected: boolean;
  source: "cli" | "manual" | "none";
  cliInstalled: boolean;
  detail: string | null;
}

export interface MediaState {
  available: boolean;
  title: string;
  artist: string;
  album: string;
  status: "Playing" | "Paused" | "Stopped" | "Closed" | "Opened" | "Changing" | "Unknown" | "";
  sourceApp: string;
  isLiner: boolean;
  thumbnail: string | null;
  canNext: boolean;
  canPrevious: boolean;
  /** Seek bar: 0 when the player reports no timeline. `positionMs` was true at `positionAt` (Unix ms). */
  durationMs: number;
  positionMs: number;
  positionAt: number;
  canSeek: boolean;
}

/** Clipboard history item (`clipboard:changed`). */
export interface ClipItem {
  id: number;
  kind: "text" | "image";
  /** First 400 characters (text items). */
  text: string;
  chars: number;
  /** PNG data URL, at most 240 px (image items). */
  thumb: string | null;
  width: number;
  height: number;
  pinned: boolean;
  at: number;
}

/** « Micro » widget (`mic_state`). */
export interface MicState {
  available: boolean;
  name: string;
  muted: boolean;
  volume: number;
  /** Peak 0..1, non-zero only while some app is capturing. */
  level: number;
  /** Apps capturing right now. */
  inUse: string[];
}

/** Top CPU / Top RAM tiles (`top_processes`). */
export interface TopProcesses {
  cpu: { name: string; percent: number; processes: number }[];
  memory: { name: string; bytes: number; processes: number }[];
}

/** « Récemment ouverts » (`recent_files`). */
export interface RecentItem {
  path: string;
  name: string;
  isDir: boolean;
  openedAt: number;
}

/** A Chromium browser profile (`browser_profiles`): `dir` is its folder under « User Data ». */
export interface BrowserProfile {
  dir: string;
  name: string;
}

/** Sunrise / sunset (`sun_times`), Unix ms; null in polar night / midnight sun. */
export interface SunDay {
  sunrise: number | null;
  sunset: number | null;
  solarNoon: number;
  polar: "day" | "night" | "";
}
export interface SunTimes {
  today: SunDay;
  tomorrow: SunDay;
}

/** A removable or external USB drive (`usb_drives`); `id` is the device to eject. */
export interface UsbDrive {
  id: string;
  letter: string;
  label: string;
  freeBytes: number;
  totalBytes: number;
}

/** System monitor flyout snapshot (`system_details`). */
export interface SystemDetails {
  cores: number[];
  topMemory: { name: string; bytes: number; processes: number }[];
  drives: { root: string; freeGb: number; totalGb: number }[];
  gpuName: string | null;
}

export interface RadioStatus {
  wifi: boolean | null;
  bluetooth: boolean | null;
  hotspot: boolean | null;
}

/** One installed keyboard (Keyboard tile list). `hkl` goes back as is to `setKeyboardLayout`. */
export interface KeyboardLayoutEntry {
  hkl: number;
  /** ISO 639-2, uppercased ("FRA"). */
  code: string;
  /** The language in its own words ("Français (France)"). */
  name: string;
  /** The foreground app types with it. */
  active: boolean;
}

export interface TelemetrySample {
  ts: number;
  cpuPercent: number;
  ramUsedGb: number;
  ramTotalGb: number;
  ramPercent: number;
  cpuTempC: number | null;
  netUpBps: number;
  netDownBps: number;
  hasBattery: boolean;
  batteryPercent: number | null;
  charging: boolean;
  diskFreeGb: number;
  diskTotalGb: number;
  keyboardLayout: string;
  radios: RadioStatus;
  /** Interface carrying the default route. */
  networkType: "ethernet" | "wifi" | "disconnected";
  /** Friendly adapter name ("Ethernet", "Wi-Fi 2"…) when connected. */
  networkAdapter: string | null;
  /** Busiest GPU engine (Task Manager's GPU figure); null without GPU counters. */
  gpuPercent: number | null;
  vramUsedGb: number | null;
  vramTotalGb: number | null;
}

export interface ScreenTimeApp {
  app: string;
  domain: string | null;
  seconds: number;
}

export interface ScreenTimeDay {
  day: string;
  totalSeconds: number;
  hourly: number[];
  topApps: ScreenTimeApp[];
}

export interface Todo {
  id: number;
  listId: string;
  text: string;
  done: boolean;
  position: number;
  createdAt: number;
}

// ---------------------------------------------------------------- toasts & events

export type ToastAction =
  | { kind: "open"; target: string }
  | { kind: "window"; label: "settings" | "picker" }
  | { kind: "dismiss" };

export interface ToastSpec {
  id: string;
  title: string;
  subtitle?: string;
  kind?: "calendar" | "ai" | "revenue" | "renewal" | "system" | "prayer";
  actionLabel?: string;
  action?: ToastAction;
  /** Second pill (e.g. « Résilier » next to « Garder »). */
  secondaryLabel?: string;
  secondaryAction?: ToastAction;
  durationMs?: number;
}

export interface UpcomingEvent {
  event: CalendarEvent;
  minutesUntil: number;
  startTimeFormatted: string;
}

export interface CalendarTick {
  now: number;
  upcoming: UpcomingEvent[];
}

// ---------------------------------------------------------------- quick settings lists, desktops, tasks, shelf

export interface WifiNetwork {
  ssid: string;
  /** 0..100 */
  signal: number;
  secured: boolean;
  connected: boolean;
  /** Windows has a saved profile: one click connects. */
  saved: boolean;
}

export interface BtDevice {
  id: string;
  name: string;
  kind: "audio" | "mouse" | "keyboard" | "phone" | "controller" | "computer" | "other";
  connected: boolean;
  /** false = seen nearby, not paired yet. */
  paired: boolean;
}

export interface Desktops {
  /** Task View order; "" = unnamed (« Bureau n »). */
  names: string[];
  current: number;
}

export interface HungApp {
  pid: number;
  name: string;
  title: string;
  iconKey: string;
}

export interface ShelfItem {
  path: string;
  name: string;
  isDir: boolean;
}
