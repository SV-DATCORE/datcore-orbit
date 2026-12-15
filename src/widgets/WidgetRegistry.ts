// Single source of truth for every widget: metadata, allowed spans, category and component.
import { uniqueDockControls } from "../lib/dockLayout";

import {
  Activity,
  AppWindow,
  BatteryFull,
  Bot,
  CalendarDays,
  ClipboardList,
  FileClock,
  GanttChart,
  Mic,
  Sunrise,
  ListOrdered,
  Clock,
  Code,
  Cpu,
  Gpu,
  DollarSign,
  FolderOpen,
  Globe,
  HardDrive,
  Hourglass,
  Keyboard,
  ListTodo,
  Mail,
  MemoryStick,
  Music,
  Network,
  Search,
  Sparkles,
  StickyNote,
  Thermometer,
  Timer,
  ToggleRight,
  Users,
  Watch,
  CloudSun,
  SunMedium,
  Volume2,
  ChevronUp,
  MoonStar,
  Images,
  Usb,
  Layers,
  Inbox,
} from "lucide-react";
import type { I18n } from "../i18n";
import { smartFilter } from "../lib/smartSearch";
import type { Capability, LayoutItem, Span, WidgetCategory, WidgetDefinition } from "../types/orbit";
import { ChatGptWidget, ClaudeWidget, DeepSeekWidget, GeminiWidget, GlmWidget, GrokWidget } from "./AiUsageWidgets";
import { CalendarWidget } from "./CalendarWidget";
import { ApiCounterWidget, GithubWidget, LeetcodeWidget } from "./DevWidgets";
import { MediaController } from "./MediaController";
import { PinnedRunningApps } from "./PinnedRunningApps";
import { DataFastWidget, DodoWidget, PolarWidget, StripeWidget } from "./RevenueWidgets";
import { ScreenTimeWidget } from "./ScreenTimeWidget";
import { GmailWidget, InstagramWidget, TikTokWidget, XWidget, YouTubeWidget } from "./SocialMailWidgets";
import {
  BatteryWidget,
  CpuWidget,
  GpuWidget,
  TopCpuWidget,
  TopRamWidget,
  KeyboardLayoutWidget,
  NetworkWidget,
  QuickTogglesWidget,
  RamWidget,
  StorageWidget,
  TempWidget,
} from "./SystemWidgets";
import {
  ClockWidget,
  PomodoroWidget,
  QuickFoldersWidget,
  QuickNotesWidget,
  StopwatchWidget,
  TodosWidget,
  WorldClocksWidget,
} from "./UtilityWidgets";
import { WeatherWidget } from "./WeatherWidget";
import { PrayerTimesWidget } from "./PrayerTimesWidget";
import { SearchWidget } from "./SearchWidget";
import { VolumeWidget } from "./VolumeWidget";
import { HiddenTrayButton } from "./HiddenTrayButton";
import { BrightnessWidget } from "./BrightnessWidget";
import { ClipboardWidget } from "./ClipboardWidget";
import { MicrophoneWidget, RecentFilesWidget } from "./ActivityWidgets";
import { DayTimelineWidget, SunWidget } from "./DayWidgets";
import { MediaFrameWidget } from "./MediaFrameWidget";
import { UsbEjectWidget } from "./UsbEjectWidget";
import { DesktopsWidget, ShelfWidget } from "./WorkspaceWidgets";

const S1: Span[] = ["1x1"];
const S12: Span[] = ["1x1", "2x1"];
const S123: Span[] = ["1x1", "2x1", "3x1"];
const S23: Span[] = ["2x1", "3x1"];

