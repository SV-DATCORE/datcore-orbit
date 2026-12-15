// Live island: a small glass pill above (top dock: below) the dock that springs open for a moment when
// something happens: the playing track changes, a USB drive is plugged in or removed. Volume and
// brightness keys are left out on purpose: Windows already shows its own overlay for those, and two
// would compete. Silent while Do Not Disturb is on or the dock is hidden behind a fullscreen app.

import { Music, Usb } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getHub } from "../engine/DataHub";
import { bus } from "../engine/EventBus";
import { useI18n } from "../i18n";
import { ipc, subscribe } from "../lib/ipc";
import { MAG_HEADROOM } from "../lib/magnify";
import type { DockPosition } from "../types/orbit";

type IslandEvent = { kind: "media"; title: string; artist: string; thumb: string | null } | { kind: "usb"; label: string; added: boolean };

/**
 * Step response of an underdamped spring as a CSS `linear()` easing (Chromium 113+): one ~8 % overshoot,
 * settled in `ms`. omega = natural frequency (rad/s), zeta = damping ratio (< 1).
 */
export function springEasing(omega = 18, zeta = 0.62, samples = 36): { easing: string; ms: number } {
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  const settle = 4.6 / (zeta * omega);
  const points: number[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = (settle * i) / samples;
    const x = 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + (zeta / Math.sqrt(1 - zeta * zeta)) * Math.sin(wd * t));
    points.push(i === samples ? 1 : Number(x.toFixed(4)));
  }
  return { easing: `linear(${points.join(", ")})`, ms: Math.round(settle * 1000) };
}

const SPRING = springEasing();
const SHOW_MS = 2200;
const HEIGHT = 36;
/** Pill radius 18, padding 4 -> cover radius 14 (concentric). */
const PAD = 4;

export function LiveIsland({ position }: { position: DockPosition }) {
  const { t } = useI18n();
  const [event, setEvent] = useState<IslandEvent | null>(null);
  const [shown, setShown] = useState(false);
  const timer = useRef(0);

  useEffect(() => {
    const show = (e: IslandEvent) => {
      const hub = getHub();
      if (hub.fullscreen || hub.settings?.doNotDisturb) return;
      setEvent(e);
      setShown(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setShown(false), SHOW_MS);
    };
    // The first media state and drive list only set the baseline.
    let track: string | undefined;
    let drives: string[] | null = null;
    void ipc
      .usbDrives()
      .then((d) => (drives = d.map((x) => x.id)))
      .catch(() => undefined);
    // The hub's merged state (the raw event may leave the cover out); the latest one is the baseline.
    const offMedia = bus.onWithLatest("media:state", (m) => {
      if (!m.available || m.status !== "Playing" || !m.title) return;
      const key = `${m.title}\u0000${m.artist}`;
      const first = track === undefined;
      if (key === track) return;
      track = key;
      if (!first) show({ kind: "media", title: m.title, artist: m.artist, thumb: m.thumbnail });
    });
    const offUsb = subscribe("usb:changed", () => {
      void ipc
        .usbDrives()
        .then((list) => {
          const before = drives;
          drives = list.map((x) => x.id);
          if (!before) return;
          const added = list.find((d) => !before.includes(d.id));
          if (added) show({ kind: "usb", label: added.label ? `${added.label} (${added.letter})` : added.letter, added: true });
          else if (list.length < before.length) show({ kind: "usb", label: "", added: false });
        })
        .catch(() => undefined);
    });
    return () => {
      offMedia();
      offUsb();
      window.clearTimeout(timer.current);
    };
  }, []);

  if (position === "left" || position === "right") return null;
  const width = !event ? HEIGHT : event.kind === "media" ? 300 : 250;
  const edge = position === "bottom" ? "bottom" : "top";

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="live-island"
      className="lb-island pointer-events-none absolute left-1/2 z-40 flex items-center overflow-hidden"
      style={{
        [edge]: `calc(100% + ${MAG_HEADROOM + 6}px)`,
        height: HEIGHT,
        width: shown ? width : HEIGHT,
        padding: PAD,
        gap: 9,
        borderRadius: HEIGHT / 2,
        opacity: shown ? 1 : 0,
        transform: `translateX(-50%) scale(${shown ? 1 : 0.72})`,
        transformOrigin: position === "bottom" ? "50% 100%" : "50% 0%",
        transition: shown
          ? `width ${SPRING.ms}ms ${SPRING.easing}, transform ${SPRING.ms}ms ${SPRING.easing}, opacity 140ms ease`
          : "width 260ms cubic-bezier(0.4, 0, 1, 1), transform 260ms cubic-bezier(0.4, 0, 1, 1), opacity 220ms ease 60ms",
      }}
    >
      {event?.kind === "media" ? (
        <>
          {event.thumb ? (
            <img src={event.thumb} alt="" className="h-full shrink-0 object-cover" style={{ aspectRatio: "1", borderRadius: HEIGHT / 2 - PAD }} />
          ) : (
            <span className="flex h-full shrink-0 items-center justify-center" style={{ aspectRatio: "1", borderRadius: HEIGHT / 2 - PAD, background: "rgb(255 255 255 / 0.1)" }}>
              <Music size={14} strokeWidth={2.4} />
            </span>
          )}
          <span className="lb-island-text min-w-0 flex-1 leading-tight">
            <span className="block truncate text-[12px] font-semibold">{event.title}</span>
            {event.artist && <span className="block truncate text-[10.5px] lb-muted">{event.artist}</span>}
          </span>
        </>
      ) : event?.kind === "usb" ? (
        <>
          <span className="flex h-full shrink-0 items-center justify-center" style={{ aspectRatio: "1", borderRadius: HEIGHT / 2 - PAD, background: event.added ? "color-mix(in oklch, var(--lb-accent) 30%, transparent)" : "rgb(255 255 255 / 0.1)" }}>
            <Usb size={14} strokeWidth={2.4} />
          </span>
          <span className="lb-island-text min-w-0 flex-1 truncate pe-2 text-[12px] font-semibold">{event.added ? t("island.usbAdded", { name: event.label }) : t("island.usbRemoved")}</span>
        </>
      ) : null}
    </div>
  );
}
