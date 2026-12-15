// Integrated launcher: replaces the Windows Search (Win+S) overlay, which never opens over Orbit.
// The backend indexes Start Menu / Desktop shortcuts and App Paths executables
// (`search_installed_apps`, fuzzy + prefix: "riot" -> Client Riot, VALORANT, League of Legends);
// results render in a frosted popover directly above (or below, top dock) the search card.
// A typed local path (« C:\Projects », « %APPDATA% », « ~\Documents ») lists the folder and its
// completions instead: Enter opens it in Explorer (files are revealed, never executed).
// Command palette on top of the launcher: math and unit conversions (« 12*7 », « 5 km to mi », Enter copies),
// open windows by title, clipboard texts (only when the Clipboard widget is on the dock: it is what keeps
// that history), Lock / Sleep / Restart / Shut down / New desktop, and « kill » lists apps that stopped
// responding. Restart, Shut down and ending an app need a second Enter (the row turns red first).
//   ↑ / ↓ select · Enter launches and dismisses · Ctrl+Shift+Enter runs an app as administrator · Esc / click outside closes.
// 1x1: only the magnifying glass; a click (or the Windows key, `winKeySearch`) opens the flyout with the input.
// With `winKeySearch` on, the main dock's widget asks the backend for the lone-Win hook while it is mounted.

import { AppWindow, Calculator, ClipboardPaste, File, Folder, Globe, Layers, Lock, MoonStar, OctagonX, Pin, PinOff, Power, RotateCcw, Search, ShieldCheck, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AppIcon } from "../components/AppIcon";
import { ContextMenu } from "../components/ContextMenu";
import { getHub } from "../engine/DataHub";
import { Popover, WidgetCard } from "../components/ui";
import { useI18n, type TranslationKey } from "../i18n";
import { evaluate } from "../lib/calc";
import { fold } from "../lib/smartSearch";
import { useSettings } from "../lib/hooks";
import { canElevate, errorMessage, ipc, isExtraDock, subscribe, acquireWinKey } from "../lib/ipc";
import { uninstallItem } from "../lib/uninstall";
import type { AppEntry, AppHit, ClipItem, HungApp, PathHit, WidgetProps } from "../types/orbit";

type ActionId = "lock" | "sleep" | "restart" | "shutdown" | "new-desktop";

type Item =
  | { kind: "path"; hit: PathHit }
  | { kind: "app"; hit: AppHit }
  | { kind: "calc"; expression: string; value: string }
  | { kind: "window"; hwnd: number; title: string; app: string; iconKey: string }
  | { kind: "action"; id: ActionId }
  | { kind: "hung"; app: HungApp }
  | { kind: "none-hung" }
  | { kind: "clip"; clip: ClipItem }
  | { kind: "url"; url: string }
  | { kind: "web"; query: string };

const ACTIONS: { id: ActionId; label: TranslationKey; icon: LucideIcon; words: string[]; confirm?: boolean }[] = [
  { id: "lock", label: "sysmenu.lock", icon: Lock, words: ["lock", "verrouiller", "bloquear", "sperren", "kilitle", "blocca", "vergrendelen"] },
  { id: "sleep", label: "sysmenu.sleep", icon: MoonStar, words: ["sleep", "veille", "suspend", "suspendre", "energiesparen", "uyku", "slaapstand"] },
  { id: "restart", label: "sysmenu.restart", icon: RotateCcw, words: ["restart", "reboot", "redémarrer", "reiniciar", "neu starten", "riavvia", "opnieuw opstarten", "herstarten"], confirm: true },
  { id: "shutdown", label: "sysmenu.shutdown", icon: Power, words: ["shutdown", "shut down", "power off", "éteindre", "arrêter", "apagar", "herunterfahren", "spegni", "afsluiten", "uitschakelen"], confirm: true },
  { id: "new-desktop", label: "palette.newDesktop", icon: Layers, words: ["new desktop", "nouveau bureau", "virtual desktop", "bureau virtuel", "nuevo escritorio", "nieuw bureaublad"] },
];
const KILL_WORDS = ["kill", "end task", "not responding", "unresponsive", "frozen", "ne répond pas", "tuer", "fin de tâche", "bloqué", "no responde", "taak beëindigen", "reageert niet", "vastgelopen"];

