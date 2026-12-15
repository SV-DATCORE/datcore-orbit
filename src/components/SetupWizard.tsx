// First-launch Setup Wizard (`?window=setup`, created on demand like Settings, destroyed on close).
// One floating card, four slides: language, Orbit colour (the card, the dock, its menus and Settings
// take it), dock size + fullscreen auto-hide + Windows key, window motion.
// Every pick is saved at once, so the real dock behind the card previews it live. The copy is English
// until a language is picked, then follows it (French fully; the other languages fall back to English
// for these strings). « Get Started » saves `hasCompletedSetup`; closing early brings it back next launch.

import { AppWindow, Gamepad2, Menu } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { LiquidGlassToggle } from "./LiquidGlassToggle";
import { MATTE_THEMES, APP_ICON_URL, SIZES, SIZE_ORDER, THEMES } from "../engine/ThemeEngine";
import { I18nProvider, LANGUAGES, useI18n, type TranslationKey } from "../i18n";
import { patchSettings, useSettings } from "../lib/hooks";
import { ipc } from "../lib/ipc";
import type { Language, Settings, WindowAnimationStyle } from "../types/orbit";

const STEPS = 4;
const LANGUAGE_ORDER: Language[] = ["en", "fr", "es", "pt", "de", "nl", "it", "ru", "tr", "ar", "fa", "ja", "ko", "zh"];
const MOTIONS: Exclude<WindowAnimationStyle, "none">[] = ["genie", "pop", "glide", "windows"];
const HEADS: Array<[TranslationKey, TranslationKey]> = [
  ["setup.lang.title", "setup.lang.subtitle"],
  ["setup.style.title", "setup.style.subtitle"],
  ["setup.dock.title", "setup.dock.subtitle"],
  ["setup.motion.title", "setup.motion.subtitle"],
];

const save = (mutate: (s: Settings) => Settings) => void patchSettings(mutate).catch(() => undefined);

export function SetupWizard() {
  const settings = useSettings();
  const [picked, setPicked] = useState<Language | null>(null);
  if (!settings) return null;
  return (
    <I18nProvider lang={picked ?? "en"}>
      <Wizard
        s={settings}
        onLanguage={(id) => {
          setPicked(id);
          save((x) => ({ ...x, language: id }));
        }}
      />
    </I18nProvider>
  );
}

