// « Fil de la journée » (today's calendar events on a line, with a now marker) and « Lever et coucher
// du soleil » (computed on this PC from the weather location: providers/sun.rs, no network).

import { Moon, Sun, Sunrise, Sunset } from "lucide-react";
import { openSettings, WidgetCard } from "../components/ui";
import { useI18n } from "../i18n";
import { clamp, formatCountdown, formatDuration, formatHour, formatTime } from "../lib/format";
import { useNow, usePolled, usePreview, useProvider } from "../lib/hooks";
import { ipc } from "../lib/ipc";
import type { CalendarData, CalendarEvent, SunTimes, WidgetProps } from "../types/orbit";

const HOUR = 3_600_000;

// ---------------------------------------------------------------- day timeline

/** The window the line covers: 8:00–20:00, widened to every event of the day and to now ± 1 h. */
function timelineWindow(dayStart: number, events: { start: number; end: number }[], now: number): [number, number] {
  const floorHour = (ms: number) => Math.floor(ms / HOUR) * HOUR;
  const ceilHour = (ms: number) => Math.ceil(ms / HOUR) * HOUR;
  let from = dayStart + 8 * HOUR;
  let to = dayStart + 20 * HOUR;
  for (const e of events) {
    from = Math.min(from, floorHour(e.start));
    to = Math.max(to, ceilHour(e.end));
  }
  from = Math.min(from, floorHour(now - HOUR));
  to = Math.max(to, ceilHour(now + HOUR));
  return [Math.max(dayStart, from), Math.min(dayStart + 24 * HOUR, to)];
}

export function DayTimelineWidget({ span }: WidgetProps) {
  const { t } = useI18n();
  const view = useProvider<CalendarData>("calendar");
  const nowMs = useNow(60_000); // minute countdown; aligned ticks flip it on time
  const now = new Date(nowMs);
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayEnd = dayStart + 24 * HOUR;

  const all = view.data?.events ?? [];
  const today = all
    .filter((e: CalendarEvent) => !e.allDay)
    .map((e) => ({ e, start: new Date(e.start).getTime(), end: new Date(e.end).getTime() }))
    .filter((x) => x.end > dayStart && x.start < dayEnd)
    .sort((a, b) => a.start - b.start);
  const allDay = all.filter((e) => e.allDay && new Date(e.end).getTime() > dayStart && new Date(e.start).getTime() < dayEnd).length;
  const [from, to] = timelineWindow(dayStart, today, nowMs);
  const pct = (ms: number) => clamp(((ms - from) / (to - from)) * 100, 0, 100);

  const current = today.find((x) => x.start <= nowMs && nowMs < x.end);
  const next = today.find((x) => x.start > nowMs);
  const title = (x: { e: CalendarEvent }) => (view.isSample ? t("toast.test.sampleMeeting") : x.e.title);
  let headline: string;
  if (!view.data) headline = view.status === "loading" ? t("common.loading") : t("timeline.connect");
  else if (current) headline = t("timeline.now", { title: title(current) });
  else if (next) headline = `${title(next)} · ${formatCountdown((next.start - nowMs) / 60_000)}`;
  else headline = t("timeline.free");

  // Hour ticks: every 3 h on 3x1, every 4 h on 2x1.
  const step = (span === "3x1" ? 3 : 4) * HOUR;
  const ticks: number[] = [];
  for (let h = Math.ceil(from / step) * step; h <= to; h += step) ticks.push(h);

  return (
    <WidgetCard span={span} title={headline} onClick={view.data ? undefined : () => openSettings("calendar")} className={view.data ? "" : "cursor-pointer"}>
      <div className="flex w-full min-w-0 flex-col justify-center gap-px">
        <div className="flex min-w-0 items-baseline gap-1.5 leading-tight">
          <span className="truncate font-semibold" style={{ fontSize: "var(--lb-small)" }}>{headline}</span>
          {allDay > 0 && <span className="shrink-0 lb-muted" style={{ fontSize: "calc(var(--lb-small) - 1px)" }}>· {t("timeline.allDay", { n: allDay })}</span>}
        </div>
        <div className="relative h-[10px]" role="img" aria-label={headline}>
          <span className="absolute inset-x-0 top-1/2 h-[2px] -translate-y-1/2 rounded-full" style={{ background: "var(--lb-track)" }} />
          {ticks.map((h) => (
            <span key={h} className="absolute top-1/2 h-[6px] w-px -translate-y-1/2" style={{ left: `${pct(h)}%`, background: "var(--lb-faint)" }} />
          ))}
          {today.map((x) => {
            const left = pct(x.start);
            const width = Math.max(1.2, pct(x.end) - left);
            const past = x.end <= nowMs;
            return (
              <span
                key={x.e.uid}
                title={`${title(x)} · ${formatTime(new Date(x.start))}–${formatTime(new Date(x.end))}`}
                className="absolute top-1/2 h-[8px] -translate-y-1/2 rounded-full"
                style={{ left: `${left}%`, width: `${width}%`, background: x === current ? "var(--lb-green)" : "var(--lb-accent)", opacity: past ? 0.4 : 1 }}
              />
            );
          })}
          <span className="absolute top-0 h-full w-[2px] -translate-x-1/2 rounded-full" style={{ left: `${pct(nowMs)}%`, background: "var(--lb-red)" }} />
        </div>
        {span === "3x1" && (
          <div className="lb-hour-labels relative h-[9px] leading-none lb-faint" aria-hidden style={{ fontSize: "9px" }}>
            {ticks.map((h) => (
              <span key={h} className="absolute -translate-x-1/2 tabular-nums" style={{ left: `clamp(10px, ${pct(h)}%, 100% - 10px)` }}>{formatHour(new Date(h))}</span>
            ))}
          </div>
        )}
      </div>
    </WidgetCard>
  );
}

