import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { getHub, setHub, useHub } from "../engine/DataHub";
import { SAMPLE_MEDIA, SAMPLE_PROVIDER_DATA, sampleTelemetry } from "../widgets/samples";
import { sameAppList } from "./dockApps";
import { errorMessage, ipc, subscribe, type TelemetryPart } from "./ipc";
import type { AppEntry, MediaState, ProviderId, ProviderResult, Settings, TelemetrySample } from "../types/orbit";

/** True inside the widget picker: hooks fall back to sample data so previews are never empty. */
export const PreviewContext = createContext(false);

export function usePreview(): boolean {
  return useContext(PreviewContext);
}

/** Re-read after a saved pin edit even if a previous window scan is still
 * in flight. Never let an older reply bring back a removed pin. */
export function useAppList(view: "dock" | "preview" | "menu" | "settings", onError?: (message: string) => void) {
  const [apps, setApps] = useState<AppEntry[]>([]);
  const hidden = useHub((s) => view === "dock" && s.fullscreen);
  const scope = useHub((s) => s.settings?.appsScope);
  useEffect(() => {
    if (hidden) return;
    let alive = true;
    let pending = false;
    let changed = false;
    let focusTimer = 0;
    const load = async (invalidate = false) => {
      if (!alive) return;
      if (pending) {
        changed ||= invalidate;
        return;
      }
      pending = true;
      try {
        const list = await ipc.listApps();
        if (alive && !changed) {
          const next = view === "preview" ? list.slice(0, 5) : list;
          setApps((current) => sameAppList(current, next) ? current : next);
        }
      } catch (err) {
        if (alive && !changed) onError?.(errorMessage(err));
      } finally {
        pending = false;
        if (changed && alive) {
          changed = false;
          void load();
        }
      }
    };
    const offPins = subscribe("apps:pins-changed", () => void load(true));
    const offFocus = view === "dock" && subscribe("apps:foreground", () => {
      window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(() => void load(true), 60);
    });
    void load();
    const period = view === "dock" ? 1500 : view === "settings" ? 3000 : 0;
    const timer = period ? window.setInterval(() => void load(), period) : 0;
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.clearTimeout(focusTimer);
      offPins();
      if (offFocus) offFocus();
    };
  }, [view, hidden, scope, onError]);
  return apps;
}

/**
 * Wall clock that re-renders every `intervalMs` (0 = frozen: a stopped timer needs no ticks). Ticks land
 * just after wall-clock multiples of the interval, so a minute readout on `useNow(60_000)` flips on time.
 * While the dock is hidden behind a fullscreen app nobody can see the result, so the timer stops unless
 * `essential`, e.g. a running Pomodoro that must still notice its deadline.
 */