function Wizard({ s, onLanguage }: { s: Settings; onLanguage: (id: Language) => void }) {
  const { t } = useI18n();
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState<"next" | "back">("next");
  const go = (to: number) => {
    setDir(to > step ? "next" : "back");
    setStep(to);
  };
  const finish = async () => {
    await patchSettings((x) => ({ ...x, hasCompletedSetup: true })).catch(() => null);
    void ipc.closeWindow("setup");
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void ipc.closeWindow("setup");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // An Orbit colour theme: the card is the theme tile with its ink. The glass themes keep the obsidian slab.
  const matte = MATTE_THEMES.includes(s.theme);
  const cardStyle = (
    matte
      ? { color: "var(--lb-text)", background: "linear-gradient(180deg, rgb(255 255 255 / 0.1), transparent 24%), var(--lb-surface)" }
      : { "--lb-text": "#F3F4F6", "--lb-muted": "rgb(235 235 245 / 0.62)", color: "var(--lb-text)", background: "linear-gradient(180deg, rgb(255 255 255 / 0.1), transparent 24%), rgb(14 16 21 / 0.9)" }
  ) as CSSProperties;
  // Primary action in the theme ink on its tile (always readable); the glass themes keep the accent.
  const primary: CSSProperties = matte ? { background: "var(--lb-text)", color: "var(--lb-surface)" } : { background: "var(--lb-accent)", color: "#fff" };

  return (
    <div className="flex h-full w-full p-3">
      <main className="lb-glass-rim relative flex h-full w-full flex-col overflow-hidden rounded-[32px] px-8 pb-6 pt-5" style={cardStyle}>
        <header data-tauri-drag-region className="flex items-center gap-2">
          <img src={APP_ICON_URL} alt="" width={24} height={24} className="rounded-[7px]" draggable={false} />
          <span data-tauri-drag-region className="flex-1 text-[14px] font-bold tracking-tight">
            Orbit
          </span>
          <span className="text-[11.5px] font-semibold tabular-nums lb-muted">
            {step + 1} / {STEPS}
          </span>
          <span className="flex gap-1" aria-hidden="true">
            {Array.from({ length: STEPS }, (_, i) => (
              <span key={i} className="h-1.5 rounded-full" style={{ width: i === step ? 18 : 6, background: "currentColor", opacity: i <= step ? 1 : 0.25 }} />
            ))}
          </span>
        </header>

        <section key={step} className="lgw-slide flex min-h-0 flex-1 flex-col pt-6" data-dir={dir}>
          <h1 className="m-0 text-[26px] font-bold tracking-tight">{t(HEADS[step][0])}</h1>
          <p className="m-0 mt-1 text-[13.5px] lb-muted">{t(HEADS[step][1])}</p>
          <div className="mt-5 min-h-0 flex-1">
            {step === 0 ? <LanguageSlide current={s.language} onPick={onLanguage} /> : step === 1 ? <StyleSlide s={s} /> : step === 2 ? <DockSlide s={s} /> : <MotionSlide s={s} />}
          </div>
        </section>

        <footer className="flex items-center gap-3 pt-4">
          {step > 0 && (
            <button className="lb-focus rounded-full border-none bg-transparent px-3 py-2 text-[13px] font-medium lb-muted" onClick={() => go(step - 1)}>
              {t("setup.back")}
            </button>
          )}
          <span className="flex-1" />
          <button
            className="lb-focus rounded-full border-none px-5 py-2 text-[13px] font-semibold"
            style={primary}
            onClick={() => (step < STEPS - 1 ? go(step + 1) : void finish())}
          >
            {t(step < STEPS - 1 ? "setup.next" : "setup.finish")}
          </button>
        </footer>
      </main>
    </div>
  );
}

function LanguageSlide({ current, onPick }: { current: Language; onPick: (id: Language) => void }) {
  const { t } = useI18n();
  const now = new Date();
  return (
    <>
      <div role="radiogroup" aria-label={t("setup.lang.subtitle")} className="grid grid-cols-4 gap-2.5">
        {LANGUAGE_ORDER.map((id) => {
          const l = LANGUAGES.find((x) => x.id === id);
          if (!l) return null;
          return (
            <button key={id} role="radio" aria-checked={current === id} className="lgw-choice lb-focus flex min-w-0 flex-col items-start gap-1 rounded-[16px] px-3.5 py-3 text-start" onClick={() => onPick(id)}>
              <span lang={id} dir="auto" className="text-[16px] font-semibold">
                {l.label}
              </span>
              {/* The date as the dock will show it: each tile formats in its own locale on purpose. */}
              <span lang={id} dir="auto" className="w-full truncate text-[11px] lb-muted">
                {new Intl.DateTimeFormat(l.locale, { weekday: "long", day: "numeric", month: "long" }).format(now)}
              </span>
            </button>
          );
        })}
      </div>
      <p className="m-0 mt-4 text-[12px] lb-muted">{t("setup.lang.note")}</p>
    </>
  );
}

/** Glass droplet showing a tint swatch (wizard pills, Settings › Glass tint). */
export function TintDrop({ colors, size = 32 }: { colors: string[]; size?: number }) {
  const background = colors.length
    ? `radial-gradient(circle at 34% 28%, rgb(255 255 255 / 0.6), transparent 46%), linear-gradient(160deg in oklch, ${colors[0]}, ${colors[1] ?? colors[0]})`
    : "radial-gradient(circle at 34% 28%, rgb(255 255 255 / 0.75), rgb(255 255 255 / 0.12) 58%, rgb(255 255 255 / 0.28))";
  return (
    <span
      aria-hidden="true"
      className="shrink-0 rounded-full"
      style={{ width: size, height: size, background, boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.5), inset 0 -3px 6px rgb(0 0 0 / 0.22)" }}
    />
  );
}

/** Preview the planet against each available dock colour. */
function StyleSlide({ s }: { s: Settings }) {
  const { t } = useI18n();
  return (
    <div role="radiogroup" aria-label={t("setup.style.title")} className="grid grid-cols-3 gap-2.5">
      {MATTE_THEMES.filter((id) => id !== "black").map((id) => (
        <button
          key={id}
          role="radio"
          aria-checked={s.theme === id}
          className="lgw-choice lb-focus flex min-w-0 items-center gap-3 rounded-[18px] p-2 pe-3 text-start"
          onClick={() => save((x) => ({ ...x, theme: id }))}
        >
          <span aria-hidden="true" className="shrink-0 rounded-[12px] p-1" style={{ background: THEMES[id].surface }}>
            <img src={APP_ICON_URL} alt="" width={32} height={32} className="block rounded-[8px]" draggable={false} />
          </span>
          <span className="truncate text-[13px] font-semibold">{t(`theme.${id}.name`)}</span>
        </button>
      ))}
    </div>
  );
}

/** Dock size (4 presets, synced with Settings › Apparence) and the fullscreen auto-hide card. */
function DockSlide({ s }: { s: Settings }) {
  const { t } = useI18n();
  return (
    <>
      <div role="radiogroup" aria-label={t("settings.dockHeight")} className="grid grid-cols-4 gap-2.5">
        {SIZE_ORDER.map((id) => (
          <button
            key={id}
            role="radio"
            aria-checked={s.size === id}
            className="lgw-choice lb-focus flex min-w-0 flex-col items-center gap-2.5 rounded-[18px] px-2 pb-2.5 pt-3.5"
            onClick={() => save((x) => ({ ...x, size: id }))}
          >
            {/* The capsule drawn at half its real height, so the four sizes compare at a glance. */}
            <span aria-hidden="true" className="block w-[86%] rounded-full" style={{ height: SIZES[id].height / 2, background: "rgb(255 255 255 / 0.16)", boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.22)" }} />
            <span className="block w-full truncate text-center text-[13px] font-semibold">{t(`size.${id}`)}</span>
            <span className="block text-[11px] tabular-nums lb-muted">{SIZES[id].height}px</span>
          </button>
        ))}
      </div>
      <div className="lgw-choice mt-5 flex items-center gap-4 rounded-[20px] px-4 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-semibold">{t("setup.fullscreen.label")}</div>
          <div className="mt-0.5 text-[11.5px] lb-muted">{t("setup.fullscreen.hint")}</div>
        </div>
        <LiquidGlassToggle
          size={34}
          label={t("setup.fullscreen.label")}
          checked={s.hideOnFullscreen}
          iconOff={<Gamepad2 strokeWidth={2.6} />}
          iconOn={<Gamepad2 strokeWidth={2.6} />}
          onChange={(v) => save((x) => ({ ...x, hideOnFullscreen: v }))}
        />
      </div>
      <div className="lgw-choice mt-3 flex items-center gap-4 rounded-[20px] px-4 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-semibold">{t("settings.winKeyMenu")}</div>
          <div className="mt-0.5 text-[11.5px] lb-muted">{t("settings.winKeyMenuHint")}</div>
        </div>
        <LiquidGlassToggle
          size={34}
          label={t("settings.winKeyMenu")}
          checked={s.winKeyMenu === true}
          iconOff={<Menu strokeWidth={2.6} />}
          iconOn={<Menu strokeWidth={2.6} />}
          onChange={(v) => save((x) => ({ ...x, winKeyMenu: v, winKeySearch: v ? false : x.winKeySearch }))}
        />
      </div>
    </>
  );
}

/** Window-motion preset cards; each mini preview replays per click (wizard slide 3, Settings › Dock).
 *  Settings adds « None (Instant) » and drops the descriptions to fit one row. */
export function MotionPresets({ s, withNone = false }: { s: Settings; withNone?: boolean }) {
  const { t } = useI18n();
  const [play, setPlay] = useState(0);
  const ids: WindowAnimationStyle[] = withNone ? [...MOTIONS, "none"] : MOTIONS;
  const pick = (id: WindowAnimationStyle) => {
    setPlay((n) => n + 1);
    save((x) => ({ ...x, macosWindowAnimation: true, windowAnimationStyle: id }));
  };
  return (
    <div role="radiogroup" aria-label={t("settings.windowAnimationStyle")} className={`grid gap-2.5 ${withNone ? "grid-cols-5" : "grid-cols-4"}`} style={{ opacity: s.macosWindowAnimation ? 1 : 0.55 }}>
      {ids.map((id) => {
        const active = s.macosWindowAnimation && s.windowAnimationStyle === id;
        return (
          <button key={id} role="radio" aria-checked={active} title={t(`anim.${id}.desc`)} className="lgw-choice lb-focus flex min-w-0 flex-col gap-2 rounded-[18px] p-2 text-start" onClick={() => pick(id)}>
            {/* Remounted per click so the preview replays from the start. */}
            <span key={active ? play : 0} className="lgw-stage block w-full" data-play={active && play > 0 ? id : undefined}>
              <span className="lgw-win" />
              <span className="lgw-dock" />
            </span>
            <span className="block px-1.5 pb-1">
              <span className="block text-[13px] font-semibold">{t(`anim.${id}`)}</span>
              {!withNone && <span className="block text-[11px] lb-muted">{t(`anim.${id}.desc`)}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function MotionSlide({ s }: { s: Settings }) {
  const { t } = useI18n();
  const on = s.macosWindowAnimation && s.windowAnimationStyle !== "none";
  return (
    <>
      <div className="lgw-choice flex items-center gap-4 rounded-[20px] px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-semibold">{t("setup.motion.toggle")}</div>
          <div className="mt-0.5 text-[11.5px] lb-muted">{t("setup.motion.hint")}</div>
        </div>
        <LiquidGlassToggle
          size={34}
          label={t("setup.motion.toggle")}
          checked={on}
          iconOff={<AppWindow strokeWidth={2.6} />}
          iconOn={<AppWindow strokeWidth={2.6} />}
          onChange={(v) => save((x) => ({ ...x, macosWindowAnimation: v, windowAnimationStyle: v && x.windowAnimationStyle === "none" ? "genie" : x.windowAnimationStyle }))}
        />
      </div>
      <div className="mt-3">
        <MotionPresets s={s} />
      </div>
    </>
  );
}
