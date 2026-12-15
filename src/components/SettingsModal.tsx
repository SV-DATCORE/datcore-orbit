// Settings: a floating frosted sidebar (search + grouped navigation) next to a dark bento canvas.
// Appearance (themes, Clair ↔ Givré, radius / refraction dials), dock & taskbar, widgets (weather,
// prayer times, clocks), accounts / API keys (DPAPI-encrypted), calendar feeds, integrations,
// automations and advanced. With « Ambiance Musique » on, the window takes the playing cover's
// colours like the dock does.

import {
  AlertTriangle,
  ArrowDown,
  Bug,
  ClipboardCopy,
  ArrowUp,
  CalendarDays,
  Check,
  CheckCircle2,
  KeyRound,
  LayoutGrid,
  LogIn,
  Lock,
  Minus,
  Monitor,
  Palette,
  Plug,
  Plus,
  Power,
  Puzzle,
  RefreshCw,
  Search,
  Settings2,
  SlidersHorizontal,
  Download,
  Upload,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
import { availableMonitors, primaryMonitor } from "@tauri-apps/api/window";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { BrandGlyph } from "./ui";
import { AppIcon } from "./AppIcon";
import { BackgroundApps } from "./BackgroundApps";
import { LiquidGlassToggle } from "./LiquidGlassToggle";
import { PanelBackdrop, type BackdropState } from "./PanelBackdrop";
import { MotionPresets, TintDrop } from "./SetupWizard";
import { LANGUAGES, useI18n, type TranslationKey } from "../i18n";
import { ENGLISH } from "../i18n/translations";
import { smartFilter } from "../lib/smartSearch";
import { CATEGORIES, WIDGETS, categoryLabel, getWidget, newInstance, sanitizeLayout, searchWidgets, widgetDescription, widgetName } from "../widgets/WidgetRegistry";
import { STARTER_RECIPES, applyRecipeSettings, parseRecipe, recipeFrom, type Recipe } from "../lib/recipes";
import { AI_PROVIDERS, useHub } from "../engine/DataHub";
import { APP_ICON_URL, MATTE_THEMES, DEFAULT_FROST_LEVEL, GLASS_STYLE_ORDER, GLASS_STYLES, GLASS_TINT_ORDER, GLASS_TINTS, SIZE_ORDER, SIZES, THEMES, THEME_ORDER, activeGlassStyle } from "../engine/ThemeEngine";
import { patchSettings, useAppList, useSettings } from "../lib/hooks";
import { clamp, formatPercent } from "../lib/format";
import { broadcast, errorMessage, ipc, subscribe, type StartupApp, type StartupReport } from "../lib/ipc";
import { useAmbientColors } from "../lib/useAmbient";
import { APP_VOLUME_STEPS, moveId, orderApps } from "../lib/dockApps";
import { CitySearch } from "../widgets/WeatherWidget";
import { PRAYER_METHODS, PrayerAlertControls, PrayerPlacePicker } from "../widgets/PrayerTimesWidget";
import type { AccountStatus, AutomationSettings, Capability, Language, ProviderId, Settings, TaskbarMode } from "../types/orbit";

type Tab = "general" | "appearance" | "widgets" | "modules" | "calendar" | "accounts" | "integrations" | "automations" | "advanced" | "report";

const NAV: Array<{ group: TranslationKey; items: Array<{ id: Tab; label: TranslationKey; icon: LucideIcon }> }> = [
  { group: "settings.group.general", items: [{ id: "general", label: "settings.tab.general", icon: Settings2 }] },
  { group: "settings.group.appearance", items: [{ id: "appearance", label: "settings.tab.appearance", icon: Palette }] },
  {
    group: "settings.group.widgets",
    items: [
      { id: "widgets", label: "settings.tab.widgets", icon: LayoutGrid },
      { id: "modules", label: "settings.tab.modules", icon: Puzzle },
      { id: "calendar", label: "settings.tab.calendar", icon: CalendarDays },
    ],
  },
  {
    group: "settings.group.integrations",
    items: [
      { id: "accounts", label: "settings.tab.accounts", icon: KeyRound },
      { id: "integrations", label: "settings.tab.integrations", icon: Plug },
    ],
  },
  {
    group: "settings.group.system",
    items: [
      { id: "automations", label: "settings.tab.automations", icon: Zap },
      { id: "advanced", label: "settings.tab.advanced", icon: SlidersHorizontal },
      { id: "report", label: "report.title", icon: Bug },
    ],
  },
];
const TABS = NAV.flatMap((g) => g.items);

/** Every setting the sidebar search can jump to (its row is found by its label, `data-setting`). */
const SETTING_INDEX: Array<{ tab: Tab; label: TranslationKey; hint?: TranslationKey }> = [
  { tab: "general", label: "settings.position" },
  { tab: "general", label: "settings.visibility", hint: "settings.autoHideDockHint" },
  { tab: "general", label: "settings.autoHideDelay", hint: "settings.autoHideDelayHint" },
  { tab: "general", label: "settings.windowOverlap", hint: "settings.windowOverlapHint" },
  { tab: "general", label: "settings.barStyle", hint: "settings.barStyleHint" },
  { tab: "general", label: "settings.dockOffset", hint: "settings.dockOffsetHint" },
  { tab: "general", label: "settings.allMonitors", hint: "settings.allMonitorsHint" },
  { tab: "general", label: "settings.hideFullscreen", hint: "settings.hideFullscreenHint" },
  { tab: "general", label: "settings.macosWindowAnimation", hint: "settings.macosWindowAnimationHint" },
  { tab: "general", label: "settings.animSpeed", hint: "settings.animSpeedHint" },
  { tab: "general", label: "settings.launchAtLogin" },
  { tab: "general", label: "settings.startupApps" },
  { tab: "general", label: "tray.background", hint: "tray.backgroundHint" },
  { tab: "general", label: "settings.ecoMode", hint: "settings.ecoModeHint" },
  { tab: "general", label: "settings.winKeyMenu", hint: "settings.winKeyMenuHint" },
  { tab: "general", label: "settings.winKeySearch", hint: "settings.winKeySearchHint" },
  { tab: "general", label: "settings.searchHotkey", hint: "settings.searchHotkeyHint" },
  { tab: "widgets", label: "settings.addWidgets", hint: "settings.addWidgetsDesc" },
  { tab: "general", label: "settings.language" },
  { tab: "general", label: "settings.timeFormat", hint: "settings.timeFormatHint" },
  { tab: "appearance", label: "settings.glassStyle" },
  { tab: "appearance", label: "settings.surface" },
  { tab: "appearance", label: "settings.frost" },
  { tab: "appearance", label: "settings.radius" },
  { tab: "appearance", label: "settings.intensity" },
  { tab: "appearance", label: "sysmenu.ambiance", hint: "settings.ambianceHintUi" },
  { tab: "appearance", label: "sysmenu.clear", hint: "settings.clearHint" },
  { tab: "appearance", label: "settings.dockHeight" },
  { tab: "appearance", label: "settings.glassTint", hint: "settings.glassTintHint" },
  { tab: "appearance", label: "settings.accent" },
  { tab: "widgets", label: "settings.units" },
  { tab: "widgets", label: "settings.appsScope", hint: "settings.appsScopeHint" },
  { tab: "widgets", label: "settings.appsMax", hint: "settings.appsMaxHint" },
  { tab: "widgets", label: "settings.appVolumeStep", hint: "settings.appVolumeStepHint" },
  { tab: "widgets", label: "settings.appOrder", hint: "settings.appOrderHint" },
  { tab: "modules", label: "recipes.title", hint: "recipes.desc" },
  { tab: "modules", label: "modules.title", hint: "modules.desc" },
  { tab: "widgets", label: "settings.pomodoroMinutes" },
  { tab: "accounts", label: "settings.localCli", hint: "settings.localCliHint" },
  { tab: "integrations", label: "settings.leetcodeUser" },
  { tab: "integrations", label: "settings.githubUser", hint: "settings.githubUserHint" },
  { tab: "integrations", label: "settings.xHandle" },
  { tab: "integrations", label: "settings.youtubeChannel", hint: "settings.youtubeChannelHint" },
  { tab: "integrations", label: "settings.instagramId", hint: "settings.instagramIdHint" },
  { tab: "integrations", label: "settings.tiktokHandle", hint: "settings.tiktokHandleHint" },
  { tab: "integrations", label: "settings.gmailAddress", hint: "settings.gmailAddressHint" },
  { tab: "integrations", label: "settings.endpointUrl" },
  { tab: "integrations", label: "settings.jsonPath" },
  { tab: "integrations", label: "settings.revenueGoal", hint: "settings.revenueGoalHint" },
  { tab: "integrations", label: "settings.deepseekBudget", hint: "settings.deepseekBudgetHint" },
  { tab: "integrations", label: "settings.grokBudget" },
  { tab: "automations", label: "settings.minutesBefore" },
  { tab: "automations", label: "settings.threshold" },
  { tab: "automations", label: "settings.critical" },
  { tab: "automations", label: "settings.horizon" },
  { tab: "automations", label: "settings.milestones", hint: "settings.milestonesHint" },
  { tab: "automations", label: "settings.lookAhead" },
  { tab: "automations", label: "settings.keywords" },
  { tab: "automations", label: "settings.resetHistory", hint: "settings.resetHistoryHint" },
  { tab: "advanced", label: "settings.setupGuide", hint: "settings.setupGuideHint" },
  { tab: "advanced", label: "settings.simulation", hint: "settings.simulationHint" },
  { tab: "advanced", label: "settings.dnd", hint: "settings.dndHint" },
  { tab: "advanced", label: "settings.pollMinutes" },
  { tab: "advanced", label: "settings.storage", hint: "settings.storageHint" },
  { tab: "advanced", label: "settings.glassCapture", hint: "settings.glassCaptureHint" },
  { tab: "advanced", label: "settings.restoreNow", hint: "settings.restoreNowHint" },
  { tab: "advanced", label: "settings.restoreQuit" },
  { tab: "general", label: "report.title", hint: "report.rowHint" },
];
/** Current language + English, so either finds a setting. */
const both = (t: (k: TranslationKey) => string, key: TranslationKey) => [t(key), ENGLISH[key]];

/** Dark obsidian tokens: the canvas stays dark whatever the dock theme is. */
/** Settings switches: the gel variant of the Liquid Glass toggle. */
function Toggle(props: Omit<Parameters<typeof LiquidGlassToggle>[0], "variant">) {
  return <LiquidGlassToggle {...props} variant="gel" />;
}

// ---------------------------------------------------------------- form primitives

/** Bento card: molded glass (24 px radius, thick specular rim, `.lgs-glass`), a glass orb top-right. Rows sit on hairlines. */
function Section(props: { title: string; description?: string; children: ReactNode; span?: 1 | 2; aside?: ReactNode }) {
  return (
    <section
      className="lgs-glass flex min-w-0 flex-col rounded-[24px] p-5"
      style={{ gridColumn: props.span === 1 ? "span 1" : "1 / -1" }}
    >
      <div className="mb-1 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="m-0 text-[13px] font-semibold">{props.title}</h3>
          {props.description && <p className="m-0 mt-0.5 text-[11.5px] lb-muted">{props.description}</p>}
        </div>
        {props.aside ?? <span className="lgs-orb" aria-hidden="true" />}
      </div>
      <div className="flex flex-col gap-1.5">{props.children}</div>
    </section>
  );
}

function Bento({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-3">{children}</div>;
}


function Row(props: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div data-setting={props.label} className="flex items-center gap-4 border-0 border-t border-solid py-2.5 first:border-t-0" style={{ borderColor: "var(--g-hair)" }}>
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px]" style={{ overflowWrap: "anywhere" }}>{props.label}</div>
        {props.hint && <div className="text-[11px] lb-muted">{props.hint}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{props.children}</div>
    </div>
  );
}

function Segmented<T extends string>(props: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <div className="lgs-seg flex rounded-full p-[3px]" role="radiogroup">
      {props.options.map((o) => {
        const active = props.value === o.value;
        return (
          <button
            key={o.value}
            role="radio"
            aria-checked={active}
            className="lb-focus whitespace-nowrap rounded-full border-none px-3 py-1 text-[12px]"
            style={{ fontWeight: active ? 600 : 450, color: active ? "var(--lb-text)" : "var(--lb-muted)" }}
            onClick={() => props.onChange(o.value)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Text/number input that commits on blur or Enter (avoids a settings write per keystroke). */
function CommitInput(props: { value: string | number; onCommit: (v: string) => void; type?: "text" | "number"; width?: number; placeholder?: string }) {
  const [draft, setDraft] = useState(String(props.value));
  useEffect(() => setDraft(String(props.value)), [props.value]);
  const commit = () => draft !== String(props.value) && props.onCommit(draft);
  return (
    <input
      type={props.type ?? "text"}
      value={draft}
      placeholder={props.placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
      className="lb-focus rounded-lg border-none px-2.5 py-1.5 text-[12px] outline-none"
      style={{ background: "var(--lb-track)", width: props.width ?? 200, color: "var(--lb-text)" }}
    />
  );
}

const update = (mutate: (s: Settings) => Settings) => void patchSettings(mutate);

/**
 * Spatial-style radial dial: a 270° arc with a glowing value stroke, a knob, the live readout in
 * the centre and − / + steppers. Drag the arc, use the arrow keys, or the steppers.
 */
function RadialDial(props: { label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; onChange: (v: number) => void; disabled?: boolean }) {
  const { label, value, min, max, step, format, onChange, disabled } = props;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const SIZE = 156;
  const R = 60;
  const C = SIZE / 2;
  const START = 135;
  const SWEEP = 270;
  const frac = clamp((value - min) / (max - min), 0, 1);
  const polar = (deg: number) => [C + R * Math.cos((deg * Math.PI) / 180), C + R * Math.sin((deg * Math.PI) / 180)];
  const arc = (from: number, to: number) => {
    const [x1, y1] = polar(from);
    const [x2, y2] = polar(to);
    return `M${x1.toFixed(2)} ${y1.toFixed(2)} A${R} ${R} 0 ${to - from > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
  };
  const end = START + SWEEP * frac;
  const [kx, ky] = polar(end);
  const set = (v: number) => {
    const next = clamp(Math.round(v / step) * step, min, max);
    if (next !== value) onChange(Number(next.toFixed(4)));
  };
  const fromPointer = (e: ReactPointerEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const angle = (Math.atan2(e.clientY - rect.top - rect.height / 2, e.clientX - rect.left - rect.width / 2) * 180) / Math.PI;
    let rel = (angle - START + 360) % 360;
    // The 90° gap at the bottom snaps to the nearer end.
    if (rel > SWEEP) rel = rel - SWEEP < (360 - SWEEP) / 2 ? SWEEP : 0;
    set(min + (rel / SWEEP) * (max - min));
  };
  const onKey = (e: ReactKeyboardEvent) => {
    const delta = e.key === "ArrowUp" || e.key === "ArrowRight" ? step : e.key === "ArrowDown" || e.key === "ArrowLeft" ? -step : 0;
    if (e.key === "Home") set(min);
    else if (e.key === "End") set(max);
    else if (delta) set(value + delta);
    else return;
    e.preventDefault();
  };
  return (
    <div className="flex flex-col items-center gap-1" style={{ opacity: disabled ? 0.45 : 1 }}>
      <svg
        ref={svgRef}
        width={SIZE}
        height={SIZE - 18}
        viewBox={`0 0 ${SIZE} ${SIZE - 18}`}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={format(value)}
        aria-disabled={disabled}
        className="lb-focus cursor-pointer touch-none rounded-full"
        onKeyDown={disabled ? undefined : onKey}
        onPointerDown={(e) => {
          if (disabled) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          fromPointer(e);
        }}
        onPointerMove={(e) => !disabled && e.currentTarget.hasPointerCapture(e.pointerId) && fromPointer(e)}
      >
        <path d={arc(START, START + SWEEP)} fill="none" stroke="var(--g-hair)" strokeWidth={10} strokeLinecap="round" />
        {frac > 0.001 && (
          <path d={arc(START, end)} fill="none" stroke="var(--set-accent)" strokeWidth={10} strokeLinecap="round" style={{ filter: "drop-shadow(0 0 6px color-mix(in oklch, var(--set-accent) 70%, transparent))", transition: "stroke 600ms ease" }} />
        )}
        <circle cx={kx} cy={ky} r={7} fill="#fff" stroke="var(--set-accent)" strokeWidth={2.5} />
        <text x={C} y={C - 2} textAnchor="middle" fontSize={26} fontWeight={650} fill="var(--lb-text)" style={{ fontVariantNumeric: "tabular-nums" }}>
          {format(value)}
        </text>
        <text x={C} y={C + 16} textAnchor="middle" fontSize={10.5} fill="var(--lb-muted)">
          {label}
        </text>
      </svg>
      <div className="flex items-center gap-2">
        {[
          { icon: Minus, delta: -step, aria: `${label} −` },
          { icon: Plus, delta: step, aria: `${label} +` },
        ].map(({ icon: Icon, delta, aria }) => (
          <button
            key={aria}
            className="lgs-btn lb-focus flex h-8 w-8 items-center justify-center rounded-full border-none"
            aria-label={aria}
            disabled={disabled}
            onClick={() => set(value + delta)}
          >
            <Icon size={14} strokeWidth={2.6} />
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- tabs

/** Only commit on release. Repositioning a dock also changes its reserved work area. */
function DockSlider({ field, value }: { field: "dockOffset" | "autoHideDelayMs"; value: number }) {
  const { t } = useI18n();
  const delay = field === "autoHideDelayMs";
  const label = t(delay ? "settings.autoHideDelay" : "settings.dockOffset");
  const hint = t(delay ? "settings.autoHideDelayHint" : "settings.dockOffsetHint");
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => draft !== value && update((x) => ({ ...x, [field]: draft }));
  const display = `${draft} ${delay ? "ms" : "px"}`;
  return (
    <div data-setting={label} className="flex flex-col gap-1 border-0 border-t border-solid py-2.5" style={{ borderColor: "var(--g-hair)" }}>
      <div className="flex items-baseline gap-2 text-[12.5px]">
        <span className="flex-1">{label}</span>
        <span className="text-[12px] font-semibold tabular-nums">{display}</span>
      </div>
      <input
        type="range"
        min={delay ? 100 : 0}
        max={delay ? 2000 : 48}
        step={delay ? 100 : 1}
        value={draft}
        aria-label={label}
        aria-valuetext={display}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        style={{ accentColor: "var(--set-accent)" }}
      />
      <p className="m-0 text-[11px] lb-muted">{hint}</p>
    </div>
  );
}

/** « Écran » (#9): which screen the single dock lives on. « Follow the cursor » keeps the old behaviour (it moves to
 * the edge the cursor touches); a picked screen pins it there. An unplugged screen falls back to the primary one. */
function ScreenPicker({ s }: { s: Settings }) {
  const { t, lang } = useI18n();
  const [screens, setScreens] = useState<{ name: string; label: string }[]>([]);
  useEffect(() => {
    let generation = 0;
    const refresh = async () => {
      const request = ++generation;
      try {
        const [all, primary] = await Promise.all([availableMonitors(), primaryMonitor()]);
        if (request !== generation || !all.length) return;
        const named = all.filter((m) => m.name);
        // Primary first, then left to right, numbered in that order.
        named.sort((a, b) => Number(b.name === primary?.name) - Number(a.name === primary?.name) || a.position.x - b.position.x);
        setScreens(
          named.map((m, i) => ({
            name: m.name as string,
            label: `${t(m.name === primary?.name ? "settings.screenPrimary" : "settings.screenN", { n: i + 1 })} · ${m.size.width}×${m.size.height}`,
          })),
        );
      } catch {
        // Keep the last valid choices while the display driver is reconnecting.
      }
    };
    const off = subscribe("dock:layout", () => void refresh());
    void refresh();
    return () => {
      generation++;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- labels follow the language
  }, [lang]);
  if (screens.length < 2) return null;
  const value = s.monitorPinned ? (screens.find((screen) => screen.name === s.monitor) ?? screens[0]).name : "";
  return (
    <Row label={t("settings.screen")} hint={t("settings.screenHint")}>
      <select
        className="lb-focus max-w-[210px] rounded-full border-none px-3 py-1.5 text-[12px]"
        style={{ colorScheme: "light" }}
        aria-label={t("settings.screen")}
        value={value}
        onChange={(e) => {
          const name = e.target.value;
          update((x) => (name ? { ...x, monitor: name, monitorPinned: true } : { ...x, monitorPinned: false }));
        }}
      >
        <option value="">{t("settings.screenFollow")}</option>
        {screens.map((m) => (
          <option key={m.name} value={m.name}>{m.label}</option>
        ))}
      </select>
    </Row>
  );
}

/** Alt+Space search, with a warning when another app (PowerToys Run…) already owns the shortcut. */
function SearchHotkeyRow({ on }: { on: boolean }) {
  const { t } = useI18n();
  const [taken, setTaken] = useState(false);
  // `on` changes once the backend saved the settings, which also (un)registered the hotkey.
  useEffect(() => {
    if (!on) return setTaken(false);
    void ipc.searchHotkeyStatus().then((status) => setTaken(status === "taken")).catch(() => setTaken(false));
  }, [on]);
  return (
    <Row label={t("settings.searchHotkey")} hint={taken ? t("settings.searchHotkeyTaken") : t("settings.searchHotkeyHint")}>
      <Toggle label={t("settings.searchHotkey")} checked={on} onChange={(v) => update((x) => ({ ...x, searchHotkey: v }))} />
    </Row>
  );
}

function SignInTimings({ report }: { report: StartupReport }) {
  const { t, locale } = useI18n();
  const seconds = new Intl.NumberFormat(locale, { style: "unit", unit: "second", maximumFractionDigits: 2 });
  const duration = (ms: number | null) => ms === null ? t("sysmenu.unavailable") : seconds.format(ms / 1000);
  const [last, prior] = report.signIns;
  const difference = last?.scheduled && prior && !prior.scheduled && !prior.exclusive &&
    last.waitMs != null && prior.waitMs != null
    ? prior.waitMs + prior.dockMs - last.waitMs - last.dockMs : null;
  return (
    <div data-testid="sign-in-timings" className="my-1 rounded-2xl p-3 text-[12px] tabular-nums" style={{ background: "var(--lb-card)" }}>
      {report.dockMs !== null && (
        <p className="m-0 flex items-center gap-1.5 font-medium">
          <Zap size={14} className="shrink-0" aria-hidden style={{ color: "var(--lb-accent)" }} />
          {t("settings.dockStartup", { ms: report.dockMs })}
        </p>
      )}
      {last && (
        <table className="mt-2 w-full table-fixed border-collapse text-start [overflow-wrap:anywhere]">
          <thead className="lb-muted">
            <tr>
              <th scope="col" className="w-[32%] text-start font-normal">{t("settings.signIn")}</th>
              <th scope="col" className="text-end font-normal">{t("settings.signInWait")}</th>
              <th scope="col" className="text-end font-normal">{t("settings.signInLoad")}</th>
              <th scope="col" className="text-end font-normal">{t("settings.signInTotal")}</th>
            </tr>
          </thead>
          <tbody>
            {report.signIns.map(({ exclusive, scheduled, priority, waitMs, dockMs }, i) => (
              <tr key={i} className={i ? "lb-muted" : ""}>
                <th scope="row" className="pt-1.5 text-start font-medium">
                  {t(i ? "settings.signInPrior" : "settings.signInLatest")}
                  <span className="block text-[11px] font-normal lb-muted">{t(exclusive ? "settings.signInShell" : priority ? "settings.signInPriority" : scheduled ? "settings.signInScheduled" : "settings.signInNormal")}</span>
                </th>
                <td className="text-end">{duration(waitMs)}</td>
                <td className="text-end">{duration(dockMs)}</td>
                <td className="text-end font-semibold">{duration(waitMs === null ? null : waitMs + dockMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {difference !== null && (
        <p data-testid="sign-in-comparison" className="m-0 mt-2 font-medium">
          {Math.abs(difference) < 10 ? t("settings.trialSame") :
            t(difference > 0 ? "settings.trialEarlier" : "settings.trialLater", { time: seconds.format(Math.abs(difference)) })}
        </p>
      )}
      <p className="m-0 mt-1.5 text-[11.5px] lb-muted">
        {t(!last ? "settings.signInPending" : last.traySeen ? "settings.signInTray" : "settings.signInNoTray")}
      </p>
    </div>
  );
}

function StartupApps({ launchAtLogin }: { launchAtLogin: boolean }) {
  const { t } = useI18n();
  const [apps, setApps] = useState<StartupApp[]>([]);
  const [report, setReport] = useState<StartupReport | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<TranslationKey | null>(null);
  const working = useRef(false);

  async function refresh(change?: StartupApp | "trial" | "priority") {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      if (change) {
        try {
          if (change === "trial") await ipc.setSignInTrial(!report?.trialPending);
          else if (change === "priority") await ipc.setPriorityStart(!report?.priorityEnabled);
          else await ipc.setStartupAppPaused(change.id, !change.paused);
        } catch (err) {
          setError(change === "priority" ? "settings.priorityError" : change === "trial" ? "settings.trialError" : err === "startup_changed" ? "settings.startupChanged" : "settings.startupError");
        }
      }
      // Refresh after conflicts too. Some apps register again when updated.
      setReport(await ipc.startupReport().catch(() => null));
      setApps(await ipc.listStartupApps());
    } catch {
      setApps([]);
      setError("settings.startupError");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    const reload = () => void refresh();
    reload();
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [launchAtLogin]);

  const button = "lgs-btn lb-focus inline-flex shrink-0 items-center gap-1.5 rounded-full border-none px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50";
  return (
    <div data-setting={t("settings.startupApps")} className="col-span-2 min-w-0 rounded-[24px]">
      <Section
        title={t("settings.startupApps")}
        description={t("settings.startupHint")}
        aside={
          <button className={button} disabled={busy} onClick={() => void refresh()} aria-label={t("ai.refresh")} title={t("ai.refresh")}>
            <RefreshCw size={14} />
          </button>
        }
      >
        {report && <SignInTimings report={report} />}
        {report && (report.trialPending || report.priorityEnabled || (launchAtLogin && report.trialAvailable)) && (
          <div className="flex flex-wrap items-center gap-2 py-2" aria-live="polite">
            <div className="min-w-0 w-full">
              <div className="text-[13px] font-semibold">{t(report.trialPending ? "settings.trialPending" : report.priorityEnabled ? "settings.priorityActive" : "settings.trialTitle")}</div>
              <p className="m-0 mt-1 text-[12px] lb-muted">{t(report.trialPending ? "settings.trialHint" : "settings.priorityHint")}</p>
            </div>
            {!report.priorityEnabled && (
              <button type="button" data-testid="sign-in-trial" className={button} disabled={busy} onClick={() => void refresh("trial")}>
                {t(report.trialPending ? "settings.trialCancel" : "settings.trialStart")}
              </button>
            )}
            {!report.trialPending && (
              <button type="button" data-testid="sign-in-priority" className={button} disabled={busy} onClick={() => void refresh("priority")}>
                {t(report.priorityEnabled ? "settings.priorityRestore" : "settings.priorityEnable")}
              </button>
            )}
          </div>
        )}
        <div aria-live="polite" aria-busy={busy}>
          {apps.map((app) => {
            const action = t(app.paused ? "common.restore" : "settings.startupPause");
            return (
              <Row key={app.id} label={app.name} hint={t(app.paused ? "settings.startupPaused" : "settings.startupRegistered")}>
                <button className={button} disabled={busy} onClick={() => void refresh(app)} aria-label={action + " · " + app.name}>
                  {action}
                </button>
              </Row>
            );
          })}
          {!apps.length && !error && <p className="my-2 text-[12px] lb-muted">{t(busy ? "common.loading" : "settings.startupEmpty")}</p>}
        </div>
        {error && <p role="alert" className="m-0 text-[12px]">{t(error)}</p>}
        <div>
          <button className={button} onClick={() => void ipc.openTarget("ms-settings:startupapps").catch(() => setError("settings.startupError"))}>
            <Monitor size={13} /> {t("settings.startupWindows")}
          </button>
        </div>
      </Section>
    </div>
  );
}

function GeneralTab({ s }: { s: Settings }) {
  const { t, lang } = useI18n();
  const [sessionShell, setSessionShell] = useState(false);
  const [guideError, setGuideError] = useState("");
  const guide = lang === "fr"
    ? "https://github.com/SV-DATCORE/datcore-orbit/blob/main/docs/session-exclusive.md"
    : "https://github.com/SV-DATCORE/datcore-orbit#experimental-exclusive-sign-in";
  useEffect(() => {
    void ipc.isSessionShell().then(setSessionShell).catch(() => undefined);
  }, []);
  const taskbarOptions: Array<{ value: TaskbarMode; label: string }> = [
    { value: "auto_hide", label: t("settings.taskbar.autoHide") },
    { value: "completely_hidden", label: t("settings.taskbar.hidden") },
    { value: "native", label: t("settings.taskbar.keep") },
  ];
  return (
    <Bento>
      <Section title={t("settings.dock")} description={t("settings.dockDesc")}>
        <Row label={t("settings.position")}>
          <Segmented
            value={s.position}
            options={[
              { value: "bottom", label: t("menu.bottom") },
              { value: "top", label: t("menu.top") },
              { value: "left", label: t("menu.left") },
              { value: "right", label: t("menu.right") },
            ]}
            onChange={(position) => void ipc.setDockPosition(position)}
          />
        </Row>
        {(s.position === "bottom" || s.position === "top") && (
          <Row label={t("settings.barStyle")} hint={t("settings.barStyleHint")}>
            <Segmented
              value={s.fullWidth ? "full" : "floating"}
              options={[
                { value: "floating", label: t("settings.barFloating") },
                { value: "full", label: t("settings.barFull") },
              ]}
              onChange={(v) => update((x) => ({ ...x, fullWidth: v === "full" }))}
            />
          </Row>
        )}
        <Row label={t("settings.visibility")} hint={t("settings.autoHideDockHint")}>
          <Segmented
            value={s.autoHideDock ? "auto" : "always"}
            options={[
              { value: "always", label: t("settings.alwaysVisible") },
              { value: "auto", label: t("settings.autoHideShort") },
            ]}
            // Auto-hide and a reserved band exclude each other: the band would stay empty while the dock is away.
            onChange={(v) => update((x) => ({ ...x, autoHideDock: v === "auto", windowOverlap: v === "auto" ? "float" : x.windowOverlap }))}
          />
        </Row>
        {s.autoHideDock && <DockSlider field="autoHideDelayMs" value={s.autoHideDelayMs ?? 400} />}
        {!sessionShell && <Row label={t("settings.windowOverlap")} hint={t("settings.windowOverlapHint")}>
          <Segmented
            value={s.windowOverlap === "reserve" && !s.autoHideDock ? "reserve" : "float"}
            options={[
              { value: "float", label: t("settings.overlapFloat") },
              { value: "reserve", label: t("settings.overlapReserve") },
            ]}
            onChange={(v) => update((x) => ({ ...x, windowOverlap: v, autoHideDock: v === "reserve" ? false : x.autoHideDock }))}
          />
        </Row>}
        {!(s.fullWidth && (s.position === "bottom" || s.position === "top")) && <DockSlider field="dockOffset" value={s.dockOffset ?? 10} />}
        <Row label={t("settings.allMonitors")} hint={t("settings.allMonitorsHint")}>
          <Toggle label={t("settings.allMonitors")} checked={s.dockAllMonitors ?? true} onChange={(v) => update((x) => ({ ...x, dockAllMonitors: v }))} />
        </Row>
        {!(s.dockAllMonitors ?? true) && <ScreenPicker s={s} />}
        {(s.dockAllMonitors ?? true) && (
          <Row label={t("settings.glassAllMonitors")} hint={t("settings.glassAllMonitorsHint")}>
            <Toggle label={t("settings.glassAllMonitors")} checked={s.glassAllMonitors ?? false} onChange={(v) => update((x) => ({ ...x, glassAllMonitors: v }))} />
          </Row>
        )}
        {!sessionShell && <Row label={t("settings.desktopOnly")} hint={t("settings.desktopOnlyHint")}>
          <Toggle label={t("settings.desktopOnly")} checked={s.desktopOnly ?? false} onChange={(v) => update((x) => ({ ...x, desktopOnly: v }))} />
        </Row>}
        <Row label={t("settings.hideFullscreen")} hint={t("settings.hideFullscreenHint")}>
          <Toggle label={t("settings.hideFullscreen")} checked={s.hideOnFullscreen} onChange={(v) => update((x) => ({ ...x, hideOnFullscreen: v }))} />
        </Row>
        {s.hideOnFullscreen && (
          <Row label={t("settings.fullscreenDwell")} hint={t("settings.fullscreenDwellHint")}>
            <Toggle label={t("settings.fullscreenDwell")} checked={s.fullscreenDwellReveal} onChange={(v) => update((x) => ({ ...x, fullscreenDwellReveal: v }))} />
          </Row>
        )}
        <Row label={t("settings.macosWindowAnimation")} hint={t("settings.macosWindowAnimationHint")}>
          <Toggle label={t("settings.macosWindowAnimation")} checked={s.macosWindowAnimation} onChange={(v) => update((x) => ({ ...x, macosWindowAnimation: v }))} />
        </Row>
        <div className="pb-2.5">
          <MotionPresets s={s} withNone />
        </div>
        {s.macosWindowAnimation && s.windowAnimationStyle !== "none" && (
          <Row label={t("settings.animSpeed")} hint={t("settings.animSpeedHint")}>
            <div className="flex items-center gap-2">
              <Segmented
                value={s.windowAnimationSpeed ?? "normal"}
                options={(["fast", "normal", "smooth"] as const).map((v) => ({ value: v, label: t(`anim.speed.${v}`) }))}
                onChange={(v) => update((x) => ({ ...x, windowAnimationSpeed: v }))}
              />
              <button className="lgs-btn lb-focus shrink-0 rounded-full border-none px-3 py-1 text-[12px] font-semibold" onClick={() => void ipc.previewWindowAnimation().catch(() => undefined)}>
                {t("anim.preview")}
              </button>
            </div>
          </Row>
        )}
        {!sessionShell && <Row label={t("settings.launchAtLogin")}>
          <Toggle label={t("settings.launchAtLogin")} checked={s.launchAtLogin} onChange={(v) => update((x) => ({ ...x, launchAtLogin: v }))} />
        </Row>}
        <Row label={t("settings.ecoMode")} hint={t("settings.ecoModeHint")}>
          <Toggle label={t("settings.ecoMode")} checked={s.ecoMode} onChange={(v) => update((x) => ({ ...x, ecoMode: v }))} />
        </Row>
        <Row label={t("settings.winKeyMenu")} hint={t("settings.winKeyMenuHint")}>
          <Toggle label={t("settings.winKeyMenu")} checked={s.winKeyMenu === true} onChange={(v) => update((x) => ({ ...x, winKeyMenu: v, winKeySearch: v ? false : x.winKeySearch }))} />
        </Row>
        <Row label={t("settings.winKeySearch")} hint={t("settings.winKeySearchHint")}>
          <Toggle label={t("settings.winKeySearch")} checked={s.winKeySearch === true} onChange={(v) => update((x) => ({ ...x, winKeySearch: v, winKeyMenu: v ? false : x.winKeyMenu }))} />
        </Row>
        <SearchHotkeyRow on={s.searchHotkey === true} />
      </Section>
      {sessionShell ? (
        <Section span={1} title={t("settings.taskbar")} description={t("settings.exclusiveSession")}>
          <button
            className="lgs-btn lb-focus rounded-full border-none px-3 py-1 text-[12px] font-semibold"
            onClick={() => void ipc.restoreTaskbarAndQuit()}
          >
            {t("common.restore")}
          </button>
        </Section>
      ) : <Section span={1} title={t("settings.taskbar")} description={t("settings.taskbarDesc")}>
        <div className="pt-1">
          <Segmented value={s.taskbarMode} options={taskbarOptions} onChange={(mode) => void ipc.setTaskbarMode(mode)} />
        </div>
        <p className="m-0 text-[11px] lb-muted">
          {s.taskbarMode === "completely_hidden" ? t("settings.taskbar.hintHidden") : s.taskbarMode === "auto_hide" ? t("settings.taskbar.hintAutoHide") : t("settings.taskbar.hintKeep")}
        </p>
        {s.taskbarMode === "completely_hidden" && (
          <div>
            <button
              className="lgs-btn lb-focus rounded-full border-none px-3 py-1 text-[12px] font-semibold"
              onClick={() => {
                setGuideError("");
                void ipc.openTarget(guide).catch((err) => setGuideError(errorMessage(err)));
              }}
            >
              {t("settings.exclusiveGuide")}
            </button>
            {guideError && <p role="alert" className="mb-0 text-[11px]">{guideError}</p>}
          </div>
        )}
      </Section>}
      <Section span={1} title={t("settings.language")} description={t("settings.languageHint")}>
        <div className="pt-1">
          {/* ponytail: native select (7 languages no longer fit a segmented pill); swap for a glass listbox if the OS dropdown clashes. */}
          <select
            className="lb-focus w-full rounded-full border-none px-3 py-1.5 text-[12px]"
            style={{ colorScheme: "light" }}
            aria-label={t("settings.language")}
            value={lang}
            onChange={(e) => update((x) => ({ ...x, language: e.target.value as Language }))}
          >
            {LANGUAGES.map((l) => (
              <option key={l.id} value={l.id} lang={l.id}>{l.label}</option>
            ))}
          </select>
        </div>
        {/* Stacked: the language card is one column wide, a side-by-side row would squeeze the three choices. */}
        <div data-setting={t("settings.timeFormat")} className="mt-2 flex flex-col gap-1.5 border-0 border-t border-solid pt-2.5" style={{ borderColor: "var(--g-hair)" }}>
          <span className="text-[12.5px]">{t("settings.timeFormat")}</span>
          <Segmented
            value={s.timeFormat ?? "auto"}
            options={[
              { value: "auto", label: t("settings.timeAuto") },
              { value: "12h", label: t("settings.time12") },
              { value: "24h", label: t("settings.time24") },
            ]}
            onChange={(v) => update((x) => ({ ...x, timeFormat: v }))}
          />
          <p className="m-0 text-[11px] lb-muted">{t("settings.timeFormatHint")}</p>
        </div>
      </Section>
      <StartupApps launchAtLogin={s.launchAtLogin} />
      <BackgroundApps />
      <Section title={t("report.title")} description={t("report.rowHint")}>
        <button className="lgs-btn lb-focus flex items-center gap-1 rounded-lg border-none px-2.5 py-1 text-[12px]" onClick={() => void broadcast("settings:navigate", "report")}>
          <Bug size={12} /> {t("report.open")}
        </button>
      </Section>
    </Bento>
  );
}

function AppearanceTab({ s }: { s: Settings }) {
  const { t } = useI18n();
  const glassTheme = THEMES[s.theme]?.usesGlassShader ?? false;
  const frostLevel = Math.round((s.glassFrostLevel ?? DEFAULT_FROST_LEVEL) * 100);
  const frostKey = frostLevel < 34 ? "frost.clear" : frostLevel < 67 ? "frost.balanced" : "frost.frosted";
  const frostName = t(frostKey);
  const activeStyle = activeGlassStyle(s);
  return (
    <Bento>
      <Section title={t("settings.glassStyle")} description={t("settings.glassStyleHint")}>
        <div className="flex flex-wrap gap-2 py-1" role="radiogroup" aria-label={t("settings.glassStyle")}>
          {GLASS_STYLE_ORDER.map((id) => {
            const style = GLASS_STYLES[id];
            const active = activeStyle === id;
            return (
              <button
                key={id}
                role="radio"
                aria-checked={active}
                data-testid={`glass-style-${id}`}
                className="lb-focus flex items-center gap-2 rounded-full border-none py-1 ps-1 pe-3 text-[12px]"
                style={{
                  background: active ? "color-mix(in srgb, var(--set-accent) 26%, transparent)" : "color-mix(in oklch, var(--lb-text) 6%, transparent)",
                  boxShadow: active ? "inset 0 0 0 1px var(--set-accent)" : "inset 0 0 0 1px color-mix(in oklch, var(--lb-text) 10%, transparent)",
                  color: "var(--lb-text)",
                  fontWeight: active ? 650 : 500,
                }}
                onClick={() => update((x) => ({ ...x, ...style }))}
              >
                <TintDrop colors={GLASS_TINTS[style.glassTint]} size={22} />
                {t(`style.${id}`)}
              </button>
            );
          })}
        </div>
      </Section>
      <Section title={t("settings.glassCard")} description={MATTE_THEMES.includes(s.theme) && s.theme !== "black" ? t("setup.style.subtitle") : t(`theme.${s.theme}.desc`)}>
        <div className="flex flex-wrap items-start gap-2 py-2" role="radiogroup" aria-label={t("settings.surface")}>
          {THEME_ORDER.map((id) => {
            const tokens = THEMES[id];
            const active = s.theme === id;
            return (
              <button key={id} role="radio" aria-checked={active} className="lb-focus flex w-[82px] flex-col items-center gap-1.5 rounded-xl border-none bg-transparent p-0" onClick={() => update((x) => ({ ...x, theme: id }))}>
                <span
                  className="block h-11 w-11 rounded-full"
                  style={{
                    background: id === "transparent"
                      ? "repeating-conic-gradient(rgb(255 255 255 / 0.22) 0 25%, transparent 0 50%) 0 0 / 11px 11px"
                      : tokens.usesGlassShader
                      ? `radial-gradient(circle at 32% 28%, rgb(255 255 255 / 0.55), transparent 42%), linear-gradient(${tokens.surface}, ${tokens.surface}), linear-gradient(135deg in oklch, rgb(120 160 255), rgb(255 140 190))`
                      : `radial-gradient(circle at 32% 28%, rgb(255 255 255 / 0.35), transparent 45%), ${tokens.surface}`,
                    border: tokens.border,
                    outline: active ? "2px solid var(--set-accent)" : "2px solid transparent",
                    outlineOffset: 3,
                    transition: "outline-color 200ms",
                  }}
                />
                <span className="line-clamp-2 w-full text-center text-[11px] leading-tight" style={{ fontWeight: active ? 650 : 450, color: active ? "var(--lb-text)" : "var(--lb-muted)" }}>
                  {t(`theme.${id}.name`)}
                </span>
              </button>
            );
          })}
          <button
            role="switch"
            aria-checked={s.barOutline ?? true}
            data-testid="bar-outline"
            className="lb-focus mt-2.5 self-start rounded-full border-none px-3 py-1 text-[12px]"
            style={{
              background: (s.barOutline ?? true) ? "color-mix(in srgb, var(--set-accent) 26%, transparent)" : "color-mix(in oklch, var(--lb-text) 6%, transparent)",
              boxShadow: (s.barOutline ?? true) ? "inset 0 0 0 1px var(--set-accent)" : "inset 0 0 0 1px color-mix(in oklch, var(--lb-text) 10%, transparent)",
              color: "var(--lb-text)",
            }}
            onClick={() => update((x) => ({ ...x, barOutline: !(x.barOutline ?? true) }))}
          >
            {t("settings.barOutline")}
          </button>
        </div>
        <div className="flex flex-col gap-1 border-0 border-t border-solid pt-3" style={{ borderColor: "var(--g-hair)", opacity: glassTheme ? 1 : 0.5 }}>
          <div className="flex items-baseline gap-2 text-[12.5px]">
            <span className="flex-1">{t("settings.frost")}</span>
            <span className="text-[12px] font-semibold tabular-nums">{glassTheme ? `${frostName} · ${formatPercent(frostLevel)}` : t("settings.frostHint")}</span>
          </div>
          <input
            type="range"
            data-testid="frost-slider"
            min={0}
            max={100}
            step={1}
            value={frostLevel}
            disabled={!glassTheme}
            aria-label={t("settings.frost")}
            aria-valuetext={`${frostName}, ${formatPercent(frostLevel)}`}
            onChange={(e) => {
              const glassFrostLevel = Number(e.target.value) / 100;
              update((x) => ({ ...x, glassFrostLevel }));
            }}
            style={{ accentColor: "var(--set-accent)" }}
          />
          <div className="flex justify-between text-[10.5px] lb-muted">
            <span>{t("frost.clear")}</span>
            <span>{t("frost.frosted")}</span>
          </div>
        </div>
      </Section>
      <Section span={1} title={t("settings.dockRadius")} description={t("settings.dockRadiusHint")}>
        <div className="flex justify-center pt-1">
          <RadialDial label={t("settings.radius")} value={s.dockRadius ?? 22} min={8} max={34} step={1} format={(v) => `${Math.round(v)}px`} onChange={(dockRadius) => update((x) => ({ ...x, dockRadius }))} />
        </div>
      </Section>
      <Section span={1} title={t("settings.refraction")} description={glassTheme ? t("settings.refractionHint") : t("settings.frostHint")}>
        <div className="flex justify-center pt-1">
          <RadialDial
            label={t("settings.intensity")}
            value={Math.round((s.glassRefraction ?? 1) * 100)}
            min={50}
            max={200}
            step={5}
            disabled={!glassTheme}
            format={(v) => formatPercent(v)}
            onChange={(v) => update((x) => ({ ...x, glassRefraction: v / 100 }))}
          />
        </div>
      </Section>
      <Section title={t("settings.surface")} description={t("settings.surfaceDesc")}>
        <Row label={t("sysmenu.ambiance")} hint={t("settings.ambianceHintUi")}>
          <Toggle label={t("sysmenu.ambiance")} checked={s.musicAmbiance} onChange={(v) => update((x) => ({ ...x, musicAmbiance: v }))} />
        </Row>
        <Row label={t("sysmenu.clear")} hint={t("settings.clearHint")}>
          <Toggle label={t("sysmenu.clear")} checked={s.clearMode} onChange={(v) => update((x) => ({ ...x, clearMode: v }))} />
        </Row>
        <Row label={t("settings.dockHeight")} hint={`${SIZES[s.size].height}px`}>
          <Segmented value={s.size} options={SIZE_ORDER.map((id) => ({ value: id, label: t(`size.${id}`) }))} onChange={(size) => update((x) => ({ ...x, size }))} />
        </Row>
        <Row label={t("settings.glassTint")} hint={t("settings.glassTintHint")}>
          <div className="flex gap-1.5" role="radiogroup" aria-label={t("settings.glassTint")}>
            {GLASS_TINT_ORDER.map((id) => (
              <button
                key={id}
                role="radio"
                aria-checked={(s.glassTint ?? "clear") === id}
                aria-label={t(`tint.${id}`)}
                title={t(`tint.${id}`)}
                className="lb-focus grid place-items-center rounded-full border-none p-[2px]"
                style={{ background: "transparent", boxShadow: (s.glassTint ?? "clear") === id ? "0 0 0 2px var(--lb-accent)" : undefined }}
                onClick={() => update((x) => ({ ...x, glassTint: id }))}
              >
                <TintDrop colors={GLASS_TINTS[id]} size={22} />
              </button>
            ))}
          </div>
        </Row>
        <Row label={t("settings.accent")}>
          <input type="color" aria-label={t("settings.accent")} value={s.accent} onChange={(e) => update((x) => ({ ...x, accent: e.target.value }))} className="h-7 w-10 cursor-pointer rounded border-none bg-transparent" />
        </Row>
      </Section>
    </Bento>
  );
}

/** The dock's app icons in order, with move buttons (keyboard alternative to dragging them on the dock). */
function AppOrderSection({ s }: { s: Settings }) {
  const { t } = useI18n();
  const apps = useAppList("settings");
  const ordered = orderApps(apps, s.appOrder ?? []);
  const max = s.appsMax ?? 0;
  const move = (from: number, to: number) => update((x) => ({ ...x, appOrder: moveId(ordered.map((a) => a.id), from, to) }));
  const arrow = "lgs-btn lb-focus flex h-7 w-7 items-center justify-center rounded-full border-none disabled:opacity-35";
  return (
    <Section
      title={t("settings.appOrder")}
      description={t("settings.appOrderHint")}
      aside={
        <button className="lgs-btn lb-focus shrink-0 rounded-full border-none px-2.5 py-1 text-[11.5px] font-semibold disabled:opacity-40" disabled={!s.appOrder?.length} onClick={() => update((x) => ({ ...x, appOrder: [] }))}>
          {t("settings.appOrderReset")}
        </button>
      }
    >
      {ordered.length === 0 && <div className="py-2 text-[12px] lb-muted">{t("apps.none")}</div>}
      <ol className="m-0 flex list-none flex-col gap-0.5 p-0">
        {ordered.map((a, i) => (
          <li key={a.id} className="flex items-center gap-2.5 rounded-lg px-1 py-1" style={{ opacity: max > 0 && i >= max ? 0.45 : 1 }}>
            <span className="w-5 shrink-0 text-end text-[11px] tabular-nums lb-muted">{i + 1}</span>
            <AppIcon iconKey={a.iconKey} size={20} />
            <span className="min-w-0 flex-1 truncate text-[12.5px]">{a.name}</span>
            <button className={arrow} disabled={i === 0} aria-label={t("settings.moveUp", { name: a.name })} title={t("settings.moveUp", { name: a.name })} onClick={() => move(i, i - 1)}>
              <ArrowUp size={14} strokeWidth={2.4} />
            </button>
            <button className={arrow} disabled={i === ordered.length - 1} aria-label={t("settings.moveDown", { name: a.name })} title={t("settings.moveDown", { name: a.name })} onClick={() => move(i, i + 1)}>
              <ArrowDown size={14} strokeWidth={2.4} />
            </button>
          </li>
        ))}
      </ol>
    </Section>
  );
}

function WidgetsTab({ s }: { s: Settings }) {
  const { t } = useI18n();
  const p = s.providers;
  const [weatherSearch, setWeatherSearch] = useState(false);
  const [prayerSearch, setPrayerSearch] = useState(false);
  const num = (v: string, fallback: number) => (Number.isFinite(Number(v)) && v.trim() !== "" ? Number(v) : fallback);
  const prayerPlace = s.prayer.source === "mawaqit" ? s.prayer.mosqueName || s.prayer.mosqueSlug : s.prayer.city;
  const methodLabel = PRAYER_METHODS.find((m) => m.id === s.prayer.method)?.label ?? String(s.prayer.method);
  return (
    <Bento>
      <Section
        title={t("settings.addWidgets")}
        description={t("settings.addWidgetsDesc")}
        aside={
          <button data-testid="settings-add-widgets" className="lgs-primary lb-focus flex shrink-0 items-center gap-1.5 rounded-full border-none px-3.5 py-1.5 text-[12px] font-semibold" onClick={() => void ipc.openWindow("picker").catch(() => undefined)}>
            <LayoutGrid size={13} strokeWidth={2.4} /> {t("menu.addWidgets")}
          </button>
        }
      >
        <Row label={t("settings.appsScope")} hint={t("settings.appsScopeHint")}>
          <Segmented
            value={s.appsScope ?? "all"}
            options={[
              { value: "all", label: t("settings.appsScope.all") },
              { value: "monitor", label: t("settings.appsScope.monitor") },
            ]}
            onChange={(appsScope) => update((x) => ({ ...x, appsScope }))}
          />
        </Row>
        <Row label={t("settings.appsMax")} hint={t("settings.appsMaxHint")}>
          <Segmented
            value={String(s.appsMax ?? 0)}
            options={["0", "4", "6", "8", "10", "12"].map((v) => ({ value: v, label: v === "0" ? t("settings.appsMax.all") : v }))}
            onChange={(v) => update((x) => ({ ...x, appsMax: Number(v) }))}
          />
        </Row>
        <Row label={t("settings.appVolumeStep")} hint={t("settings.appVolumeStepHint")}>
          <Segmented
            value={String(s.appVolumeStep ?? 5)}
            options={APP_VOLUME_STEPS.map((v) => ({ value: String(v), label: formatPercent(v) }))}
            onChange={(v) => update((x) => ({ ...x, appVolumeStep: Number(v) }))}
          />
        </Row>
      </Section>
      <AppOrderSection s={s} />
      <Section
        span={1}
        title={t("settings.weather")}
        description={t("settings.weatherDesc")}
        aside={
          <button className="lgs-btn lb-focus shrink-0 rounded-full border-none px-2.5 py-1 text-[11.5px] font-semibold" style={{ color: "var(--set-accent)" }} onClick={() => setWeatherSearch((v) => !v)}>
            {weatherSearch ? t("common.done") : t("weather.change")}
          </button>
        }
      >
        {weatherSearch ? (
          <CitySearch onDone={() => setWeatherSearch(false)} />
        ) : (
          <>
            <Row label={p.weatherCity || "–"} hint={`${p.weatherLatitude.toFixed(2)}, ${p.weatherLongitude.toFixed(2)}`}>
              <span />
            </Row>
            <Row label={t("settings.units")}>
              <Segmented value={p.weatherFahrenheit ? "f" : "c"} options={[{ value: "c", label: "°C" }, { value: "f", label: "°F" }]} onChange={(v) => update((x) => ({ ...x, providers: { ...x.providers, weatherFahrenheit: v === "f" } }))} />
            </Row>
          </>
        )}
      </Section>
      <Section
        span={1}
        title={t("prayer.name")}
        description={prayerPlace ? `${prayerPlace}${s.prayer.source === "city" ? ` · ${methodLabel}` : " · Mawaqit"}` : t("prayer.setup")}
        aside={
          <button className="lgs-btn lb-focus shrink-0 rounded-full border-none px-2.5 py-1 text-[11.5px] font-semibold" style={{ color: "var(--set-accent)" }} onClick={() => setPrayerSearch((v) => !v)}>
            {prayerSearch ? t("common.done") : t("weather.change")}
          </button>
        }
      >
        {prayerSearch ? <PrayerPlacePicker prefs={s.prayer} onDone={() => setPrayerSearch(false)} /> : <div className="pt-1"><PrayerAlertControls prefs={s.prayer} /></div>}
      </Section>
      <Section title={t("settings.worldClocks")} description={t("settings.worldClocksDesc")}>
        {s.worldClocks.map((c, i) => (
          <Row key={i} label={t("settings.clockN", { n: i + 1 })}>
            <CommitInput width={70} value={c.label} onCommit={(v) => update((x) => ({ ...x, worldClocks: x.worldClocks.map((w, j) => (j === i ? { ...w, label: v.slice(0, 4).toUpperCase() } : w)) }))} />
            <CommitInput width={170} value={c.timeZone} onCommit={(v) => update((x) => ({ ...x, worldClocks: x.worldClocks.map((w, j) => (j === i ? { ...w, timeZone: v.trim() } : w)) }))} />
          </Row>
        ))}
      </Section>
      <Section title={t("settings.pomodoro")}>
        <Row label={t("settings.pomodoroMinutes")}>
          <CommitInput type="number" width={70} value={s.pomodoroFocusMinutes} onCommit={(v) => update((x) => ({ ...x, pomodoroFocusMinutes: Math.max(1, Math.round(num(v, 25))) }))} />
          <CommitInput type="number" width={70} value={s.pomodoroBreakMinutes} onCommit={(v) => update((x) => ({ ...x, pomodoroBreakMinutes: Math.max(1, Math.round(num(v, 5))) }))} />
        </Row>
      </Section>
    </Bento>
  );
}

interface SecretField {
  name: string;
  label: TranslationKey;
  hint?: string;
}

interface AccountSpec {
  id: ProviderId;
  name: string;
  fields: SecretField[];
  note?: TranslationKey;
  /** One-click sign-in through the provider's official CLI. */
  signIn?: AccountStatus["provider"];
}

const AI_ACCOUNTS: AccountSpec[] = [
  {
    id: "claude",
    name: "Claude",
    fields: [
      { name: "claude_session_key", label: "account.claude.session", hint: "sk-ant-sid…" },
      { name: "claude_oauth_token", label: "account.claude.oauth" },
    ],
    note: "account.claude.note",
    signIn: "claude",
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    fields: [
      { name: "chatgpt_access_token", label: "account.chatgpt.token" },
      { name: "chatgpt_account_id", label: "account.chatgpt.account" },
    ],
    note: "account.chatgpt.note",
    signIn: "chatgpt",
  },
  {
    id: "gemini",
    name: "Gemini",
    fields: [
      { name: "gemini_oauth_token", label: "account.gemini.token" },
      { name: "gemini_project_id", label: "account.gemini.project" },
    ],
    signIn: "gemini",
  },
  { id: "grok", name: "Grok (xAI)", fields: [{ name: "xai_management_key", label: "account.grok.key" }, { name: "xai_team_id", label: "account.grok.team" }] },
  { id: "deepseek", name: "DeepSeek", fields: [{ name: "deepseek_api_key", label: "account.apiKey" }] },
  { id: "glm", name: "GLM (Z.ai)", fields: [{ name: "glm_api_key", label: "account.glm.key" }] },
];

const OTHER_ACCOUNTS: AccountSpec[] = [
  { id: "stripe", name: "Stripe", fields: [{ name: "stripe_api_key", label: "account.stripe.key", hint: "rk_live_…" }] },
  { id: "polar", name: "Polar", fields: [{ name: "polar_access_token", label: "account.polar.token" }] },
  { id: "dodo", name: "Dodo Payments", fields: [{ name: "dodo_api_key", label: "account.apiKey" }] },
  { id: "datafast", name: "DataFast", fields: [{ name: "datafast_api_key", label: "account.datafast.key", hint: "df_…" }] },
  { id: "gmail", name: "Gmail", fields: [{ name: "gmail_oauth_token", label: "account.gmail.oauth" }, { name: "gmail_app_password", label: "account.gmail.appPassword" }] },
  { id: "x", name: "X", fields: [{ name: "x_bearer_token", label: "account.x.token" }] },
  { id: "youtube", name: "YouTube", fields: [{ name: "youtube_api_key", label: "account.youtube.key" }] },
  { id: "instagram", name: "Instagram", fields: [{ name: "instagram_access_token", label: "account.instagram.token" }] },
  { id: "github", name: "GitHub", fields: [{ name: "github_token", label: "account.github.token" }] },
];

const CAPABILITY_LABEL: Record<Capability, TranslationKey> = {
  "clipboard:read": "cap.clipboard",
  "system:audio": "cap.audio",
  "system:display": "cap.display",
  "system:power": "cap.power",
  "system:windows": "cap.windows",
  "system:network": "cap.network",
  "system:devices": "cap.devices",
  "fs:read": "cap.files",
  "fs:appdata": "cap.localData",
  "network:fetch": "cap.internet",
  "account:token": "cap.account",
};

/** A recipe's dock in miniature: one bar per widget, sized by its span (the apps strip in the accent). */
function RecipeStrip({ layout }: { layout: Recipe["layout"] }) {
  const width = (span: string, id: string) => (span === "auto" ? (id === "apps" ? 34 : 8) : span === "1x1" ? 8 : span === "2x1" ? 16 : 24);
  return (
    <span className="flex h-4 shrink-0 items-center gap-[3px] rounded-full px-1" style={{ background: "color-mix(in oklch, var(--lb-text) 6%, transparent)", boxShadow: "inset 0 0 0 1px color-mix(in oklch, var(--lb-text) 10%, transparent)" }} aria-hidden="true">
      {layout.slice(0, 14).map((item, i) => (
        <span key={i} className="h-2 rounded-full" style={{ width: width(item.span, item.widgetId), background: item.widgetId === "apps" ? "var(--set-accent)" : "color-mix(in oklch, var(--lb-text) 34%, transparent)" }} />
      ))}
    </span>
  );
}

/** Settings › Modules: recipes (starter presets, import / export `.orbit-recipe.json`) and the module list
 *  (switch a widget module off: it leaves the dock and the picker, its place in the layout is kept). */
function ModulesTab({ s }: { s: Settings }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [pending, setPending] = useState<Recipe | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [filter, setFilter] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);
  const disabled = s.disabledModules ?? [];
  const recipeName = (r: Recipe & { id?: string }) => (r.id ? i18n.td(`recipes.${r.id}.name`, r.name) : r.name || t("recipes.untitled"));

  const importFile = async (file: File) => {
    try {
      setPending(parseRecipe(await file.text(), (id) => getWidget(id)?.sizes));
      setNote(null);
    } catch (e) {
      const code = errorMessage(e);
      setNote({ text: i18n.td(`recipes.error.${code}`, t("recipes.error.format")), error: true });
    }
  };
  const apply = async (recipe: Recipe) => {
    setPending(null);
    try {
      if (recipe.layout.length) await ipc.saveLayout(recipe.layout.map((l) => newInstance(l.widgetId, l.span)));
      await patchSettings((x) => applyRecipeSettings(x, recipe));
      setNote({ text: t("recipes.applied", { name: recipeName(recipe) }) });
    } catch (e) {
      setNote({ text: errorMessage(e), error: true });
    }
  };
  const exportCurrent = async () => {
    try {
      const name = t("recipes.myDock");
      const layout = sanitizeLayout(await ipc.getLayout());
      const path = await ipc.exportRecipe(name, recipeFrom(name, "", s, layout));
      setNote({ text: t("recipes.exported", { path }) });
    } catch (e) {
      setNote({ text: errorMessage(e), error: true });
    }
  };
  const toggleModule = (id: string, on: boolean) =>
    update((x) => {
      const rest = (x.disabledModules ?? []).filter((d) => d !== id);
      return { ...x, disabledModules: on ? rest : [...rest, id] };
    });

  const q = filter.trim();
  const shown = q ? searchWidgets(q, "All", i18n) : WIDGETS;
  return (
    <Bento>
      <Section
        title={t("recipes.title")}
        description={t("recipes.desc")}
        aside={
          <span className="flex shrink-0 gap-1.5">
            <button className="lgs-btn lb-focus flex items-center gap-1.5 rounded-full border-none px-3 py-1 text-[12px] font-semibold" onClick={() => fileRef.current?.click()}>
              <Upload size={12} strokeWidth={2.4} /> {t("recipes.import")}
            </button>
            <button className="lgs-btn lb-focus flex items-center gap-1.5 rounded-full border-none px-3 py-1 text-[12px] font-semibold" onClick={() => void exportCurrent()}>
              <Download size={12} strokeWidth={2.4} /> {t("recipes.export")}
            </button>
          </span>
        }
      >
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void importFile(f);
          }}
        />
        {note && (
          <div className="text-[11.5px]" style={{ color: note.error ? "var(--lb-red)" : "var(--lb-muted)", overflowWrap: "anywhere" }} role="status">
            {note.text}
          </div>
        )}
        {pending && (
          <div className="flex items-center gap-3 rounded-[14px] px-3 py-2.5" style={{ background: "color-mix(in srgb, var(--set-accent) 14%, transparent)", boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--set-accent) 45%, transparent)" }} role="alertdialog" aria-label={t("recipes.confirmTitle", { name: recipeName(pending) })}>
            <RecipeStrip layout={pending.layout} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12.5px] font-semibold">{t("recipes.confirmTitle", { name: recipeName(pending) })}</div>
              <div className="text-[11px] lb-muted">{t("recipes.confirmHint")}</div>
            </div>
            <button className="lb-focus border-none bg-transparent px-1 text-[12px] lb-muted" onClick={() => setPending(null)}>
              {t("sysmenu.cancel")}
            </button>
            <button className="lgs-primary lb-focus rounded-full border-none px-3.5 py-1.5 text-[12px] font-semibold" onClick={() => void apply(pending)} autoFocus>
              {t("recipes.apply")}
            </button>
          </div>
        )}
        {STARTER_RECIPES.map((r) => (
          <div key={r.id} data-setting={recipeName(r)} className="flex items-center gap-3 border-0 border-t border-solid py-2.5 first:border-t-0" style={{ borderColor: "var(--g-hair)" }}>
            <RecipeStrip layout={r.layout} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12.5px]">{recipeName(r)}</div>
              <div className="text-[11px] lb-muted">{i18n.td(`recipes.${r.id}.desc`, r.description)}</div>
            </div>
            <button className="lgs-btn lb-focus shrink-0 rounded-full border-none px-3 py-1 text-[12px] font-semibold" style={{ color: "var(--set-accent)" }} onClick={() => setPending(r)}>
              {t("recipes.apply")}
            </button>
          </div>
        ))}
      </Section>

      <Section
        title={t("modules.title")}
        description={t("modules.desc", { on: WIDGETS.length - disabled.length, total: WIDGETS.length })}
        aside={
          <label className="lgs-seg flex h-8 w-[190px] shrink-0 items-center gap-2 rounded-full px-3">
            <Search size={13} className="shrink-0 lb-muted" />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("modules.filter")} aria-label={t("modules.filter")} className="min-w-0 flex-1 border-none bg-transparent text-[12px] outline-none" style={{ color: "var(--lb-text)" }} />
          </label>
        }
      >
        {CATEGORIES.map((category) => {
          const defs = shown.filter((d) => d.category === category);
          if (defs.length === 0) return null;
          return (
            <div key={category} className="pt-1.5">
              <div className="pb-0.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] lb-faint">{categoryLabel(category, i18n)}</div>
              {defs.map((def) => {
                const Icon = def.icon;
                const on = !disabled.includes(def.id);
                return (
                  <div key={def.id} data-testid={`module-${def.id}`} className="flex items-center gap-3 border-0 border-t border-solid py-2 first:border-t-0" style={{ borderColor: "var(--g-hair)", opacity: on ? 1 : 0.62 }}>
                    <Icon size={16} strokeWidth={2.2} className="shrink-0" style={{ color: on ? "var(--set-accent)" : "var(--lb-muted)" }} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12.5px]">{widgetName(def, i18n)}</div>
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        {(def.capabilities ?? []).length === 0 ? (
                          <span className="text-[10.5px] lb-faint">{t("cap.none")}</span>
                        ) : (
                          (def.capabilities ?? []).map((c) => (
                            <span key={c} className="rounded-full px-1.5 text-[10px] leading-[16px]" style={{ background: "color-mix(in oklch, var(--lb-text) 7%, transparent)", boxShadow: "inset 0 0 0 1px color-mix(in oklch, var(--lb-text) 10%, transparent)", color: "var(--lb-muted)" }}>
                              {t(CAPABILITY_LABEL[c])}
                            </span>
                          ))
                        )}
                      </div>
                    </div>
                    <Toggle label={widgetName(def, i18n)} checked={on} onChange={(v) => toggleModule(def.id, v)} />
                  </div>
                );
              })}
            </div>
          );
        })}
      </Section>
    </Bento>
  );
}

function SecretInput({ field, isSet, onSaved }: { field: SecretField; isSet: boolean; onSaved: (names: string[]) => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const save = async (v: string) => {
    setStatus("saving");
    try {
      onSaved(await ipc.setSecret(field.name, v));
      setValue("");
      setStatus("saved");
      window.setTimeout(() => setStatus("idle"), 1500);
    } catch (err) {
      setError(errorMessage(err));
      setStatus("error");
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="w-[230px] shrink-0 truncate text-[12px] lb-muted" title={t(field.label)}>{t(field.label)}</span>
        <input
          type="password"
          value={value}
          placeholder={isSet ? t("settings.secret.stored") : field.hint ?? t("settings.secret.paste")}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && value && void save(value)}
          className="lb-focus min-w-0 flex-1 rounded-lg border-none px-2.5 py-1.5 text-[12px] outline-none"
          style={{ background: "var(--lb-track)" }}
        />
        <button
          className="lgs-primary lb-focus rounded-lg border-none px-2.5 py-1.5 text-[12px] font-semibold"
          style={{ opacity: value ? 1 : 0.5 }}
          disabled={!value || status === "saving"}
          onClick={() => void save(value)}
        >
          {status === "saved" ? <Check size={13} /> : t("common.save")}
        </button>
        {isSet && (
          <button className="lb-icon-btn h-7 w-7" title={t("common.remove")} onClick={() => void save("")}>
            <X size={13} />
          </button>
        )}
      </div>
      {status === "error" && <div className="text-[11px]" style={{ color: "var(--lb-red)" }}>{error}</div>}
    </div>
  );
}

function ProviderBadge({ id }: { id: ProviderId }) {
  const { t } = useI18n();
  const result = useHub((s) => s.providers[id]);
  const [busy, setBusy] = useState(false);
  const status = result?.status ?? "loading";
  const color = status === "ok" ? "var(--lb-green)" : status === "error" ? "var(--lb-amber)" : status === "simulated" ? "var(--lb-purple)" : "var(--lb-faint)";
  const label = status === "loading" ? "…" : t(`settings.status.${status}`);
  return (
    <div className="flex items-center gap-1.5">
      <span className="flex items-center gap-1 text-[11px]" style={{ color }} title={result?.error ?? undefined}>
        {status === "ok" ? <CheckCircle2 size={12} /> : status === "error" ? <AlertTriangle size={12} /> : null}
        {label}
      </span>
      <button
        className="lb-icon-btn h-6 w-6"
        title={t("settings.refreshNow")}
        onClick={() => {
          setBusy(true);
          void ipc.refreshProvider(id).finally(() => setBusy(false));
        }}
      >
        <RefreshCw size={11} className={busy ? "animate-spin" : ""} />
      </button>
    </div>
  );
}

const SIGN_IN_LABEL: Record<AccountStatus["provider"], TranslationKey> = {
  claude: "account.signIn.claude",
  chatgpt: "account.signIn.chatgpt",
  gemini: "account.signIn.gemini",
};

/** « Se connecter avec … »: opens the official CLI sign-in, then shows « Connecté » once the
 *  credentials it writes are picked up (`account:connected`). */
function SignIn({ provider, names }: { provider: AccountStatus["provider"]; names: string[] }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const settings = useSettings();
  const useCli = settings?.providers.useLocalCliCredentials;
  const providerStatus = useHub((s) => s.providers[provider]?.status);

  useEffect(() => {
    let alive = true;
    void ipc.accountStatus(provider).then((st) => alive && setStatus(st)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [provider, names, useCli, providerStatus]);

  useEffect(
    () =>
      subscribe("account:connected", (st) => {
        if (st.provider !== provider) return;
        setStatus(st);
        setWaiting(false);
      }),
    [provider],
  );

  const signIn = () => {
    setError(null);
    setWaiting(true);
    ipc.accountLogin(provider).catch((e) => {
      setWaiting(false);
      setError(errorMessage(e));
    });
  };

  const connected = !!status?.connected;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          data-testid={`sign-in-${provider}`}
          className={`${connected ? "lgs-btn" : "lgs-primary"} lb-focus flex items-center gap-1.5 rounded-lg border-none px-3 py-1.5 text-[12px] font-semibold`}
          disabled={waiting}
          onClick={signIn}
        >
          {waiting ? <RefreshCw size={13} className="animate-spin" /> : <LogIn size={13} />}
          {t(SIGN_IN_LABEL[provider])}
        </button>
        {connected && (
          <span data-testid={`connected-${provider}`} className="flex min-w-0 items-center gap-1 text-[12px] font-semibold" style={{ color: "var(--lb-green)" }}>
            <CheckCircle2 size={13} className="shrink-0" />
            <span className="truncate">
              {t("account.connected")}
              <span className="font-normal lb-faint">
                {" · "}
                {status?.detail ? `${status.detail} · ` : ""}
                {status?.source === "manual" ? t("account.viaManual") : t("account.viaCli")}
              </span>
            </span>
          </span>
        )}
      </div>
      <div className="text-[11px] lb-faint">
        {waiting ? t("account.waiting") : t("account.signInHint")}
        {status && !status.cliInstalled && !connected ? ` ${t("account.viaNpx")}` : ""}
      </div>
      {error && <div className="text-[11px]" style={{ color: "var(--lb-red)" }}>{error}</div>}
      <div className="mt-1 text-[11px] lb-muted">{t("account.manualFields")}</div>
    </div>
  );
}

function AccountCard({ spec, names, setNames }: { spec: AccountSpec; names: string[]; setNames: (n: string[]) => void }) {
  const { t } = useI18n();
  const error = useHub((s) => s.providers[spec.id]?.error);
  const status = useHub((s) => s.providers[spec.id]?.status);
  return (
    <div className="flex flex-col gap-2 rounded-lg p-3" style={{ background: "var(--lb-card)" }}>
      <div className="flex items-center gap-2">
        <BrandGlyph id={spec.id} size={22} />
        <span className="flex-1 font-semibold">{spec.name}</span>
        <ProviderBadge id={spec.id} />
      </div>
      {spec.signIn && <SignIn provider={spec.signIn} names={names} />}
      {spec.fields.map((f) => (
        <SecretInput key={f.name} field={f} isSet={names.includes(f.name)} onSaved={setNames} />
      ))}
      {status === "error" && error && <div className="text-[11px]" style={{ color: "var(--lb-amber)" }}>{error}</div>}
      {spec.note && <div className="text-[11px] lb-faint">{t(spec.note)}</div>}
    </div>
  );
}

function AccountsTab({ s }: { s: Settings }) {
  const { t } = useI18n();
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => void ipc.getSecretNames().then(setNames), []);
  return (
    <Bento>
      <div className="flex items-center gap-2 rounded-[14px] px-3 py-2 text-[12px]" style={{ background: "rgba(48,209,88,0.12)", gridColumn: "1 / -1" }}>
        <Lock size={14} className="shrink-0" style={{ color: "var(--lb-green)" }} />
        {t("settings.keysNotice")}
      </div>
      <Section title={t("settings.aiLimits")}>
        <Row label={t("settings.localCli")} hint={t("settings.localCliHint")}>
          <Toggle label={t("settings.localCli")} checked={s.providers.useLocalCliCredentials} onChange={(v) => update((x) => ({ ...x, providers: { ...x.providers, useLocalCliCredentials: v } }))} />
        </Row>
        {AI_ACCOUNTS.map((a) => (
          <AccountCard key={a.id} spec={a} names={names} setNames={setNames} />
        ))}
      </Section>
      <Section title={t("settings.otherAccounts")}>
        {OTHER_ACCOUNTS.map((a) => (
          <AccountCard key={a.id} spec={a} names={names} setNames={setNames} />
        ))}
      </Section>
    </Bento>
  );
}

function CalendarTab() {
  const { t } = useI18n();
  const [names, setNames] = useState<string[]>([]);
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const result = useHub((s) => s.providers.calendar);
  useEffect(() => void ipc.getSecretNames().then(setNames), []);
  const configured = names.includes("ics_urls");
  const save = async (v: string) => {
    setError(null);
    try {
      setNames(await ipc.setSecret("ics_urls", v));
      setValue("");
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1500);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const count = (result?.data as { events?: unknown[] } | null)?.events?.length ?? 0;
  return (
    <Bento>
    <Section
      title={t("settings.ics")}
      description={t("settings.icsDesc")}
    >
      <textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={configured ? t("settings.icsStored") : "https://calendar.google.com/calendar/ical/…/basic.ics"}
        className="lb-focus lb-thin-scroll h-28 w-full resize-none rounded-lg border-none p-3 text-[12px] outline-none"
        style={{ background: "var(--lb-card)" }}
      />
      <div className="flex items-center gap-2">
        <button className="lgs-primary lb-focus rounded-lg border-none px-3 py-1.5 text-[12px] font-semibold" disabled={!value.trim()} onClick={() => void save(value)}>
          {saved ? t("common.saved") : t("settings.saveFeeds")}
        </button>
        {configured && (
          <button className="lgs-btn lb-focus rounded-lg border-none px-3 py-1.5 text-[12px]" onClick={() => void save("")}>
            {t("settings.removeFeeds")}
          </button>
        )}
        <span className="ms-auto text-[12px] lb-muted">
          {result?.status === "ok" && t("settings.upcomingEvents", { count })}
          {result?.status === "simulated" && t("settings.simulationMode")}
          {result?.status === "error" && <span style={{ color: "var(--lb-amber)" }}>{result.error}</span>}
        </span>
        <ProviderBadge id="calendar" />
      </div>
      {error && <div className="text-[11px]" style={{ color: "var(--lb-red)" }}>{error}</div>}
    </Section>
    </Bento>
  );
}

function IntegrationsTab({ s }: { s: Settings }) {
  const { t } = useI18n();
  const p = s.providers;
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => void ipc.getSecretNames().then(setNames), []);
  const setP = (patch: Partial<Settings["providers"]>) => update((x) => ({ ...x, providers: { ...x.providers, ...patch } }));
  const num = (v: string, fallback: number) => (Number.isFinite(Number(v)) && v.trim() !== "" ? Number(v) : fallback);
  return (
    <Bento>
      <Section title={t("settings.handles")}>
        <Row label={t("settings.leetcodeUser")}><CommitInput value={p.leetcodeUsername} onCommit={(v) => setP({ leetcodeUsername: v.trim() })} /></Row>
        <Row label={t("settings.githubUser")} hint={t("settings.githubUserHint")}><CommitInput value={p.githubUsername} onCommit={(v) => setP({ githubUsername: v.trim() })} /></Row>
        <Row label={t("settings.xHandle")}><CommitInput value={p.xUsername} placeholder="@handle" onCommit={(v) => setP({ xUsername: v.trim() })} /></Row>
        <Row label={t("settings.youtubeChannel")} hint={t("settings.youtubeChannelHint")}><CommitInput value={p.youtubeChannelId} onCommit={(v) => setP({ youtubeChannelId: v.trim() })} /></Row>
        <Row label={t("settings.instagramId")} hint={t("settings.instagramIdHint")}><CommitInput value={p.instagramUserId} onCommit={(v) => setP({ instagramUserId: v.trim() })} /></Row>
        <Row label={t("settings.tiktokHandle")} hint={t("settings.tiktokHandleHint")}><CommitInput value={p.tiktokUsername ?? ""} placeholder="@handle" onCommit={(v) => setP({ tiktokUsername: v.trim() })} /></Row>
        <Row label={t("settings.gmailAddress")} hint={t("settings.gmailAddressHint")}><CommitInput value={p.gmailAddress} onCommit={(v) => setP({ gmailAddress: v.trim() })} /></Row>
      </Section>
      <Section title={t("settings.apiCounter")} description={t("settings.apiCounterDesc")}>
        <Row label={t("settings.endpointUrl")}><CommitInput width={280} value={p.apiCounterUrl} placeholder="https://api.example.com/stats" onCommit={(v) => setP({ apiCounterUrl: v.trim() })} /></Row>
        <Row label={t("settings.jsonPath")}><CommitInput value={p.apiCounterJsonPath} placeholder="data.count" onCommit={(v) => setP({ apiCounterJsonPath: v.trim() })} /></Row>
        <Row label={t("settings.label")}><CommitInput value={p.apiCounterLabel} onCommit={(v) => setP({ apiCounterLabel: v })} /></Row>
        <div className="rounded-lg p-3" style={{ background: "var(--lb-card)" }}>
          <SecretInput field={{ name: "api_counter_token", label: "settings.bearerToken" }} isSet={names.includes("api_counter_token")} onSaved={setNames} />
        </div>
      </Section>
      <Section title={t("settings.goals")}>
        <Row label={t("settings.revenueGoal")} hint={t("settings.revenueGoalHint")}><CommitInput type="number" width={110} value={p.revenueGoal} onCommit={(v) => setP({ revenueGoal: num(v, p.revenueGoal) })} /></Row>
        <Row label={t("settings.deepseekBudget")} hint={t("settings.deepseekBudgetHint")}><CommitInput type="number" width={110} value={p.deepseekBudget} onCommit={(v) => setP({ deepseekBudget: num(v, p.deepseekBudget) })} /></Row>
        <Row label={t("settings.grokBudget")}><CommitInput type="number" width={110} value={p.grokBudget} onCommit={(v) => setP({ grokBudget: num(v, p.grokBudget) })} /></Row>
      </Section>
    </Bento>
  );
}

function TestButton({ rule }: { rule: keyof AutomationSettings }) {
  const { t } = useI18n();
  const [result, setResult] = useState<string | null>(null);
  useEffect(
    () =>
      subscribe("automation:test-result", (r) => {
        if (r.rule === rule) {
          setResult(r.message);
          window.setTimeout(() => setResult(null), 3000);
        }
      }),
    [rule],
  );
  return (
    <div className="flex items-center gap-2">
      {result && <span className="text-[11px] lb-muted">{result}</span>}
      <button className="lgs-btn lb-focus rounded-lg border-none px-2.5 py-1 text-[12px]" onClick={() => void broadcast("automation:test", { rule })}>
        {t("common.test")}
      </button>
    </div>
  );
}

function AutomationsTab({ s }: { s: Settings }) {
  const { t } = useI18n();
  const a = s.automations;
  const setA = (patch: Partial<AutomationSettings>) => update((x) => ({ ...x, automations: { ...x.automations, ...patch } }));
  return (
    <Bento>
      <Section title={t("settings.rule1")} description={t("settings.rule1Desc")}>
        <Row label={t("common.enabled")}>
          <TestButton rule="preMeetingPause" />
          <Toggle label={t("common.enabled")} checked={a.preMeetingPause.enabled} onChange={(v) => setA({ preMeetingPause: { ...a.preMeetingPause, enabled: v } })} />
        </Row>
        <Row label={t("settings.minutesBefore")}>
          <CommitInput type="number" width={70} value={a.preMeetingPause.minutes} onCommit={(v) => setA({ preMeetingPause: { ...a.preMeetingPause, minutes: Math.max(1, Math.min(60, Math.round(Number(v) || 2))) } })} />
        </Row>
      </Section>
      <Section title={t("settings.rule2")} description={t("settings.rule2Desc")}>
        <Row label={t("common.enabled")}>
          <TestButton rule="aiLimitWarning" />
          <Toggle label={t("common.enabled")} checked={a.aiLimitWarning.enabled} onChange={(v) => setA({ aiLimitWarning: { ...a.aiLimitWarning, enabled: v } })} />
        </Row>
        <Row label={t("settings.threshold")} hint={formatPercent(a.aiLimitWarning.thresholdPercent)}>
          <input
            type="range"
            min={50}
            max={99}
            value={a.aiLimitWarning.thresholdPercent}
            onChange={(e) => setA({ aiLimitWarning: { ...a.aiLimitWarning, thresholdPercent: Number(e.target.value) } })}
            style={{ accentColor: "var(--lb-accent)" }}
          />
        </Row>
        <Row label={t("settings.critical")} hint={formatPercent(a.aiLimitWarning.criticalPercent ?? 95)}>
          <input
            type="range"
            min={60}
            max={100}
            value={a.aiLimitWarning.criticalPercent ?? 95}
            onChange={(e) => setA({ aiLimitWarning: { ...a.aiLimitWarning, criticalPercent: Math.max(Number(e.target.value), a.aiLimitWarning.thresholdPercent + 1) } })}
            style={{ accentColor: "var(--lb-red)" }}
          />
        </Row>
        <Row label={t("settings.horizon")}>
          <CommitInput type="number" width={70} value={a.aiLimitWarning.horizonHours} onCommit={(v) => setA({ aiLimitWarning: { ...a.aiLimitWarning, horizonHours: Math.max(1, Number(v) || 24) } })} />
        </Row>
      </Section>
      <Section title={t("settings.rule3")} description={t("settings.rule3Desc")}>
        <Row label={t("common.enabled")}>
          <TestButton rule="revenueMilestone" />
          <Toggle label={t("common.enabled")} checked={a.revenueMilestone.enabled} onChange={(v) => setA({ revenueMilestone: { ...a.revenueMilestone, enabled: v } })} />
        </Row>
        <Row label={t("settings.milestones")} hint={t("settings.milestonesHint")}>
          <CommitInput
            width={240}
            value={a.revenueMilestone.milestones.join(", ")}
            onCommit={(v) =>
              setA({
                revenueMilestone: {
                  ...a.revenueMilestone,
                  milestones: v
                    .split(",")
                    .map((x) => Number(x.replace(/[^0-9.]/g, "")))
                    .filter((n) => Number.isFinite(n) && n > 0)
                    .sort((x, y) => x - y),
                },
              })
            }
          />
        </Row>
      </Section>
      <Section title={t("settings.rule4")} description={t("settings.rule4Desc")}>
        <Row label={t("common.enabled")}>
          <TestButton rule="renewalReminder" />
          <Toggle label={t("common.enabled")} checked={a.renewalReminder.enabled} onChange={(v) => setA({ renewalReminder: { ...a.renewalReminder, enabled: v } })} />
        </Row>
        <Row label={t("settings.lookAhead")}>
          <CommitInput type="number" width={70} value={a.renewalReminder.hours} onCommit={(v) => setA({ renewalReminder: { ...a.renewalReminder, hours: Math.max(1, Number(v) || 24) } })} />
        </Row>
        <Row label={t("settings.keywords")}>
          <CommitInput
            width={240}
            value={a.renewalReminder.keywords.join(", ")}
            onCommit={(v) => setA({ renewalReminder: { ...a.renewalReminder, keywords: v.split(",").map((k) => k.trim()).filter(Boolean) } })}
          />
        </Row>
      </Section>
      <Section title={t("settings.resetHistory")}>
      <Row label={t("settings.resetHistory")} hint={t("settings.resetHistoryHint")}>
        <button className="lgs-btn lb-focus rounded-lg border-none px-2.5 py-1 text-[12px]" onClick={() => void broadcast("automation:reset", null)}>
          {t("common.reset")}
        </button>
      </Row>
      </Section>
    </Bento>
  );
}

/** « CSS personnalisé » (#15): power users restyle the docks (gaps, padding, fonts, a widget by its
 * `[data-instance]`). Saved when the field loses focus; the backend caps it at 32 KB. */
function CustomCss({ value }: { value: string }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => draft !== value && update((x) => ({ ...x, customCss: draft }));
  return (
    <Section title={t("settings.customCss")} description={t("settings.customCssHint")}>
      <textarea
        data-setting={t("settings.customCss")}
        value={draft}
        maxLength={32 * 1024}
        spellCheck={false}
        rows={6}
        placeholder={".lb-pill { --lb-gap: 12px; }"}
        aria-label={t("settings.customCss")}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        className="lb-focus mt-1 w-full resize-y rounded-lg border-none px-2.5 py-2 font-mono text-[11.5px] outline-none"
        style={{ background: "var(--lb-track)", color: "var(--lb-text)" }}
      />
    </Section>
  );
}

const ISSUES_URL = "https://github.com/SV-DATCORE/datcore-orbit/issues/new";
/** GitHub refuses an issue body over 65 536 characters. */
const ISSUE_BODY_MAX = 60_000;

/** The issue body: the user's text + the redacted snapshot. Headings stay English for the maintainer. */
function reportMarkdown(what: string, steps: string, snapshot: Record<string, unknown>): string {
  const pretty = JSON.stringify(snapshot, null, 2);
  const head = ["### What happened", what.trim() || "_(not filled in)_", "", "### Steps to reproduce", steps.trim() || "_(not filled in)_", ""];
  const tail = (json: string) => ["<details><summary>System & Orbit State Snapshot</summary>", "", "```json", json, "```", "", "</details>"];
  const full = [...head, ...tail(pretty)].join("\n");
  return full.length <= ISSUE_BODY_MAX ? full : [...head, ...tail(JSON.stringify(snapshot))].join("\n");
}

type Activity = { at?: string; what?: string; times?: number };

/** « Steps to reproduce » pre-filled from the activity trail (auto-hide flapping and opening this report left out). */
function stepsFrom(snapshot: Record<string, unknown>): string {
  const trail = Array.isArray(snapshot.recentActivity) ? (snapshot.recentActivity as Activity[]) : [];
  let list = trail.filter((a) => !a.what?.startsWith("auto-hide"));
  const end = list.map((a) => a.what).lastIndexOf("menu report");
  if (end >= 0) list = list.slice(0, end > 0 && list[end - 1].what?.startsWith("right-clicked") ? end - 1 : end);
  return list
    .slice(-12)
    .map((a, i) => `${i + 1}. ${a.at ?? ""} ${a.what ?? ""}${(a.times ?? 1) > 1 ? ` (x${a.times})` : ""}`)
    .join("\n");
}

/** One request at a time: a second one (React's dev double mount) took a fresh snapshot with Settings in front over the hotkey's. */
let snapshotRequest: Promise<Record<string, unknown>> | null = null;
const requestSnapshot = () =>
  (snapshotRequest ??= ipc.bugReportSnapshot().finally(() => {
    snapshotRequest = null;
  }));

function BugReportTab() {
  const { t } = useI18n();
  const [snapshot, setSnapshot] = useState<Record<string, unknown> | null>(null);
  const [loadError, setLoadError] = useState("");
  const [what, setWhat] = useState("");
  const [steps, setSteps] = useState("");
  const [status, setStatus] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const load = () =>
      void requestSnapshot()
        .then((s) => {
          setSnapshot(s);
          setSteps((typed) => typed || stepsFrom(s));
          setLoadError("");
        })
        .catch((e) => setLoadError(errorMessage(e)));
    load();
    // Ctrl+Alt+Shift+B with Settings already open: show the snapshot it just took.
    return subscribe("settings:navigate", (tab) => tab === "report" && load());
  }, []);
  const field = "lb-focus mt-1 w-full resize-y rounded-lg border-none px-2.5 py-2 text-[12px] outline-none";
  const fieldStyle = { background: "var(--lb-track)", color: "var(--lb-text)" };

  const copyAndOpen = async () => {
    if (!snapshot) return;
    setBusy(true);
    try {
      await navigator.clipboard.writeText(reportMarkdown(what, steps, snapshot));
      const title = what.trim().split("\n")[0].slice(0, 80) || "Bug report";
      await ipc.openTarget(`${ISSUES_URL}?title=${encodeURIComponent(`[Bug] ${title}`)}`);
      setStatus({ text: t("report.copied"), failed: false });
    } catch (e) {
      setStatus({ text: t("report.failed", { error: errorMessage(e) }), failed: true });
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!snapshot) return;
    setBusy(true);
    try {
      const path = await ipc.saveBugReport(reportMarkdown(what, steps, snapshot));
      setStatus({ text: t("report.saved", { path }), failed: false });
    } catch (e) {
      setStatus({ text: t("report.failed", { error: errorMessage(e) }), failed: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Bento>
      <Section title={t("report.title")} description={t("report.desc")}>
        <label className="mt-1 text-[12px]">
          {t("report.what")}
          <textarea value={what} rows={4} maxLength={8000} placeholder={t("report.whatPlaceholder")} onChange={(e) => setWhat(e.target.value)} className={field} style={fieldStyle} />
        </label>
        <label className="mt-1 text-[12px]">
          {t("report.steps")}
          <textarea value={steps} rows={6} maxLength={8000} placeholder={t("report.stepsPlaceholder")} onChange={(e) => setSteps(e.target.value)} className={field} style={fieldStyle} />
        </label>
        <p className="m-0 text-[11px] lb-muted">{t("report.stepsAuto")}</p>
        <p className="m-0 mt-1 flex items-start gap-1.5 text-[11px] lb-muted">
          <Lock size={12} className="mt-px shrink-0" aria-hidden="true" />
          {t("report.privacy")}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button className="lgs-primary lb-focus flex items-center gap-1.5 rounded-full border-none px-3.5 py-1.5 text-[12px] font-semibold" disabled={!snapshot || busy} onClick={() => void copyAndOpen()}>
            <ClipboardCopy size={13} /> {t("report.copyOpen")}
          </button>
          <button className="lb-focus cursor-pointer border-none bg-transparent p-0 text-[12px] underline underline-offset-2" style={{ color: "var(--lb-text)" }} disabled={!snapshot || busy} onClick={() => void save()}>
            {t("report.save")}
          </button>
        </div>
        {status && (
          <p role="status" className="m-0 mt-1 text-[11.5px]" style={{ color: status.failed ? "#f87171" : undefined, overflowWrap: "anywhere" }}>
            {status.text}
          </p>
        )}
      </Section>
      <Section title={t("report.snapshot")} description={t("report.snapshotHint")}>
        {loadError ? (
          <p role="alert" className="m-0 text-[11.5px]">{t("report.failed", { error: loadError })}</p>
        ) : !snapshot ? (
          <p className="m-0 text-[11.5px] lb-muted">{t("common.loading")}</p>
        ) : (
          <details>
            <summary className="lb-focus cursor-pointer text-[12px]">{t("report.preview")}</summary>
            <pre dir="ltr" className="lb-thin-scroll m-0 mt-2 max-h-[320px] overflow-auto rounded-lg p-2.5 font-mono text-[10.5px] leading-snug" style={{ background: "var(--lb-track)" }}>
              {JSON.stringify(snapshot, null, 2)}
            </pre>
          </details>
        )}
      </Section>
    </Bento>
  );
}

function AdvancedTab({ s }: { s: Settings }) {
  const { t } = useI18n();
  const [glass, setGlass] = useState("");
  useEffect(() => {
    const load = () => void ipc.getGlassStatus().then(setGlass);
    load();
    const t = window.setInterval(load, 2000);
    return () => window.clearInterval(t);
  }, []);
  return (
    <Bento>
      <Section title={t("settings.testing")}>
        <Row label={t("settings.setupGuide")} hint={t("settings.setupGuideHint")}>
          <button
            className="lgs-btn lb-focus flex items-center gap-1 rounded-lg border-none px-2.5 py-1 text-[12px]"
            onClick={() => void ipc.openWindow("setup").then(() => ipc.closeWindow("settings")).catch(() => undefined)}
          >
            <RefreshCw size={12} /> {t("settings.replaySetup")}
          </button>
        </Row>
        <Row label={t("settings.simulation")} hint={t("settings.simulationHint")}>
          <Toggle label={t("settings.simulation")} checked={s.simulation} onChange={(v) => update((x) => ({ ...x, simulation: v }))} />
        </Row>
        <Row label={t("settings.dnd")} hint={t("settings.dndHint")}>
          <Toggle label={t("settings.dnd")} checked={s.doNotDisturb} onChange={(v) => update((x) => ({ ...x, doNotDisturb: v }))} />
        </Row>
      </Section>
      <Section title={t("settings.data")}>
        <Row label={t("settings.pollMinutes")}>
          <CommitInput type="number" width={70} value={s.providers.pollMinutes} onCommit={(v) => update((x) => ({ ...x, providers: { ...x.providers, pollMinutes: Math.max(1, Math.min(120, Math.round(Number(v) || 5))) } }))} />
        </Row>
        <Row label={t("settings.storage")} hint={t("settings.storageHint")}>
          <span className="text-[11.5px] lb-muted">%APPDATA%\datcore-orbit\orbit.db</span>
        </Row>
        <Row label={t("settings.glassCapture")} hint={t("settings.glassCaptureHint")}>
          <span className="max-w-[260px] truncate text-[11.5px] lb-muted" title={glass}>{glass || "–"}</span>
        </Row>
      </Section>
      <CustomCss value={s.customCss ?? ""} />
      <Section title={t("settings.safety")}>
        <Row label={t("settings.restoreNow")} hint={t("settings.restoreNowHint")}>
          <button className="lgs-btn lb-focus flex items-center gap-1 rounded-lg border-none px-2.5 py-1 text-[12px]" onClick={() => void ipc.setTaskbarMode("native")}>
            <Monitor size={12} /> {t("common.restore")}
          </button>
        </Row>
        <Row label={t("settings.restoreQuit")}>
          <button className="lgs-danger lb-focus flex items-center gap-1 rounded-lg border-none px-2.5 py-1 text-[12px] font-semibold" onClick={() => void ipc.restoreTaskbarAndQuit()}>
            <Power size={12} /> {t("common.quit")}
          </button>
        </Row>
      </Section>
    </Bento>
  );
}

/** Case- and accent-insensitive ("apparence" finds "Apparence", "meteo" finds "Météo"). */
const APPEARANCE_DEFAULTS: Partial<Settings> = {
  theme: "beige",
  size: "medium",
  accent: "#0A84FF",
  glassFrostLevel: DEFAULT_FROST_LEVEL,
  clearMode: false,
  musicAmbiance: false,
  glassBulge: true,
  captureVisible: false,
  barOutline: true,
  dockRadius: 22,
  glassRefraction: 1,
};

/** Small counters on nav items: connected accounts, upcoming events, active automations. */
function useNavBadges(s: Settings | null): Partial<Record<Tab, string>> {
  const providers = useHub((h) => h.providers);
  if (!s) return {};
  const live = (id: ProviderId) => ["ok", "simulated"].includes(providers[id]?.status ?? "");
  const accounts = AI_PROVIDERS.filter(live).length;
  const events = (providers.calendar?.data as { events?: unknown[] } | null | undefined)?.events?.length ?? 0;
  const rules = Object.values(s.automations).filter((r) => (r as { enabled?: boolean }).enabled).length;
  return {
    accounts: accounts ? String(accounts) : undefined,
    calendar: events ? String(events) : undefined,
    automations: `${rules}/${Object.keys(s.automations).length}`,
  };
}

export function SettingsModal() {
  const settings = useSettings();
  const i18n = useI18n();
  const { t } = i18n;
  // The window is created on demand; the tab to open arrives in its URL.
  const [tab, setTab] = useState<Tab>(() => {
    const requested = new URLSearchParams(window.location.search).get("tab");
    return TABS.some((x) => x.id === requested) ? (requested as Tab) : "general";
  });
  const [query, setQuery] = useState("");
  /** Label of the setting a search result jumped to: scrolled into view and flashed once rendered. */
  const [focusSetting, setFocusSetting] = useState<string | null>(null);
  const [version, setVersion] = useState("");
  /** « Check for updates »: running, or what it found (shown in place of the version for a few seconds); `label` is
   *  the badge's short text for a failure, `text` its whole message (tooltip). */
  const [updateCheck, setUpdateCheck] = useState<
    { checking: true } | { checking: false; text: string; label?: string; failed: boolean; installing: boolean } | null
  >(null);
  const updating = updateCheck !== null && (updateCheck.checking || updateCheck.installing);
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const ambient = useAmbientColors(settings?.musicAmbiance ?? false);
  // Dark clear glass over the live desktop behind the window (tokens: `.lgs` in index.css). White text
  // everywhere: PanelBackdrop smokes the glass more over bright desktops (`--g-dim` / `--g-veil`).
  const [backdrop, setBackdrop] = useState<BackdropState>("pending");
  const badges = useNavBadges(settings);

  useEffect(() => {
    void getVersion().then(setVersion).catch(() => undefined);
    const off = subscribe("settings:navigate", (t) => {
      if (TABS.some((x) => x.id === t)) setTab(t as Tab);
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void ipc.closeWindow("settings");
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      off();
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  // A search result was picked: once its tab has rendered, bring the row into view and flash it.
  useEffect(() => {
    if (!focusSetting) return;
    const frame = window.requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-setting="${CSS.escape(focusSetting)}"]`);
      if (row) {
        row.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        row.classList.remove("lgs-flash");
        void row.offsetWidth; // restart the animation when the same row is picked twice
        row.classList.add("lgs-flash");
      }
      setFocusSetting(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusSetting, tab]);

  // Every change is written by the backend before it echoes the new document back.
  useEffect(() => {
    if (!settings) return;
    setSaving(true);
    const timer = window.setTimeout(() => setSaving(false), 500);
    return () => window.clearTimeout(timer);
  }, [settings]);

  // An answer stays a few seconds (a failure a little longer, to be read); the download's progress stays until the
  // installer closes Orbit, or until it fails.
  useEffect(() => {
    if (!updateCheck || updateCheck.checking || updateCheck.installing) return;
    const timer = window.setTimeout(() => setUpdateCheck(null), updateCheck.failed ? 8000 : 5000);
    return () => window.clearTimeout(timer);
  }, [updateCheck]);
  const checkUpdate = () => {
    if (updating) return;
    setUpdateCheck({ checking: true });
    ipc
      .checkForUpdate()
      .then((next) =>
        // The download's own status may already have arrived (`update:status`): it is newer than this answer.
        setUpdateCheck((cur) =>
          cur && !cur.checking
            ? cur
            : { checking: false, failed: false, installing: next !== null, text: next ? t("update.downloading", { version: next, percent: "" }).trim() : t("update.upToDate") },
        ),
      )
      .catch((e) => setUpdateCheck({ checking: false, failed: true, installing: false, text: `${t("update.failed")}: ${errorMessage(e)}` }));
  };
  // The update downloading in the background: its progress, then the installer starting, or why nothing was installed.
  useEffect(
    () =>
      subscribe("update:status", (s) => {
        if (s.phase === "failed") {
          const label = t("update.installFailed");
          setUpdateCheck({ checking: false, failed: true, installing: false, label, text: `${label}: ${s.error}` });
          return;
        }
        const text =
          s.phase === "installing"
            ? t("update.installing", { version: s.version })
            : s.attempt > 1 && s.percent === null
              ? t("update.retrying", { attempt: s.attempt })
              : t("update.downloading", { version: s.version, percent: s.percent === null ? "" : formatPercent(s.percent) }).trim();
        setUpdateCheck({ checking: false, failed: false, installing: true, text });
      }),
    [t],
  );

  useEffect(() => {
    if (!confirmReset) return;
    const timer = window.setTimeout(() => setConfirmReset(false), 3500);
    return () => window.clearTimeout(timer);
  }, [confirmReset]);

  const q = query.trim();
  // Tabs match on their own name or on any setting they hold.
  const tabTexts = (id: Tab, label: TranslationKey, group: TranslationKey) => [
    ...both(t, label),
    ...both(t, group),
    ...SETTING_INDEX.filter((x) => x.tab === id).flatMap((x) => both(t, x.label)),
  ];
  const nav = NAV.map((g) => ({ ...g, items: q ? smartFilter(g.items, q, (i) => tabTexts(i.id, i.label, g.group)) : g.items })).filter((g) => g.items.length > 0);
  const settingHits = q ? smartFilter(SETTING_INDEX, q, (x) => [...both(t, x.label), ...(x.hint ? both(t, x.hint) : [])]).slice(0, 8) : [];
  const widgetHits = q ? searchWidgets(q, "All", i18n).slice(0, 5) : [];
  const jumpTo = (hit: (typeof SETTING_INDEX)[number]) => {
    setTab(hit.tab);
    setFocusSetting(t(hit.label));
  };
  const current = TABS.find((x) => x.id === tab);

  const rootStyle = {
    "--lb-amb-1": ambient[0] ?? "transparent",
    "--lb-amb-2": ambient[1] ?? ambient[0] ?? "transparent",
    "--lb-amb-3": ambient[2] ?? ambient[0] ?? "transparent",
    "--set-accent": ambient[0] ?? "#60A5FA",
    color: "var(--lb-text)",
    transition: "--lb-amb-1 900ms ease, --lb-amb-2 900ms ease, --lb-amb-3 900ms ease",
  } as CSSProperties;

  return (
    <div className="flex h-full w-full">
      <div className="lgs relative flex h-full w-full overflow-hidden rounded-[20px]" style={rootStyle} data-ambient={ambient.length > 0 ? "on" : "off"} data-backdrop={backdrop}>
        <PanelBackdrop onState={setBackdrop} />
        {/* Smoke over the whole window (stronger over bright desktops), music colours from the top edge. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "linear-gradient(180deg in oklch, color-mix(in oklch, var(--lb-amb-1) 18%, transparent) 0%, color-mix(in oklch, var(--lb-amb-2) 8%, transparent) 38%, transparent 62%), rgb(6 8 12 / var(--g-veil))",
          }}
        />
        {/* ------------------------------------------------ floating glass sidebar */}
        <nav
          data-tauri-drag-region
          aria-label={t("settings.title")}
          className="lgs-glass lgs-side relative m-3 flex w-[228px] shrink-0 flex-col gap-3 rounded-[20px] p-3"
        >
          <div data-tauri-drag-region className="flex items-center gap-2 px-1 pt-0.5">
            <img src={APP_ICON_URL} alt="" width={26} height={26} className="rounded-[7px]" draggable={false} />
            <span data-tauri-drag-region className="text-[15px] font-bold tracking-tight">Orbit</span>
            <button
              type="button"
              onClick={checkUpdate}
              disabled={updating}
              aria-label={t("update.check")}
              title={t("update.check")}
              data-testid="check-update"
              className="lb-focus grid size-5 shrink-0 place-items-center rounded-full border-none bg-transparent p-0 lb-muted hover:bg-[var(--g-hair)]"
              style={{ color: "inherit" }}
            >
              <RefreshCw size={11} strokeWidth={2.4} className={updating ? "motion-safe:animate-spin" : ""} />
            </button>
            {(version || updateCheck) && (
              <span
                aria-live="polite"
                title={updateCheck && !updateCheck.checking ? updateCheck.text : undefined}
                data-testid="version-badge"
                className="min-w-0 truncate rounded-full px-1.5 py-[1px] text-[10px] font-semibold tabular-nums lb-muted"
                style={{ background: "var(--g-hair)", color: updateCheck && !updateCheck.checking && updateCheck.failed ? "var(--lb-red)" : undefined }}
              >
                {updateCheck && !updateCheck.checking ? (updateCheck.failed ? (updateCheck.label ?? t("update.failed")) : updateCheck.text) : `v${version}`}
              </span>
            )}
          </div>

          <label className="flex items-center gap-2 rounded-full px-3 py-1.5">
            <Search size={13} strokeWidth={2.4} className="shrink-0 lb-muted" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                if (settingHits[0]) jumpTo(settingHits[0]);
                else if (nav[0]?.items[0]) setTab(nav[0].items[0].id);
              }}
              placeholder={t("settings.search")}
              aria-label={t("settings.search")}
              className="min-w-0 flex-1 border-none bg-transparent text-[12px] outline-none"
              style={{ color: "var(--lb-text)" }}
            />
            <kbd className="shrink-0 rounded-md px-1.5 text-[10px] font-semibold lb-muted" style={{ background: "var(--g-hair)", fontFamily: "inherit" }}>
              Ctrl K
            </kbd>
          </label>

          <div className="lb-thin-scroll -mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1">
            {settingHits.length > 0 && (
              <div data-testid="settings-hits" className="flex flex-col gap-0.5">
                <div className="px-2 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] lb-faint">{t("settings.title")}</div>
                {settingHits.map((hit) => (
                  <button
                    key={`${hit.tab}-${hit.label}`}
                    className="lb-focus flex flex-col items-start rounded-[12px] border-none px-3 py-1.5 text-start"
                    style={{ background: "transparent", color: "var(--lb-text)" }}
                    onClick={() => jumpTo(hit)}
                  >
                    <span className="w-full truncate text-[12.5px] font-semibold">{t(hit.label)}</span>
                    <span className="w-full truncate text-[10.5px] lb-muted">{t(TABS.find((x) => x.id === hit.tab)?.label ?? "settings.title")}</span>
                  </button>
                ))}
              </div>
            )}
            {widgetHits.length > 0 && (
              <div data-testid="settings-widget-hits" className="flex flex-col gap-0.5">
                <div className="px-2 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] lb-faint">{t("settings.tab.widgets")}</div>
                {widgetHits.map((w) => (
                  <button
                    key={w.id}
                    className="lb-focus flex flex-col items-start rounded-[12px] border-none px-3 py-1.5 text-start"
                    style={{ background: "transparent", color: "var(--lb-text)" }}
                    onClick={() => void ipc.openWindow("picker").catch(() => undefined)}
                  >
                    <span className="w-full truncate text-[12.5px] font-semibold">{widgetName(w, i18n)}</span>
                    <span className="w-full truncate text-[10.5px] lb-muted">{widgetDescription(w, i18n)}</span>
                  </button>
                ))}
              </div>
            )}
            {nav.map((g) => (
              <div key={g.group} className="flex flex-col gap-0.5">
                <div className="px-2 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] lb-faint">{t(g.group)}</div>
                {g.items.map(({ id, label, icon: Icon }) => {
                  const active = tab === id;
                  return (
                    <button
                      key={id}
                      aria-current={active ? "page" : undefined}
                      className={`lb-focus flex items-center gap-2.5 rounded-full border-none px-3 py-[7px] text-start text-[12.5px]${active ? " lb-glass-capsule" : ""}`}
                      style={active ? { color: "var(--lb-text)", fontWeight: 650 } : { background: "transparent", color: "var(--lb-text)", fontWeight: 450 }}
                      onClick={() => setTab(id)}
                    >
                      <Icon size={15} strokeWidth={active ? 2.5 : 2.1} style={{ color: active ? "var(--set-accent)" : "var(--lb-muted)" }} />
                      <span className="min-w-0 flex-1 truncate">{t(label)}</span>
                      {badges[id] && (
                        <span
                          className="shrink-0 rounded-full px-1.5 text-[10px] font-semibold tabular-nums"
                          style={{ background: active ? "color-mix(in oklch, var(--set-accent) 16%, transparent)" : "var(--g-hair)", color: active ? "var(--set-accent)" : "var(--lb-muted)" }}
                        >
                          {badges[id]}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
            {nav.length === 0 && settingHits.length === 0 && widgetHits.length === 0 && <div className="px-2 text-[12px] lb-muted">{t("settings.noMatch")}</div>}
          </div>
        </nav>

        {/* ------------------------------------------------ bento canvas */}
        <div className="lgs-main relative flex min-w-0 flex-1 flex-col">
          <div data-tauri-drag-region className="flex items-center gap-3 pb-3 ps-2 pe-4 pt-5">
            <h2 data-tauri-drag-region className="m-0 min-w-0 flex-1 truncate text-[20px] font-bold tracking-tight" style={{ textShadow: "var(--g-title-shadow)" }}>
              {t(current?.label ?? "settings.title")}
            </h2>
            <button className="lb-icon-btn h-8 w-8" onClick={() => void ipc.closeWindow("settings")} aria-label={t("common.close")}>
              <X size={16} />
            </button>
          </div>
          <div className="lb-thin-scroll flex-1 overflow-y-auto pb-20 ps-2 pe-4">
            {!settings ? (
              <div className="py-10 text-center lb-muted">{t("common.loading")}</div>
            ) : tab === "general" ? (
              <GeneralTab s={settings} />
            ) : tab === "appearance" ? (
              <AppearanceTab s={settings} />
            ) : tab === "widgets" ? (
              <WidgetsTab s={settings} />
            ) : tab === "modules" ? (
              <ModulesTab s={settings} />
            ) : tab === "accounts" ? (
              <AccountsTab s={settings} />
            ) : tab === "calendar" ? (
              <CalendarTab />
            ) : tab === "integrations" ? (
              <IntegrationsTab s={settings} />
            ) : tab === "automations" ? (
              <AutomationsTab s={settings} />
            ) : tab === "report" ? (
              <BugReportTab />
            ) : (
              <AdvancedTab s={settings} />
            )}
          </div>

          {/* floating action / status bar */}
          <div
            className="lgs-glass absolute bottom-3 start-2 end-4 flex items-center gap-3 rounded-full py-1.5 ps-1.5 pe-4"
          >
            <button
              className={`${confirmReset ? "lgs-danger" : "lgs-btn"} lb-focus rounded-full border-none px-3 py-1.5 text-[12px] font-semibold`}
              disabled={!settings}
              onClick={() => {
                if (!confirmReset) return setConfirmReset(true);
                setConfirmReset(false);
                update((x) => ({ ...x, ...APPEARANCE_DEFAULTS }));
              }}
            >
              {confirmReset ? t("settings.resetConfirm") : t("settings.resetDefaults")}
            </button>
            <span className="min-w-0 flex-1 truncate text-[11.5px] lb-faint">{confirmReset ? t("settings.resetScope") : ""}</span>
            <span className="flex shrink-0 items-center gap-1.5 text-[11.5px]" role="status" style={{ color: saving ? "var(--lb-muted)" : "var(--lb-green)" }}>
              {saving ? <RefreshCw size={12} className="animate-spin" /> : <Check size={12} strokeWidth={2.8} />}
              {saving ? t("common.saving") : t("settings.allSaved")}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
