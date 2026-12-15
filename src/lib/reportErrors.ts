import { ipc } from "./ipc";

const MAX_PER_MINUTE = 20;

function describe(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}${value.stack ? `\n${value.stack.split("\n").slice(1, 4).join("\n")}` : ""}`;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

let actionWindowStart = 0;
let actionsSent = 0;

/**
 * One Orbit action for the bug report's « what happened before » trail (backend memory only, last 50). Code names
 * only (widget ids, menu ids, test ids, exe names): never typed text or window titles.
 */
export function noteAction(what: string): void {
  const now = Date.now();
  if (now - actionWindowStart > 60_000) {
    actionWindowStart = now;
    actionsSent = 0;
  }
  if (++actionsSent > 120) return;
  void ipc.reportAction(what.slice(0, 240)).catch(() => undefined);
}

/** Menu ids like `launch-<path>` / `recent-<path>` carry a path: keep only their prefix. */
export function safeId(id: string): string {
  return /[\\/:]/.test(id) ? id.split("-")[0] : id;
}

/** What a dock click hit, by code name; null outside the dock's own controls. */
function controlName(target: EventTarget | null): string | null {
  const el = target instanceof Element ? target : null;
  const app = el?.closest<HTMLElement>("[data-app-id]");
  if (app?.dataset.appId) return `app icon ${app.dataset.appId.split(/[\\/]/).pop()}`;
  const widget = el?.closest<HTMLElement>("[data-widget]")?.dataset.widget;
  if (widget) return `widget ${widget}`;
  const control = el?.closest<HTMLElement>("[data-testid]")?.dataset.testid;
  return control ? control : null;
}

/** Dock windows: clicks and right-clicks on the dock's controls, into the trail. */
export function installActivityTrail(): () => void {
  const onClick = (e: MouseEvent) => {
    const what = controlName(e.target);
    if (what) noteAction(`clicked ${what}`);
  };
  const onMenu = (e: MouseEvent) => noteAction(`right-clicked ${controlName(e.target) ?? "the dock"}`);
  window.addEventListener("click", onClick, true);
  window.addEventListener("contextmenu", onMenu, true);
  return () => {
    window.removeEventListener("click", onClick, true);
    window.removeEventListener("contextmenu", onMenu, true);
  };
}

/**
 * Sends this window's uncaught errors, rejected promises and console.error / console.warn to the
 * backend's last-50-errors ring (local only; it leaves the PC only inside a bug report the user sends).
 */
export function installErrorReporter(): () => void {
  let windowStart = 0;
  let sent = 0;
  const send = (level: "warn" | "error", parts: unknown[]) => {
    const now = Date.now();
    if (now - windowStart > 60_000) {
      windowStart = now;
      sent = 0;
    }
    if (++sent > MAX_PER_MINUTE) return;
    // Never console.* here: a failing invoke would report itself in a loop.
    void ipc.reportClientError(level, parts.map(describe).join(" ").slice(0, 600)).catch(() => undefined);
  };
  const onError = (e: ErrorEvent) => send("error", [e.error ?? e.message, `(${e.filename?.split("/").pop() ?? "?"}:${e.lineno})`]);
  const onRejection = (e: PromiseRejectionEvent) => send("error", ["Unhandled rejection:", e.reason]);
  const { error, warn } = console;
  console.error = (...args: unknown[]) => {
    send("error", args);
    error.apply(console, args);
  };
  console.warn = (...args: unknown[]) => {
    send("warn", args);
    warn.apply(console, args);
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    console.error = error;
    console.warn = warn;
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