/** What each module reads or changes (Settings › Modules badges). Absent = local display only. */
const NET: Capability[] = ["network:fetch", "account:token"];
const CAPABILITIES: Record<string, Capability[]> = {
  apps: ["system:windows", "fs:read"],
  claude: NET, chatgpt: NET, gemini: NET, grok: NET, deepseek: NET, glm: NET,
  "media-frame": ["fs:appdata"],
  media: ["system:audio"],
  "screen-time": ["system:windows", "fs:appdata"],
  calendar: ["network:fetch", "fs:appdata"],
  todos: ["fs:appdata"],
  "day-timeline": ["network:fetch"],
  clipboard: ["clipboard:read", "fs:appdata"],
  notes: ["fs:appdata"],
  stripe: NET, polar: NET, dodo: NET, datafast: NET,
  gmail: NET, x: NET, youtube: NET, instagram: NET, tiktok: NET,
  github: NET, leetcode: NET, "api-counter": NET,
  "quick-toggles": ["system:network", "system:devices"],
  network: ["system:network"],
  mic: ["system:audio", "system:devices"],
  battery: ["system:power"],
  "hidden-tray": ["system:windows"],
  usb: ["system:devices"],
  brightness: ["system:display"],
  volume: ["system:audio"],
  search: ["system:windows", "fs:read", "clipboard:read", "system:power"],
  weather: ["network:fetch"],
  prayer: ["network:fetch"],
  recent: ["fs:read"],
  folders: ["fs:read"],
  desktops: ["system:windows"],
  shelf: ["fs:read", "fs:appdata"],
};