/** A command word matches from 3 letters on, either way round (« redém » and « redémarrer maintenant »). */
function matchesWord(query: string, words: string[]): boolean {
  const q = fold(query);
  return q.length >= 3 && words.some((w) => {
    const f = fold(w);
    return f.startsWith(q) || q.startsWith(f);
  });
}

const itemKey = (item: Item): string =>
  item.kind === "app" || item.kind === "path"
    ? item.hit.path
    : item.kind === "window"
      ? `w${item.hwnd}`
      : item.kind === "action"
        ? item.id
        : item.kind === "hung"
          ? `h${item.app.pid}`
          : item.kind === "clip"
            ? `c${item.clip.id}`
            : item.kind;

const URL_RE = /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/i;

/** `C:\…`, `C:`, `d:/…`, `~\…`, `%VAR%…` (network shares are not listed). */
export function looksLikePath(q: string): boolean {
  return /^[a-z]:([\\/]|$)/i.test(q) || q.startsWith("~") || q.startsWith("%");
}

export function looksLikeUrl(q: string): boolean {
  return URL_RE.test(q) && !q.includes(" ");
}

/** Alt+Space on a dock with no Search widget: the same search, opened as a palette over the bar. */
export type SearchPalette = { anchor: RefObject<HTMLElement | null>; onClose: () => void };