// ---------------------------------------------------------------- sunrise & sunset

function sampleSun(): SunTimes {
  const d = new Date();
  const at = (days: number, h: number, m: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, h, m).getTime();
  const day = (days: number) => ({ sunrise: at(days, 7, 42), sunset: at(days, 17, 5), solarNoon: at(days, 12, 23), polar: "" as const });
  return { today: day(0), tomorrow: day(1) };
}

/** Sun's arc over the horizon; `progress` 0 at sunrise .. 1 at sunset, null at night. */
function SunArc({ progress }: { progress: number | null }) {
  const cx = 22, cy = 20, r = 17;
  const angle = Math.PI * (1 - (progress ?? 0));
  const x = cx + r * Math.cos(angle);
  const y = cy - r * Math.sin(angle);
  return (
    <svg width={44} height={24} viewBox="0 0 44 24" className="shrink-0" aria-hidden>
      <line x1={1} y1={cy} x2={43} y2={cy} stroke="var(--lb-faint)" strokeWidth={1} />
      <path d={`M${cx - r},${cy} A${r},${r} 0 0 1 ${cx + r},${cy}`} fill="none" stroke="var(--lb-track)" strokeWidth={1.6} strokeDasharray="2 2.5" />
      {progress !== null && (
        <>
          <path d={`M${cx - r},${cy} A${r},${r} 0 0 1 ${x.toFixed(2)},${y.toFixed(2)}`} fill="none" stroke="var(--lb-amber)" strokeWidth={1.8} strokeLinecap="round" />
          <circle cx={x} cy={y} r={3.6} fill="var(--lb-amber)" />
        </>
      )}
    </svg>
  );
}

export function SunWidget({ span, preview }: WidgetProps) {
  const { t } = useI18n();
  const isPreview = usePreview() || preview;
  // The location can change in Settings: re-read every 15 min (the computation is local and cheap).
  const [live] = usePolled(ipc.sunTimes, 15 * 60_000, !isPreview);
  const nowMs = useNow(60_000);
  const sun = isPreview ? sampleSun() : live;

  if (!sun) {
    return (
      <WidgetCard span={span}>
        <span className="truncate lb-muted">{t("common.loading")}</span>
      </WidgetCard>
    );
  }

  const { today, tomorrow } = sun;
  if (today.polar) {
    const day = today.polar === "day";
    const Icon = day ? Sun : Moon;
    return (
      <WidgetCard span={span} title={day ? t("sun.polarDay") : t("sun.polarNight")}>
        <div className={`flex w-full min-w-0 items-center gap-2 ${span === "1x1" ? "justify-center" : ""}`}>
          <Icon size={17} strokeWidth={2.2} className="shrink-0" style={{ color: "var(--lb-amber)" }} />
          {span !== "1x1" && <span className="truncate font-semibold">{day ? t("sun.polarDay") : t("sun.polarNight")}</span>}
        </div>
      </WidgetCard>
    );
  }

  const rise = today.sunrise ?? 0;
  const set = today.sunset ?? 0;
  const daytime = nowMs >= rise && nowMs < set;
  // Next event: today's sunrise, today's sunset, then tomorrow's sunrise.
  const nextIsSet = daytime;
  const nextAt = nowMs < rise ? rise : daytime ? set : (tomorrow.sunrise ?? rise + 24 * HOUR);
  const Icon = nextIsSet ? Sunset : Sunrise;
  const label = nextIsSet ? t("sun.sunset") : t("sun.sunrise");
  const progress = daytime ? (nowMs - rise) / (set - rise) : null;
  const daylight = formatDuration((set - rise) / 1000);
  const countdown = formatCountdown((nextAt - nowMs) / 60_000);
  const title = `${t("sun.sunrise")} ${formatTime(new Date(rise))} · ${t("sun.sunset")} ${formatTime(new Date(set))} · ${t("sun.daylight", { d: daylight })}`;

  if (span === "1x1") {
    return (
      <WidgetCard span={span} title={title}>
        <div className="flex w-full min-w-0 flex-col items-center leading-tight">
          <Icon size={15} strokeWidth={2.2} style={{ color: "var(--lb-amber)" }} />
          <span className="font-semibold tabular-nums" style={{ fontSize: "var(--lb-small)" }}>{formatTime(new Date(nextAt))}</span>
        </div>
      </WidgetCard>
    );
  }

  return (
    <WidgetCard span={span} title={title}>
      <div className="flex w-full min-w-0 items-center gap-2">
        <SunArc progress={progress} />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex min-w-0 items-center gap-1 font-semibold">
            <Icon size={12} strokeWidth={2.6} className="shrink-0" style={{ color: "var(--lb-amber)" }} />
            <span className="truncate">{label} {formatTime(new Date(nextAt))}</span>
          </div>
          <div className="truncate lb-muted" style={{ fontSize: "var(--lb-small)" }}>
            {span === "3x1" ? `${countdown} · ${t("sun.daylight", { d: daylight })}` : countdown}
          </div>
        </div>
      </div>
    </WidgetCard>
  );
}