const BASE_WIDGETS: Omit<WidgetDefinition, "capabilities">[] = [
  { id: "apps", name: "Pinned & Running Apps", description: "Taskbar pins and open windows with focus dots", category: "Apps", sizes: ["auto"], defaultSize: "auto", icon: AppWindow, keywords: ["taskbar", "windows", "launcher", "pinned"], component: PinnedRunningApps },

  { id: "claude", name: "Claude", description: "Session, weekly and Opus usage limits", category: "AI", sizes: S123, defaultSize: "2x1", icon: Sparkles, keywords: ["anthropic", "limits", "usage", "opus"], providerId: "claude", component: ClaudeWidget },
  { id: "chatgpt", name: "ChatGPT", description: "5-hour and weekly Codex/ChatGPT limits", category: "AI", sizes: S123, defaultSize: "2x1", icon: Bot, keywords: ["openai", "codex", "gpt", "usage"], providerId: "chatgpt", component: ChatGptWidget },
  { id: "gemini", name: "Gemini", description: "Pro and Flash quota with reset timers", category: "AI", sizes: S123, defaultSize: "2x1", icon: Sparkles, keywords: ["google", "quota", "flash", "pro"], providerId: "gemini", component: GeminiWidget },
  { id: "grok", name: "Grok", description: "xAI prepaid credits against your budget", category: "AI", sizes: S123, defaultSize: "2x1", icon: Bot, keywords: ["xai", "credits"], providerId: "grok", component: GrokWidget },
  { id: "deepseek", name: "DeepSeek", description: "API balance against your budget", category: "AI", sizes: S123, defaultSize: "2x1", icon: Bot, keywords: ["balance", "credits"], providerId: "deepseek", component: DeepSeekWidget },
  { id: "glm", name: "GLM", description: "Z.ai coding plan 5-hour & MCP quota", category: "AI", sizes: S123, defaultSize: "2x1", icon: Bot, keywords: ["zhipu", "z.ai", "quota"], providerId: "glm", component: GlmWidget },

  { id: "media-frame", name: "Image Frame", description: "Your GIF, WebP or picture in a glass frame, like an AIO cooler screen", category: "Media", sizes: ["auto"], defaultSize: "auto", icon: Images, keywords: ["gif", "image", "photo", "webp", "aio", "cadre", "picture", "loop"], component: MediaFrameWidget },
  { id: "media", name: "Now Playing", description: "Album art and playback controls for any app", category: "Media", sizes: S123, defaultSize: "2x1", icon: Music, keywords: ["music", "spotify", "smtc", "player"], component: MediaController },

  { id: "screen-time", name: "Screen Time", description: "Foreground time today with hourly bars", category: "Productivity", sizes: S123, defaultSize: "2x1", icon: Hourglass, keywords: ["usage", "focus", "apps", "domains"], component: ScreenTimeWidget },
  { id: "calendar", name: "Calendar", description: "Next event and live countdown from ICS feeds", category: "Productivity", sizes: S123, defaultSize: "2x1", icon: CalendarDays, keywords: ["agenda", "ics", "meetings", "google", "outlook"], providerId: "calendar", component: CalendarWidget },
  { id: "pomodoro", name: "Pomodoro", description: "25-minute focus rounds with breaks", category: "Productivity", sizes: S12, defaultSize: "2x1", icon: Timer, keywords: ["focus", "timer"], component: PomodoroWidget },
  { id: "todos", name: "Todos", description: "Checkable tasks saved locally", category: "Productivity", sizes: S123, defaultSize: "2x1", icon: ListTodo, keywords: ["tasks", "checklist"], component: TodosWidget },
  { id: "day-timeline", name: "Day Timeline", description: "Today's events on a line, with a marker for now", category: "Productivity", sizes: S23, defaultSize: "3x1", icon: GanttChart, keywords: ["agenda", "schedule", "today", "journée", "fil", "planning"], providerId: "calendar", component: DayTimelineWidget },
  { id: "clipboard", name: "Clipboard", description: "Recent texts and images; click one to paste it again", category: "Productivity", sizes: S12, defaultSize: "2x1", icon: ClipboardList, keywords: ["copy", "paste", "history", "presse-papiers", "copier", "coller", "historique"], component: ClipboardWidget },
  { id: "notes", name: "Quick Notes", description: "Popover scratchpad saved as you type", category: "Productivity", sizes: S12, defaultSize: "1x1", icon: StickyNote, keywords: ["scratchpad", "memo"], component: QuickNotesWidget },

  { id: "stripe", name: "Stripe", description: "30-day revenue, goal ring and sparkline", category: "Revenue", sizes: S123, defaultSize: "3x1", icon: DollarSign, keywords: ["payments", "mrr", "sales"], providerId: "stripe", component: StripeWidget },
  { id: "polar", name: "Polar", description: "30-day revenue from Polar metrics", category: "Revenue", sizes: S123, defaultSize: "2x1", icon: DollarSign, keywords: ["payments", "sales"], providerId: "polar", component: PolarWidget },
  { id: "dodo", name: "Dodo Payments", description: "30-day succeeded payments", category: "Revenue", sizes: S123, defaultSize: "2x1", icon: DollarSign, keywords: ["payments", "sales"], providerId: "dodo", component: DodoWidget },
  { id: "datafast", name: "DataFast", description: "Attributed revenue from analytics", category: "Revenue", sizes: S123, defaultSize: "2x1", icon: DollarSign, keywords: ["analytics", "revenue"], providerId: "datafast", component: DataFastWidget },

  { id: "gmail", name: "Gmail", description: "Unread count and today's new mail", category: "Social", sizes: S12, defaultSize: "2x1", icon: Mail, keywords: ["email", "inbox"], providerId: "gmail", component: GmailWidget },
  { id: "x", name: "X", description: "Live follower counter", category: "Social", sizes: S12, defaultSize: "1x1", icon: Users, keywords: ["twitter", "followers"], providerId: "x", component: XWidget },
  { id: "youtube", name: "YouTube", description: "Live subscriber counter", category: "Social", sizes: S12, defaultSize: "1x1", icon: Users, keywords: ["subscribers", "channel"], providerId: "youtube", component: YouTubeWidget },
  { id: "instagram", name: "Instagram", description: "Live follower counter", category: "Social", sizes: S12, defaultSize: "1x1", icon: Users, keywords: ["followers", "ig"], providerId: "instagram", component: InstagramWidget },
  { id: "tiktok", name: "TikTok", description: "Live follower counter", category: "Social", sizes: S12, defaultSize: "1x1", icon: Users, keywords: ["followers", "tiktok"], providerId: "tiktok", component: TikTokWidget },

  { id: "github", name: "GitHub", description: "52-week contribution heatmap + notifications", category: "Developer", sizes: S123, defaultSize: "3x1", icon: Code, keywords: ["contributions", "commits", "notifications"], providerId: "github", component: GithubWidget },
  { id: "leetcode", name: "LeetCode", description: "Problems solved and daily streak", category: "Developer", sizes: S12, defaultSize: "2x1", icon: Code, keywords: ["algorithms", "streak"], providerId: "leetcode", component: LeetcodeWidget },
  { id: "api-counter", name: "API Counter", description: "Any JSON endpoint metric", category: "Developer", sizes: S12, defaultSize: "1x1", icon: Activity, keywords: ["webhook", "metric", "json"], providerId: "api_counter", component: ApiCounterWidget },

  { id: "quick-toggles", name: "Quick Toggles", description: "Wi-Fi, Bluetooth, Hotspot and Focus", category: "System", sizes: S23, defaultSize: "2x1", icon: ToggleRight, keywords: ["wifi", "bluetooth", "hotspot", "dnd", "radio"], component: QuickTogglesWidget },
  { id: "cpu", name: "CPU", description: "Processor load sparkline", category: "System", sizes: S123, defaultSize: "1x1", icon: Cpu, keywords: ["processor", "load"], component: CpuWidget },
  { id: "ram", name: "Memory", description: "RAM in use", category: "System", sizes: S123, defaultSize: "1x1", icon: MemoryStick, keywords: ["ram", "memory"], component: RamWidget },
  { id: "mic", name: "Microphone", description: "Mute switch, live level and which app is listening", category: "System", sizes: S12, defaultSize: "2x1", icon: Mic, keywords: ["microphone", "micro", "mute", "sourdine", "couper", "call", "appel"], component: MicrophoneWidget },
  { id: "top-cpu", name: "Top CPU", description: "The apps using the most processor right now", category: "System", sizes: S23, defaultSize: "2x1", icon: ListOrdered, keywords: ["processes", "processus", "task manager", "gestionnaire"], component: TopCpuWidget },
  { id: "top-ram", name: "Top RAM", description: "The apps using the most memory right now", category: "System", sizes: S23, defaultSize: "2x1", icon: ListOrdered, keywords: ["processes", "processus", "memory", "mémoire"], component: TopRamWidget },
  { id: "gpu", name: "GPU", description: "Graphics load and video memory", category: "System", sizes: S123, defaultSize: "1x1", icon: Gpu, keywords: ["graphics", "vram", "video", "carte graphique"], component: GpuWidget },
  { id: "cpu-temp", name: "CPU Temp", description: "Thermal zone temperature", category: "System", sizes: S123, defaultSize: "1x1", icon: Thermometer, keywords: ["temperature", "thermal"], component: TempWidget },
  { id: "network", name: "Network", description: "Upload and download throughput", category: "System", sizes: S123, defaultSize: "2x1", icon: Network, keywords: ["bandwidth", "speed", "internet"], component: NetworkWidget },
  { id: "battery", name: "Battery", description: "Charge level and charging state", category: "System", sizes: S12, defaultSize: "1x1", icon: BatteryFull, keywords: ["power", "charge"], component: BatteryWidget },
  { id: "storage", name: "Free Storage", description: "Free space on the system drive", category: "System", sizes: S12, defaultSize: "1x1", icon: HardDrive, keywords: ["disk", "space", "drive"], component: StorageWidget },
  { id: "hidden-tray", name: "Hidden Icons", description: "The ^ chevron: background tray apps (Riot, Discord, AMD…) in a popup", category: "System", sizes: ["auto"], defaultSize: "auto", icon: ChevronUp, keywords: ["tray", "notification area", "systray", "background", "icônes cachées", "zone de notification", "riot", "discord"], component: HiddenTrayButton },
  { id: "usb", name: "USB Eject", description: "Removable and external drives with one-click safe removal", category: "System", sizes: ["auto"], defaultSize: "auto", icon: Usb, keywords: ["usb", "eject", "éjecter", "clé", "drive", "safely remove", "retirer"], component: UsbEjectWidget },
  { id: "brightness", name: "Brightness", description: "Screen brightness: laptop panel and DDC/CI monitors", category: "System", sizes: S12, defaultSize: "1x1", icon: SunMedium, keywords: ["luminosité", "écran", "display", "monitor", "ddc", "backlight"], component: BrightnessWidget },
  { id: "volume", name: "Volume", description: "System volume, mute and output device", category: "System", sizes: S12, defaultSize: "1x1", icon: Volume2, keywords: ["sound", "audio", "speaker", "mute", "son", "haut-parleur", "sourdine"], component: VolumeWidget },
  { id: "keyboard", name: "Keyboard Layout", description: "Active input language (ENG / FRA)", category: "System", sizes: S1, defaultSize: "1x1", icon: Keyboard, keywords: ["language", "input", "ime"], component: KeyboardLayoutWidget },

  { id: "clock", name: "Clock", description: "Local time and date", category: "Utilities", sizes: S12, defaultSize: "1x1", icon: Clock, keywords: ["time", "date"], component: ClockWidget },
  { id: "search", name: "Search", description: "Search and launch installed apps, or open a URL", category: "Utilities", sizes: S123, defaultSize: "2x1", icon: Search, keywords: ["launcher", "start", "find"], component: SearchWidget },
  { id: "world-clocks", name: "World Clocks", description: "NYC, LDN, TYO analog + digital", category: "Utilities", sizes: S123, defaultSize: "3x1", icon: Globe, keywords: ["time zones", "clocks"], component: WorldClocksWidget },
  { id: "weather", name: "Weather", description: "Conditions, hourly and 7-day forecast (Open-Meteo)", category: "Utilities", sizes: S123, defaultSize: "2x1", icon: CloudSun, keywords: ["forecast", "temperature", "météo", "prévisions"], providerId: "weather", component: WeatherWidget },
  { id: "prayer", name: "Prayer Times", description: "Next prayer, countdown and adhan alerts (Mawaqit or city)", category: "Utilities", sizes: S123, defaultSize: "2x1", icon: MoonStar, keywords: ["prière", "salat", "adhan", "mawaqit", "mosquée", "mosque", "islam", "aladhan"], providerId: "prayer", component: PrayerTimesWidget },
  { id: "recent", name: "Recently Opened", description: "Your latest files and folders, one click to reopen", category: "Utilities", sizes: S12, defaultSize: "2x1", icon: FileClock, keywords: ["recent", "files", "fichiers", "récents", "documents"], component: RecentFilesWidget },
  { id: "sun", name: "Sunrise & Sunset", description: "From your weather location, computed on this PC", category: "Utilities", sizes: S123, defaultSize: "2x1", icon: Sunrise, keywords: ["sun", "soleil", "lever", "coucher", "daylight", "jour"], component: SunWidget },
  { id: "folders", name: "Quick Folders", description: "Downloads, Screenshots, Recent, Recycle Bin", category: "Utilities", sizes: S123, defaultSize: "2x1", icon: FolderOpen, keywords: ["explorer", "files", "downloads"], component: QuickFoldersWidget },
  { id: "stopwatch", name: "Stopwatch", description: "Start, pause and reset", category: "Utilities", sizes: S12, defaultSize: "1x1", icon: Watch, keywords: ["timer", "lap"], component: StopwatchWidget },
  { id: "desktops", name: "Virtual Desktops", description: "Task View desktops: click a dot to switch, wheel to move, add one", category: "System", sizes: S123, defaultSize: "2x1", icon: Layers, keywords: ["bureaux virtuels", "task view", "workspaces", "espaces", "desktop"], component: DesktopsWidget },
  { id: "shelf", name: "File Shelf", description: "Drop files on it to keep them at hand, copy them out to paste anywhere", category: "Productivity", sizes: S12, defaultSize: "1x1", icon: Inbox, keywords: ["étagère", "drop", "glisser", "files", "fichiers", "yoink", "dropover"], component: ShelfWidget },
];