export function SearchWidget({ span, preview, palette }: WidgetProps & { palette?: SearchPalette }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<AppHit[]>([]);
  const [paths, setPaths] = useState<PathHit[]>([]);
  const [selected, setSelected] = useState(0);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const card = useRef<HTMLDivElement | null>(null);
  const seq = useRef(0);
  const [ctx, setCtx] = useState<{ x: number; y: number; hit: AppHit; pinned: boolean } | null>(null);
  const [windows, setWindows] = useState<AppEntry[]>([]);
  const [clips, setClips] = useState<ClipItem[]>([]);
  const [hung, setHung] = useState<HungApp[] | null>(null);
  /** Key of the row waiting for its confirming second Enter. */
  const [armed, setArmed] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const isPalette = !!palette;
  const compact = span === "1x1" || isPalette;
  /** 1x1: the flyout (with the input) is open. */
  const [expanded, setExpanded] = useState(isPalette);
  const settings = useSettings();
  // The Orbit menu takes the Windows key when both are on.
  const winKey = settings?.winKeySearch === true && settings.winKeyMenu !== true;

  useEffect(() => (preview || isPalette || isExtraDock || !winKey ? undefined : acquireWinKey()), [preview, isPalette, winKey]);
  // Lone Windows key: take the keyboard (the backend already brought the dock to the front).
  useEffect(
    () =>
      preview || isPalette || isExtraDock
        ? undefined
        : subscribe("winkey:press", () => {
            if (!winKey) return;
            if (compact) setExpanded(true);
            requestAnimationFrame(() => input.current?.focus());
          }),
    [preview, isPalette, compact, winKey],
  );
  // Alt+Space (`searchHotkey`): the backend chose this dock (the cursor's screen) and already gave it the keyboard.
  useEffect(
    () =>
      preview || isPalette
        ? undefined
        : subscribe("search:summon", (label) => {
            if (label !== getCurrentWindow().label) return;
            if (compact) setExpanded(true);
            requestAnimationFrame(() => input.current?.focus());
          }),
    [preview, isPalette, compact],
  );

  const openPinMenu = (e: React.MouseEvent, hit: AppHit) => {
    e.preventDefault();
    e.stopPropagation();
    const at = { x: e.clientX, y: e.clientY };
    ipc
      .listApps()
      .then((apps) => setCtx({ ...at, hit, pinned: apps.some((a) => a.pinnedPath?.toLowerCase() === hit.path.toLowerCase()) }))
      .catch((err) => setError(errorMessage(err)));
  };

  const q = query.trim();
  const isPath = looksLikePath(q);
  const calc = isPath ? null : evaluate(q);
  const killMode = matchesWord(q, KILL_WORDS);
  const fq = fold(q);
  const windowItems: Item[] =
    fq.length >= 2
      ? windows
          .flatMap((a) => a.windows.filter((w) => w.title && fold(w.title).includes(fq)).map((w) => ({ kind: "window" as const, hwnd: w.hwnd, title: w.title, app: a.name, iconKey: a.iconKey })))
          .slice(0, 5)
      : [];
  const clipItems: Item[] = fq.length >= 3 ? clips.filter((c) => c.kind === "text" && fold(c.text).includes(fq)).slice(0, 3).map((clip) => ({ kind: "clip" as const, clip })) : [];
  const items: Item[] = isPath
    ? paths.map((hit) => ({ kind: "path" as const, hit }))
    : [
        ...(calc ? [{ kind: "calc" as const, ...calc }] : []),
        ...hits.map((hit) => ({ kind: "app" as const, hit })),
        ...windowItems,
        ...ACTIONS.filter((a) => matchesWord(q, [...a.words, t(a.label)])).map((a) => ({ kind: "action" as const, id: a.id })),
        ...(killMode ? (hung && hung.length ? hung.map((app) => ({ kind: "hung" as const, app })) : hung ? [{ kind: "none-hung" as const }] : []) : []),
        ...clipItems,
        ...(q && looksLikeUrl(q) ? [{ kind: "url" as const, url: q.startsWith("http") ? q : `https://${q}` }] : []),
        ...(q ? [{ kind: "web" as const, query: q }] : []),
      ];

  // An app installed / removed while results are open: re-run the query against the new index.
  const [indexRev, setIndexRev] = useState(0);
  useEffect(() => (preview ? undefined : subscribe("apps-index-updated", () => setIndexRev((n) => n + 1))), [preview]);

  // Debounced search; stale answers (slower than a newer keystroke) are dropped.
  useEffect(() => {
    if (preview) return;
    if (!q) {
      setHits([]);
      setPaths([]);
      setOpen(false);
      return;
    }
    const id = ++seq.current;
    const timer = window.setTimeout(() => {
      const request: Promise<void> = looksLikePath(q)
        ? ipc.completePath(q).then((r) => {
            if (id === seq.current) setPaths(r);
          })
        : ipc.searchInstalledApps(q).then((r) => {
            if (id === seq.current) setHits(r);
          });
      if (!looksLikePath(q)) {
        void ipc.listApps().then((a) => id === seq.current && setWindows(a)).catch(() => undefined);
        // Clipboard history exists only while its widget is on the dock: never start it from here.
        void ipc
          .getLayout()
          .then((l) => (l ?? []).some((i) => i.widgetId === "clipboard") && !getHub().settings?.disabledModules?.includes("clipboard"))
          .then((on) => (on ? ipc.clipboardList() : []))
          .then((c) => id === seq.current && setClips(c))
          .catch(() => undefined);
        if (matchesWord(q, KILL_WORDS)) void ipc.hungApps().then((h) => id === seq.current && setHung(h)).catch(() => undefined);
      }
      request
        .then(() => {
          if (id !== seq.current) return;
          setSelected(0);
          setOpen(true);
        })
        .catch((e) => id === seq.current && setError(errorMessage(e)));
    }, 70);
    return () => window.clearTimeout(timer);
  }, [q, preview, indexRev]);

  // A confirmation is for the row it was armed on, with this query.
  useEffect(() => setArmed(null), [q, selected]);

  const dismiss = () => {
    seq.current++;
    setOpen(false);
    setQuery("");
    setHits([]);
    setPaths([]);
    setHung(null);
    setArmed(null);
    setCopied(false);
    setExpanded(false);
    input.current?.blur();
    palette?.onClose();
  };

  const needsConfirm = (item: Item) => item.kind === "hung" || (item.kind === "action" && !!ACTIONS.find((a) => a.id === item.id)?.confirm);

  const run = (item: Item | undefined) => {
    if (!item || preview || item.kind === "none-hung") return;
    setError(null);
    if (needsConfirm(item) && armed !== itemKey(item)) {
      setArmed(itemKey(item));
      return;
    }
    if (item.kind === "calc") {
      navigator.clipboard
        .writeText(item.value)
        .then(() => {
          setCopied(true);
          window.setTimeout(dismiss, 700);
        })
        .catch((e) => setError(errorMessage(e)));
      return;
    }
    const action: Promise<unknown> =
      item.kind === "path"
        ? ipc.openPath(item.hit.path)
        : item.kind === "app"
          ? ipc.launchApp(item.hit.path)
          : item.kind === "window"
            ? ipc.focusAppWindow(item.hwnd)
            : item.kind === "action"
              ? item.id === "new-desktop"
                ? ipc.switchDesktop({})
                : ipc.powerAction(item.id)
              : item.kind === "hung"
                ? ipc.endHungApp(item.app.pid)
                : item.kind === "clip"
                  ? ipc.clipboardPaste(item.clip.id)
                  : item.kind === "url"
                    ? ipc.openTarget(item.url)
                    : ipc.openTarget(`https://www.bing.com/search?q=${encodeURIComponent(item.query)}`);
    action.then(dismiss).catch((e) => setError(errorMessage(e)));
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!items.length) return;
      setOpen(true);
      const dir = e.key === "ArrowDown" ? 1 : -1;
      setSelected((s) => (s + dir + items.length) % items.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = items[Math.min(selected, items.length - 1)];
      // Ctrl+Shift+Enter runs an app as administrator, as in Windows search.
      if (e.ctrlKey && e.shiftKey && item?.kind === "app" && !preview && canElevate(item.hit.path)) {
        ipc.launchAppAdmin(item.hit.path).then(dismiss, (err) => setError(errorMessage(err)));
        return;
      }
      run(item);
    } else if (e.key === "Escape") {
      e.preventDefault();
      dismiss();
    }
  };

  const field = (
    <input
      ref={input}
      data-testid="search-input"
      value={query}
      disabled={preview}
      autoFocus={compact}
      onChange={(e) => {
        setQuery(e.target.value);
        setError(null);
      }}
      onFocus={() => q && setOpen(true)}
      onKeyDown={onKeyDown}
      placeholder={t("search.placeholder")}
      aria-label={t("search.title")}
      spellCheck={false}
      className="min-w-0 flex-1 truncate border-none bg-transparent outline-none placeholder:text-[var(--lb-muted)]"
    />
  );

  return (
    <>
      {!isPalette && (
        <WidgetCard
          span={span}
          cardRef={card}
          title={error ?? t("search.title")}
          fit={compact ? "icon" : undefined}
          onClick={() => (compact ? !preview && setExpanded((x) => !x) : input.current?.focus())}
        >
          <div className={`flex w-full min-w-0 items-center gap-2 ${compact ? "justify-center" : ""}`}>
            <button
              data-testid="search-open"
              className="lb-icon-btn h-6 w-6 shrink-0"
              onClick={(e) => {
                e.stopPropagation();
                if (compact) {
                  if (!preview) setExpanded((x) => !x);
                } else if (q) run(items[selected]);
                else input.current?.focus();
              }}
              aria-label={t("search.open")}
            >
              <Search size={15} className="lb-muted" />
            </button>
            {!compact && field}
          </div>
        </WidgetCard>
      )}
      <Popover
        anchor={palette?.anchor ?? card}
        open={!preview && (compact ? expanded : open && !!q)}
        onClose={() => {
          setOpen(false);
          setExpanded(false);
          palette?.onClose();
        }}
        width={380}
      >
        <div data-testid="search-results" className="flex flex-col gap-0.5">
          {compact && (
            <div className="mb-1 flex items-center gap-2 rounded-lg px-2 py-1.5" style={{ background: "var(--lb-track)" }}>
              <Search size={15} strokeWidth={2.4} className="shrink-0 lb-muted" />
              {field}
            </div>
          )}
          {(!compact || (q && open)) && (isPath ? paths.length === 0 : items.every((i) => i.kind === "web" || i.kind === "url")) && (
            <div className="px-2 py-1.5 lb-muted" style={{ fontSize: "var(--lb-small)" }}>
              {isPath ? t("search.noPath") : t("search.noResults")}
            </div>
          )}
          {(!compact || open) && items.map((item, i) => {
            const active = i === selected;
            const common = {
              "data-active": active,
              onMouseEnter: () => setSelected(i),
              onClick: () => run(item),
              className: "lb-row flex w-full items-center gap-2.5 rounded-lg border-none bg-transparent px-2 py-1.5 text-start",
              style: { color: "var(--lb-text)" },
            };
            if (item.kind === "path") {
              const Icon = item.hit.isDir ? Folder : File;
              return (
                <button key={item.hit.path} data-testid="search-path" {...common}>
                  <Icon size={18} className="mx-[3px] shrink-0" style={{ color: item.hit.isDir ? "var(--lb-accent)" : "var(--lb-muted)" }} />
                  <span className="min-w-0 flex-1 truncate font-medium">{item.hit.exact && item.hit.isDir ? t("search.openFolder", { name: item.hit.name }) : item.hit.name}</span>
                  <span className="max-w-[45%] shrink-0 truncate lb-faint" style={{ fontSize: "var(--lb-small)", direction: "rtl" }} title={item.hit.path}>
                    {item.hit.path}
                  </span>
                </button>
              );
            }
            if (item.kind === "app") {
              return (
                <button key={item.hit.path} data-testid="search-hit" {...common} onContextMenu={(e) => openPinMenu(e, item.hit)}>
                  <AppIcon iconKey={item.hit.path} />
                  <span className="min-w-0 flex-1 truncate font-medium">{item.hit.name}</span>
                  <span className="max-w-[40%] shrink-0 truncate lb-faint" style={{ fontSize: "var(--lb-small)" }}>
                    {item.hit.folder ?? t("search.app")}
                  </span>
                </button>
              );
            }
            const isArmed = armed === itemKey(item);
            const armedStyle = isArmed ? { color: "var(--lb-red)", boxShadow: "inset 0 0 0 1px var(--lb-red)" } : undefined;
            if (item.kind === "calc") {
              return (
                <button key="calc" data-testid="search-calc" {...common}>
                  <Calculator size={18} className="mx-[3px] shrink-0" style={{ color: "var(--lb-accent)" }} />
                  <span className="min-w-0 flex-1 truncate">
                    <span className="lb-muted">{item.expression} = </span>
                    <span className="font-semibold tabular-nums">{item.value}</span>
                  </span>
                  <span className="shrink-0 lb-faint" style={{ fontSize: "var(--lb-small)" }}>
                    {copied ? t("palette.copied") : t("palette.copy")}
                  </span>
                </button>
              );
            }
            if (item.kind === "window") {
              return (
                <button key={itemKey(item)} data-testid="search-window" {...common}>
                  <AppIcon iconKey={item.iconKey} />
                  <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
                  <span className="flex max-w-[40%] shrink-0 items-center gap-1 truncate lb-faint" style={{ fontSize: "var(--lb-small)" }}>
                    <AppWindow size={11} className="shrink-0" /> {item.app}
                  </span>
                </button>
              );
            }
            if (item.kind === "action") {
              const def = ACTIONS.find((a) => a.id === item.id)!;
              const Icon = def.icon;
              return (
                <button key={item.id} data-testid="search-action" {...common} style={{ ...common.style, ...armedStyle }}>
                  <Icon size={18} className="mx-[3px] shrink-0" style={{ color: isArmed ? "var(--lb-red)" : "var(--lb-accent)" }} />
                  <span className="min-w-0 flex-1 truncate font-medium">{isArmed ? t("palette.confirm", { action: t(def.label) }) : t(def.label)}</span>
                  <span className="shrink-0 lb-faint" style={{ fontSize: "var(--lb-small)" }}>
                    {t("palette.command")}
                  </span>
                </button>
              );
            }
            if (item.kind === "hung" || item.kind === "none-hung") {
              const label = item.kind === "none-hung" ? t("palette.noneHung") : isArmed ? t("palette.confirm", { action: t("palette.endTask", { name: item.app.name }) }) : t("palette.endTask", { name: item.app.name });
              return (
                <button key={itemKey(item)} data-testid="search-hung" {...common} style={{ ...common.style, ...armedStyle }} disabled={item.kind === "none-hung"}>
                  {item.kind === "hung" ? <AppIcon iconKey={item.app.iconKey} /> : <OctagonX size={18} className="mx-[3px] shrink-0 lb-muted" />}
                  <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
                  {item.kind === "hung" && (
                    <span className="max-w-[40%] shrink-0 truncate lb-faint" style={{ fontSize: "var(--lb-small)" }}>
                      {t("palette.notResponding")}
                    </span>
                  )}
                </button>
              );
            }
            if (item.kind === "clip") {
              return (
                <button key={itemKey(item)} data-testid="search-clip" {...common}>
                  <ClipboardPaste size={18} className="mx-[3px] shrink-0 lb-muted" />
                  <span className="min-w-0 flex-1 truncate">{item.clip.text.replace(/\s+/g, " ")}</span>
                  <span className="shrink-0 lb-faint" style={{ fontSize: "var(--lb-small)" }}>
                    {t("palette.paste")}
                  </span>
                </button>
              );
            }
            const label = item.kind === "url" ? t("search.openUrl", { url: item.url }) : t("search.web", { q: item.query });
            return (
              <button key={item.kind} {...common}>
                <Globe size={18} className="mx-[3px] shrink-0 lb-muted" />
                <span className="min-w-0 flex-1 truncate">{label}</span>
              </button>
            );
          })}
          <div className="mt-1 px-2 lb-faint" style={{ fontSize: "calc(var(--lb-small) - 1px)" }}>
            {t("search.hint")}
          </div>
          {error && (
            <div className="truncate px-2" style={{ fontSize: "var(--lb-small)", color: "var(--lb-red)" }} title={error}>
              {error}
            </div>
          )}
          {ctx && (
            <ContextMenu
              x={ctx.x}
              y={ctx.y}
              preferUp={getHub().position === "bottom"}
              onClose={() => setCtx(null)}
              items={[
                {
                  id: "admin",
                  label: t("apps.runAsAdmin"),
                  icon: ShieldCheck,
                  disabled: !canElevate(ctx.hit.path),
                  onSelect: () => void ipc.launchAppAdmin(ctx.hit.path).then(dismiss, (e) => setError(errorMessage(e))),
                },
                ctx.pinned
                  ? { id: "unpin", label: t("apps.unpin"), icon: PinOff, onSelect: () => ipc.unpinApp(ctx.hit.path).catch((e) => setError(errorMessage(e))) }
                  : { id: "pin", label: t("apps.pin"), icon: Pin, onSelect: () => ipc.pinApp(ctx.hit.path, ctx.hit.name, ctx.hit.path).catch((e) => setError(errorMessage(e))) },
                uninstallItem(ctx.hit.path, ctx.hit.name, setError, dismiss),
              ]}
            />
          )}
        </div>
      </Popover>
    </>
  );
}
