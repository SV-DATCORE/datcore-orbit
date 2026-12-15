import { AppWindow, Check, ChevronDown, LoaderCircle, Power, Shield, ShieldAlert, ShieldQuestionMark, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { APP_ICON_URL } from "../engine/ThemeEngine";
import { useI18n, type TranslationKey } from "../i18n";
import { ipc } from "../lib/ipc";
import type { TrayIcon } from "../types/orbit";

/** Never reuse a cached notification badge for a live Windows Security check. */
export function TrayGlyph({ icon, size }: { icon: TrayIcon; size: number }) {
  if (icon.securityStatus === "attention") return <ShieldAlert size={size} color="var(--lb-amber)" />;
  if (icon.securityStatus === "unknown") return <ShieldQuestionMark size={size} className="lb-muted" />;
  // Windows can keep Orbit's previous IconSnapshot across upgrades.
  const src = icon.isSelf ? APP_ICON_URL : icon.iconPng;
  if (src) return <img src={src} alt="" draggable={false} className="object-contain" style={{ width: size, height: size }} />;
  if (icon.securityStatus) return <Shield size={size} color="#2498ef" />;
  return <AppWindow size={size - 2} className="lb-muted" />;
}

// A late poll must not bring back a tray icon after a successful quit.
let lastIcons: TrayIcon[] = [];
export function useTrayIcons(active: boolean) {
  const [icons, setIcons] = useState(lastIcons);
  const [loaded, setLoaded] = useState(lastIcons.length > 0);
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const request = ++seq.current;
    try {
      const next = await ipc.getTrayIcons();
      if (request !== seq.current) return;
      lastIcons = next;
      setIcons(next);
      setLoaded(true);
      setFailed(false);
    } catch {
      if (request === seq.current) setFailed(true);
    }
  }, []);
  useEffect(() => {
    if (!active) return;
    // Enumeration can take longer than a refresh interval while Explorer starts.
    let disposed = false;
    let polling = false;
    let timer: number | undefined;
    async function poll() {
      window.clearTimeout(timer);
      if (disposed || document.hidden || polling) return;
      polling = true;
      await load();
      polling = false;
      if (!disposed && !document.hidden) timer = window.setTimeout(poll, 3000);
    }
    void poll();
    document.addEventListener("visibilitychange", poll);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [active, load]);
  return { icons, loaded, failed, load };
}

type StopState = { icon: TrayIcon } & (
  | { kind: "busy" | "done" }
  | { kind: "confirm"; ticket: number }
  | { kind: "error"; message: TranslationKey }
);

export function useTrayStop(reload: () => Promise<void>) {
  const [state, setState] = useState<StopState | null>(null);
  const running = useRef(false);
  const stop = async (icon: TrayIcon, ticket?: number) => {
    if (running.current || !icon.canQuit || icon.isSelf) return;
    running.current = true;
    setState({ icon, kind: "busy" });
    try {
      const result = await ipc.trayIconAction(icon, ticket === undefined ? "quit" : "forceQuit", ticket);
      if (typeof result === "object" && result && Number.isInteger(result.stillOpen)) {
        setState({ icon, kind: "confirm", ticket: result.stillOpen });
      } else if (result === "closed" || result === "terminated") {
        setState({ icon, kind: "done" });
      } else {
        setState({ icon, kind: "error", message: "tray.running" });
      }
    } catch (e) {
      const message = e === "tray_changed" ? "tray.changed" : e === "tray_running" ? "tray.running" : "tray.denied";
      setState({ icon, kind: "error", message });
    } finally {
      running.current = false;
      void reload();
    }
  };
  useEffect(() => {
    if (state?.kind !== "done" && state?.kind !== "confirm") return;
    const timer = window.setTimeout(() => setState(null), state.kind === "done" ? 3500 : 60000);
    return () => window.clearTimeout(timer);
  }, [state]);
  const dismiss = useCallback(() => {
    if (!running.current) setState(null);
  }, []);
  return { state, stop, dismiss, blocked: state?.kind === "busy" || state?.kind === "confirm" };
}