export const WIDGETS: WidgetDefinition[] = BASE_WIDGETS.map((w) => ({ ...w, capabilities: CAPABILITIES[w.id] ?? [] }));

export const CATEGORIES: WidgetCategory[] = ["Apps", "AI", "Media", "Productivity", "Revenue", "Social", "Developer", "System", "Utilities"];

const BY_ID = new Map(WIDGETS.map((w) => [w.id, w]));

export function getWidget(id: string): WidgetDefinition | undefined {
  return BY_ID.get(id);
}

/** Localized display name; the registry's English `name` is the fallback. */
export function widgetName(def: WidgetDefinition, i18n: I18n): string {
  return i18n.td(`widget.${def.id}.name`, def.name);
}

export function widgetDescription(def: WidgetDefinition, i18n: I18n): string {
  return i18n.td(`widget.${def.id}.desc`, def.description);
}

export function categoryLabel(category: WidgetCategory | "All", i18n: I18n): string {
  return i18n.td(`category.${category}`, category);
}

/** Case- and accent-insensitive ("meteo" finds "Météo"). */
/** Matches the localized name / description / category as well as the English ones and keywords. */
export function searchWidgets(query: string, category: WidgetCategory | "All", i18n: I18n, disabled: readonly string[] = []): WidgetDefinition[] {
  const inCategory = WIDGETS.filter((w) => (category === "All" || w.category === category) && !disabled.includes(w.id));
  if (!query.trim()) return inCategory;
  // Synonyms, typos, any word order (lib/smartSearch); English names / keywords always searchable too.
  return smartFilter(inCategory, query, (w) => [widgetName(w, i18n), widgetDescription(w, i18n), categoryLabel(w.category, i18n), w.name, w.description, w.category, ...w.keywords]);
}

