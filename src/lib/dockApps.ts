// Pure helpers for the dock's app icons (self-check: node scripts/check-dock-apps.mjs).
import type { AppEntry } from "../types/orbit";

/** Compare scans in display order without serializing and retaining a copy of every path and title. */
export function sameAppList(current: AppEntry[], next: AppEntry[]): boolean {
  if (current.length !== next.length) return false;
  for (let i = 0; i < current.length; i++) {
    const a = current[i];
    const b = next[i];
    if (a.id !== b.id || a.name !== b.name || a.iconKey !== b.iconKey || a.isActive !== b.isActive ||
        a.exePath !== b.exePath || a.pinnedPath !== b.pinnedPath || a.launchPath !== b.launchPath ||
        a.windows.length !== b.windows.length) return false;
    for (let j = 0; j < a.windows.length; j++) {
      const x = a.windows[j];
      const y = b.windows[j];
      if (x.hwnd !== y.hwnd || x.title !== y.title || x.isMinimized !== y.isMinimized || x.isActive !== y.isActive) return false;
    }
  }
  return true;
}

/** Wheel step choices over an app icon (Settings › Widgets). */
export const APP_VOLUME_STEPS = [1, 2, 5] as const;
export type AppVolumeStep = (typeof APP_VOLUME_STEPS)[number];

/** Executable key shared by window lists, audio sessions and SMTC ids: "C:\x\Spotify.exe" -> "spotify". */
export function exeKey(name: string): string {
  const base = (name.split("!").pop() ?? name).split(/[\\/]/).pop() ?? "";
  return base.toLowerCase().replace(/\.exe$/, "");
}

/** One wheel notch: up = louder. An unknown step falls back to 5; the result stays in 0..100. */
export function stepVolume(current: number, deltaY: number, step: number): number {
  if (deltaY === 0) return current;
  const size = (APP_VOLUME_STEPS as readonly number[]).includes(step) ? step : 5;
  return Math.min(100, Math.max(0, Math.round(current) + (deltaY < 0 ? size : -size)));
}

/** `order` first (saved ids), then every other app in the backend's order; `max` > 0 keeps the first `max`. */
export function orderApps<T extends { id: string; exePath?: string | null }>(apps: T[], order: readonly string[], max = 0): T[] {
  if (!order.length) return max > 0 ? apps.slice(0, max) : apps.slice();
  const ranks = new Map<string, number>();
  order.forEach((id, i) => {
    const key = id.toLowerCase();
    if (!ranks.has(key)) ranks.set(key, i);
  });
  // A packaged app could previously have been ordered by its executable.
  // Never give that position to multiple apps hosted by the same process.
  const counts = new Map<string, number>();
  for (const app of apps) {
    const exe = app.exePath?.toLowerCase();
    if (exe) counts.set(exe, (counts.get(exe) ?? 0) + 1);
  }
  const rank = (a: T, i: number) => {
    const key = a.id.toLowerCase();
    const exe = a.exePath?.toLowerCase();
    const legacy = exe && key.startsWith("shell:appsfolder\\") && key.includes("!") && counts.get(exe) === 1;
    return ranks.get(key) ?? (legacy ? ranks.get(exe) : undefined) ?? order.length + i;
  };
  const sorted = apps.map((a, i) => ({ a, r: rank(a, i) })).sort((x, y) => x.r - y.r).map((x) => x.a);
  return max > 0 ? sorted.slice(0, max) : sorted;
}

/** The ids after moving `from` to `to` (indices in `ids`). */
export function moveId(ids: readonly string[], from: number, to: number): string[] {
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(Math.max(0, Math.min(to, next.length)), 0, moved);
  return next;
}