export function StopNotice({ control }: { control: ReturnType<typeof useTrayStop> }) {
  const { t } = useI18n();
  const { state, dismiss, stop } = control;
  const notice = useRef<HTMLDivElement>(null);
  const messageId = useId();
  useEffect(() => {
    if (state) notice.current?.scrollIntoView({ block: "nearest" });
  }, [state]);
  if (!state) return null;
  const { icon } = state;
  const confirm = state.kind === "confirm";
  const message = state.kind === "error" ? state.message : confirm ? "tray.stillOpen" : state.kind === "busy" ? "tray.stopping" : "tray.stopped";
  const button = "lb-focus cursor-pointer rounded-lg border-none px-2.5 py-1.5 text-[12px] font-semibold";
  return (
    <div ref={notice} data-testid="tray-stop" data-state={state.kind} className="my-1 rounded-xl p-2.5 text-[12px]" style={{ background: "var(--lb-card)" }}
      role={confirm ? "alertdialog" : state.kind === "error" ? "alert" : "status"} aria-label={confirm ? icon.name : undefined}
      aria-describedby={confirm ? messageId : undefined}
      onKeyDown={(e) => { if (e.key === "Escape") dismiss(); }}>
      <div className="flex items-start gap-2">
        {state.kind === "busy" && <LoaderCircle size={15} className="shrink-0 animate-spin" />}
        {state.kind === "done" && <Check size={15} className="shrink-0" style={{ color: "var(--lb-green)" }} />}
        <span id={messageId} className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t(message, { name: icon.name })}</span>
        {!confirm && state.kind !== "busy" && (
          <button type="button" className="lb-icon-btn lb-focus" onClick={dismiss} aria-label={t("common.close")}><X size={14} /></button>
        )}
      </div>
      {confirm && (
        <div className="mt-2 flex flex-wrap justify-end gap-1.5">
          <button type="button" className={button} style={{ background: "var(--lb-track)", color: "inherit" }} autoFocus onClick={dismiss}>{t("sysmenu.cancel")}</button>
          <button type="button" className={button} data-testid="tray-force" style={{ background: "#b32632", color: "#fff" }}
            onClick={() => void stop(icon, state.ticket)}>{t("tray.forceQuit")}</button>
        </div>
      )}
    </div>
  );
}

export function BackgroundApps() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const { icons, loaded, failed, load } = useTrayIcons(open);
  const control = useTrayStop(load);
  const apps = icons.filter((app) => !app.isSelf);
  const [pendingMenu, setPendingMenu] = useState<string | null>(null);
  const [menuError, setMenuError] = useState<string | null>(null);
  async function showMenu(icon: TrayIcon) {
    setMenuError(null);
    setPendingMenu(icon.id);
    try {
      await ipc.trayIconAction(icon, "menu");
    } catch {
      setMenuError(icon.name);
      void load();
    } finally {
      setPendingMenu(null);
    }
  }
  return (
    <section data-setting={t("tray.background")} className="lgs-glass col-span-2 min-w-0 rounded-[24px] p-5">
      <button type="button" className="lb-focus flex w-full items-center gap-2 border-none bg-transparent p-0 text-start text-[13px] font-semibold"
        style={{ color: "inherit" }} aria-expanded={open} onClick={() => { control.dismiss(); setMenuError(null); setOpen(!open); }}>
        <span className="flex-1">{t("tray.background")}</span>
        <ChevronDown size={16} className={open ? "rotate-180" : ""} />
      </button>
      <p className="m-0 mt-0.5 text-[11.5px] lb-muted">{t("tray.backgroundHint")}</p>
      {open && (
        <div className="mt-2">
          <StopNotice control={control} />
          {menuError && <div role="alert" className="text-[12px]">{menuError} · {t("tray.options")} · {t("sysmenu.unavailable")}</div>}
          {failed ? <div role="alert" className="text-[12px]">{t("sysmenu.unavailable")}</div> :
            !apps.length ? <div className="text-[12px] lb-muted">{t(loaded ? "tray.none" : "tray.loading")}</div> :
            apps.map((icon) => (
              <div key={icon.id} className="flex min-w-0 items-center gap-3 border-0 border-t border-solid py-2" style={{ borderColor: "var(--g-hair)" }}>
                <TrayGlyph icon={icon} size={20} />
                <span className="min-w-0 flex-1 truncate text-[12.5px]" title={icon.name}>{icon.name}</span>
                {icon.canShowMenu && (
                  <button type="button" className="lgs-btn lb-focus shrink-0 rounded-full border-none px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
                    aria-label={t("tray.options") + " · " + icon.name} disabled={control.blocked || pendingMenu !== null} onClick={() => void showMenu(icon)}>
                    {t("tray.options")}
                  </button>
                )}
                {icon.canQuit ? (
                  <button type="button" className="lgs-btn lb-focus inline-flex shrink-0 items-center gap-1.5 rounded-full border-none px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
                    aria-label={t("tray.quit") + " · " + icon.name} disabled={control.blocked} onClick={() => void control.stop(icon)}>
                    <Power size={13} />{t("tray.quit")}
                  </button>
                ) : !icon.canShowMenu && <span className="text-[11.5px] lb-muted">{t("sysmenu.unavailable")}</span>}
              </div>
            ))}
        </div>
      )}
    </section>
  );
}