export function newInstance(widgetId: string, span?: Span): LayoutItem {
  const def = getWidget(widgetId);
  return {
    instanceId: `${widgetId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    widgetId,
    span: span && def?.sizes.includes(span) ? span : def?.defaultSize ?? "1x1",
  };
}

export const DEFAULT_LAYOUT: LayoutItem[] = [
  { instanceId: "apps-default", widgetId: "apps", span: "auto" },
  { instanceId: "media-default", widgetId: "media", span: "2x1" },
  { instanceId: "claude-default", widgetId: "claude", span: "2x1" },
  { instanceId: "calendar-default", widgetId: "calendar", span: "2x1" },
  { instanceId: "cpu-default", widgetId: "cpu", span: "1x1" },
  { instanceId: "weather-default", widgetId: "weather", span: "2x1" },
  { instanceId: "volume-default", widgetId: "volume", span: "1x1" },
  { instanceId: "hidden-tray-default", widgetId: "hidden-tray", span: "auto" },
  { instanceId: "clock-default", widgetId: "clock", span: "1x1" },
];

/** Drop unknown widgets / invalid spans from a stored layout. */
export function sanitizeLayout(items: LayoutItem[] | null | undefined): LayoutItem[] {
  if (!Array.isArray(items)) return DEFAULT_LAYOUT;
  const seen = new Set<string>();
  const out: LayoutItem[] = [];
  for (const item of items) {
    const def = item && getWidget(item.widgetId);
    if (!def || !item.instanceId || seen.has(item.instanceId)) continue;
    seen.add(item.instanceId);
    out.push({ ...item, span: def.sizes.includes(item.span) ? item.span : def.defaultSize });
  }
  return uniqueDockControls(out);
}