export function useNow(intervalMs = 1000, essential = false): number {
  const [now, setNow] = useState(() => Date.now());
  const hidden = useHub((s) => s.fullscreen);
  const paused = intervalMs <= 0 || (hidden && !essential);
  useEffect(() => {
    if (paused) return;
    let timer = 0;
    const tick = () => {
      const t = Date.now();
      setNow(t);
      // +4 ms: a timer fired a hair early must not land just before the boundary it was aiming at.
      timer = window.setTimeout(tick, intervalMs - (t % intervalMs) + 4);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [intervalMs, paused]);
  return now;
}

/**
 * Value of `load()` refreshed every `everyMs` while `enabled`; paused while the dock is hidden behind
 * a fullscreen app. `load` must be a stable function (an `ipc.*` method).
 */
export function usePolled<T>(load: () => Promise<T>, everyMs: number, enabled: boolean): [T | null, (v: T) => void] {
  const [value, setValue] = useState<T | null>(null);
  const hidden = useHub((s) => s.fullscreen);
  useEffect(() => {
    if (!enabled || hidden) return;
    let alive = true;
    // An unchanged answer keeps the current value: no re-render of the widget (and its flyout) every tick.
    const run = () =>
      void load()
        .then((v) => alive && setValue((prev) => (prev !== null && JSON.stringify(prev) === JSON.stringify(v) ? prev : v)))
        .catch(() => undefined);
    run();
    const timer = window.setInterval(run, everyMs);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [load, everyMs, enabled, hidden]);
  return [value, setValue];
}

export function useSettings(): Settings | null {
  return useHub((s) => s.settings);
}

export async function patchSettings(mutate: (s: Settings) => Settings): Promise<Settings | null> {
  const current = getHub().settings ?? (await ipc.getSettings());
  const next = mutate(structuredClone(current));
  setHub({ settings: next });
  return ipc.updateSettings(next);
}

export interface ProviderView<T> {
  status: ProviderResult["status"] | "loading";
  data: T | null;
  error: string | null;
  fetchedAt: number | null;
  isSample: boolean;
}

export function useProvider<T>(id: ProviderId): ProviderView<T> {
  const preview = usePreview();
  const result = useHub((s) => s.providers[id]);
  return useMemo(() => {
    if (result?.data) {
      return { status: result.status, data: result.data as T, error: result.error, fetchedAt: result.fetchedAt, isSample: false };
    }
    if (preview && SAMPLE_PROVIDER_DATA[id]) {
      return { status: "simulated", data: SAMPLE_PROVIDER_DATA[id] as T, error: null, fetchedAt: null, isSample: true };
    }
    if (!result) return { status: "loading", data: null, error: null, fetchedAt: null, isSample: false };
    return { status: result.status, data: null, error: result.error, fetchedAt: result.fetchedAt, isSample: false };
  }, [result, preview, id]);
}

const SAMPLE_TELEMETRY = sampleTelemetry();

/** Live telemetry readers mounted in this window, each with the costly parts it reads. The backend samples only while
 *  some window has a reader, and reads a part only while some reader wants it. */
const telemetryReaders = new Map<number, readonly TelemetryPart[]>();
let nextReader = 0;
let sentDemand: string | null = null;
let demandQueued = false;

/** Tell the backend what this window reads now. Queued to the end of the commit: a tile whose parts change unmounts
 *  its old reader and mounts the new one in one go, never a « nobody reads » in between. */
function queueTelemetryDemand(): void {
  if (demandQueued) return;
  demandQueued = true;
  queueMicrotask(() => {
    demandQueued = false;
    const wanted = telemetryReaders.size > 0;
    const parts = [...new Set([...telemetryReaders.values()].flat())].sort();
    const key = wanted ? `on:${parts.join(",")}` : "off";
    if (key === sentDemand) return;
    sentDemand = key;
    const retryLater = () => {
      // Not delivered: the next change sends it again instead of being taken as already known.
      if (sentDemand === key) sentDemand = null;
    };
    try {
      void ipc.setTelemetryDemand(wanted, parts).catch(retryLater);
    } catch {
      retryLater();
    }
  });
}

// A reloaded page starts with no reader: say so, or the backend would keep sampling for the page it replaced.
queueTelemetryDemand();

const NO_PARTS: readonly TelemetryPart[] = [];

/** The last minute of telemetry. `parts`: the costly readings this caller shows (GPU, radios, connection, disk). */
export function useTelemetry(parts: readonly TelemetryPart[] = NO_PARTS): TelemetrySample[] {
  const preview = usePreview();
  const live = useHub((s) => s.telemetry);
  const key = [...new Set(parts)].sort().join(",");
  useEffect(() => {
    if (preview) return;
    const id = nextReader++;
    telemetryReaders.set(id, key ? (key.split(",") as TelemetryPart[]) : NO_PARTS);
    queueTelemetryDemand();
    return () => {
      telemetryReaders.delete(id);
      queueTelemetryDemand();
    };
  }, [preview, key]);
  return preview && live.length < 2 ? SAMPLE_TELEMETRY : live;
}

export function useMedia(): MediaState {
  const preview = usePreview();
  const media = useHub((s) => s.media);
  return preview && !media.available ? SAMPLE_MEDIA : media;
}

/** Persisted per-widget UI state (pomodoro progress, stopwatch, etc.). */
export function useLocalState<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  const set = (v: T | ((p: T) => T)) => {
    setValue((prev) => {
      const next = typeof v === "function" ? (v as (p: T) => T)(prev) : v;
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* storage unavailable: state stays in memory */
      }
      return next;
    });
  };
  return [value, set];
}
