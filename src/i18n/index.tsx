// Localization runtime: French by default, English fully supported.
//
// * React code calls `useI18n()`: components re-render the moment the language setting changes.
// * Non-React code (formatters, the AutomationEngine) calls `t()` / `getLang()`, which follow the
//   active language set by the DataHub whenever settings arrive.
// * English and French are in the bundle; another language is fetched (its own chunk) the first time it is used.

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  BUNDLED_DICTIONARIES,
  DEFAULT_LANG,
  DICTIONARY_LOADERS,
  ENGLISH,
  LANGUAGES,
  type Dictionary,
  type Lang,
  type TranslationKey,
} from "./translations";

export { DEFAULT_LANG, LANGUAGES, type Lang, type TranslationKey };

export type Params = Record<string, string | number>;
export type Translate = (key: TranslationKey, params?: Params) => string;

let activeLang: Lang = DEFAULT_LANG;
/** The language last asked for, applied once its dictionary is in memory. */
let wantedLang: Lang = DEFAULT_LANG;

/** Dictionaries in memory: the bundled ones, then each language once fetched. */
const dictionaries: Partial<Record<Lang, Dictionary>> = { ...BUNDLED_DICTIONARIES };
const pendingLoads = new Map<Lang, Promise<void>>();

export function isLangLoaded(lang: Lang): boolean {
  return dictionaries[lang] !== undefined;
}

/** Fetch a language's dictionary once. Until it arrives its strings fall back to English; a failed fetch is tried
 *  again on the next call. */
export function loadLang(lang: Lang): Promise<void> {
  const loader = DICTIONARY_LOADERS[lang];
  if (isLangLoaded(lang) || !loader) return Promise.resolve();
  const pending = pendingLoads.get(lang);
  if (pending) return pending;
  const load = loader()
    .then((dictionary) => {
      dictionaries[lang] = dictionary;
    })
    .finally(() => pendingLoads.delete(lang));
  pendingLoads.set(lang, load);
  return load;
}

export function normalizeLang(value: unknown): Lang {
  // Case-insensitive like the backend's `Lang::parse` (src-tauri/src/i18n.rs), so tray and UI agree.
  const code = typeof value === "string" ? value.toLowerCase() : "";
  return LANGUAGES.find((l) => l.id === code)?.id ?? DEFAULT_LANG;
}

/** Follow `lang` for non-React code and the page direction. A language not fetched yet is applied once it arrives:
 *  until then the page keeps its current language and direction (no French-in-RTL frame for Arabic). */
export function setActiveLang(lang: Lang): void {
  wantedLang = lang;
  if (!isLangLoaded(lang)) {
    loadLang(lang).then(
      () => wantedLang === lang && applyLang(lang),
      (err: unknown) => console.warn(`[orbit] could not load the ${lang} translation`, err),
    );
    return;
  }
  applyLang(lang);
}

function applyLang(lang: Lang): void {
  activeLang = lang;
  if (typeof document !== "undefined") {
    document.documentElement.lang = lang;
    // Arabic reads right to left: the whole UI mirrors (flex rows, text, logical CSS properties).
    document.documentElement.dir = lang === "ar" || lang === "fa" ? "rtl" : "ltr";
  }
}

export function getLang(): Lang {
  return activeLang;
}

export function localeOf(lang: Lang): string {
  return LANGUAGES.find((l) => l.id === lang)?.locale ?? "fr-FR";
}

/** BCP 47 locale of the active language, for `Intl` and `toLocale*String`. */
export function getLocale(): string {
  return localeOf(activeLang);
}

export function translate(lang: Lang, key: TranslationKey, params?: Params): string {
  const template = dictionaries[lang]?.[key] ?? ENGLISH[key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
}

/** Translate in the active language (non-React call sites). */
export function t(key: TranslationKey, params?: Params): string {
  return translate(activeLang, key, params);
}

/** Look up a key built at runtime (`widget.<id>.name`, `tier.<key>`); `fallback` when unknown. */
export function translateDynamic(lang: Lang, key: string, fallback: string, params?: Params): string {
  return key in ENGLISH ? translate(lang, key as TranslationKey, params) : fallback;
}

export interface I18n {
  lang: Lang;
  locale: string;
  t: Translate;
  /** Dynamic-key lookup with a fallback. */
  td: (key: string, fallback: string, params?: Params) => string;
}

function makeI18n(lang: Lang): I18n {
  return {
    lang,
    locale: localeOf(lang),
    t: (key, params) => translate(lang, key, params),
    td: (key, fallback, params) => translateDynamic(lang, key, fallback, params),
  };
}

const I18nContext = createContext<I18n>(makeI18n(DEFAULT_LANG));

export function I18nProvider(props: { lang: Lang; children: ReactNode }) {
  // The last language whose dictionary was ready: shown while a newly picked one is fetched, so the page never
  // flashes English in between.
  const [ready, setReady] = useState<Lang>(() => (isLangLoaded(props.lang) ? props.lang : DEFAULT_LANG));
  useEffect(() => {
    let alive = true;
    loadLang(props.lang).then(
      () => alive && setReady(props.lang),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [props.lang]);
  const lang = isLangLoaded(props.lang) ? props.lang : ready;
  // Formatters read the active language during this very render pass.
  setActiveLang(lang);
  const value = useMemo(() => makeI18n(lang), [lang]);
  return <I18nContext.Provider value={value}>{props.children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  return useContext(I18nContext);
}
