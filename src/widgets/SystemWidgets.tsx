// System telemetry & quick toggles: Wi-Fi / Bluetooth / Hotspot / Focus (DND) pills, live
// sparklines for CPU, RAM, GPU, CPU temperature, network, battery, free storage, keyboard layout.
// Clicking a hardware tile opens the system monitor flyout: the last minute in charts, per-core
// load, the apps using the most memory, VRAM and every fixed drive.

import {
  ArrowDown,
  ArrowUp,
  BatteryCharging,
  BatteryFull,
  BatteryLow,
  BatteryMedium,
  Bluetooth,
  Check,
  Cpu,
  Gpu,
  HardDrive,
  Keyboard,
  MemoryStick,
  Moon,
  RadioTower,
  Thermometer,
  EthernetPort,
  Wifi,
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BluetoothView, WifiView } from "../components/SystemMenu";
import { Popover, ProgressBar, Sparkline, StableValue, WidgetCard, usageColor } from "../components/ui";
import { useI18n, type Translate, type TranslationKey } from "../i18n";
import { formatBytesPerSecond, formatGb, formatPercent } from "../lib/format";
import { errorMessage, ipc, type TelemetryPart } from "../lib/ipc";
import { patchSettings, usePolled, usePreview, useSettings, useTelemetry } from "../lib/hooks";
import type { KeyboardLayoutEntry, SystemDetails, TelemetrySample, TopProcesses, WidgetProps } from "../types/orbit";

// ---------------------------------------------------------------- quick toggles

function TogglePill(props: { icon: LucideIcon; label: string; on: boolean | null; busy: boolean; onClick: () => void; showLabel: boolean; title?: string; expanded?: boolean }) {
  const { icon: Icon, label, on, busy, onClick, showLabel } = props;
  const { t } = useI18n();
  const unavailable = on === null;
  const title = props.title ?? (unavailable ? t("toggle.unavailable", { label }) : on ? t("toggle.on", { label }) : t("toggle.off", { label }));
  return (
    <button
      className="lb-icon-btn lb-focus flex h-full min-w-0 flex-1 flex-col gap-0.5 rounded-[10px]"
      title={title}
      aria-label={title}
      aria-expanded={props.expanded}
      disabled={unavailable || busy}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      style={{
        background: on ? "var(--lb-accent)" : "transparent",
        color: on ? "#fff" : unavailable ? "var(--lb-faint)" : "var(--lb-text)",
        opacity: busy ? 0.6 : 1,
      }}
    >
      <Icon size={15} strokeWidth={2.2} />
      {showLabel && <span className="max-w-full shrink-0 truncate px-0.5" style={{ fontSize: "calc(var(--lb-small) - 1px)", lineHeight: 1.2 }}>{label}</span>}
    </button>
  );
}

export type RadioKey = "wifi" | "bluetooth" | "hotspot";

/** Quick Toggles and the Windows menu show radio states and the connection (wired / Wi-Fi, adapter name). */
const RADIO_PARTS: readonly TelemetryPart[] = ["radios", "network"];

/** Radio states from telemetry with optimistic toggling (Quick Toggles widget + Windows-button menu). */
export function useRadios() {
  const telemetry = useTelemetry(RADIO_PARTS);
  const { t } = useI18n();
  const preview = usePreview();
  const [busy, setBusy] = useState<string | null>(null);
  // Positions set by a click, held until a sample agrees: the backend re-reads radios only every 5th
  // sample (10 s in eco mode), so a fixed 3 s hold bounced the switch back to the old state.
  const [optimistic, setOptimistic] = useState<Partial<Record<RadioKey, { on: boolean; at: number }>>>({});
  const last = telemetry[telemetry.length - 1];
  const radios = last?.radios ?? { wifi: null, bluetooth: null, hotspot: null };

  const state = (key: RadioKey) => optimistic[key]?.on ?? radios[key];
  const release = (keys: RadioKey[]) =>
    setOptimistic((o) => {
      const copy = { ...o };
      keys.forEach((k) => delete copy[k]);
      return copy;
    });

  // Telemetry is the source of truth again once it agrees, or after 15 s (Windows ignored the change).
  useEffect(() => {
    const settled = (Object.keys(optimistic) as RadioKey[]).filter((k) => radios[k] === optimistic[k]?.on || Date.now() - (optimistic[k]?.at ?? 0) > 15_000);
    if (settled.length > 0) release(settled);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `radios` is derived from `last`
  }, [last, optimistic]);

  const toggle = async (key: RadioKey) => {
    if (preview) return;
    const next = !state(key);
    setBusy(key);
    setOptimistic((o) => ({ ...o, [key]: { on: next, at: Date.now() } }));
    try {
      if (key === "hotspot") await ipc.setHotspot(next);
      else await ipc.setRadio(key, next);
    } catch (err) {
      release([key]);
      void ipc.pushToast({ id: `toggle-${key}`, kind: "system", title: t("toggle.failed", { label: t(`toggle.${key}`) }), subtitle: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  return { state, toggle, busy, last };
}

export function QuickTogglesWidget({ span }: WidgetProps) {
  const { t } = useI18n();
  const settings = useSettings();
  const preview = usePreview();
  const { state, toggle, busy, last } = useRadios();
  const cardRef = useRef<HTMLDivElement | null>(null);
  // Left click on Wi-Fi / Bluetooth opens its list (radio switch in the header), like Windows' quick settings.
  // `panel` outlives `open` so the list stays drawn while the flyout closes.
  const [panel, setPanel] = useState<"wifi" | "bluetooth">("wifi");
  const [open, setOpen] = useState(false);
  const show = (kind: "wifi" | "bluetooth") => {
    if (preview) return;
    setOpen((o) => !(o && panel === kind));
    setPanel(kind);
  };
  const openPage = (uri: string) => {
    setOpen(false);
    void ipc.openTarget(uri).catch(() => undefined);
  };
  const radio = (key: "wifi" | "bluetooth") => ({ on: state(key), busy: busy === key, onToggle: () => void toggle(key) });

  const showLabel = span === "3x1";
  // Network pill: icon + tooltip follow the active connection; the click opens the Wi-Fi list.
  const networkType = last?.networkType ?? "wifi";
  const adapter = last?.networkAdapter ?? null;
  const network =
    networkType === "ethernet"
      ? { icon: EthernetPort, label: adapter ?? "Ethernet", title: t("network.ethernet", { name: adapter ?? "Ethernet" }) }
      : networkType === "disconnected"
        ? { icon: WifiOff, label: t("toggle.wifi"), title: `${t("network.offline")} · ${state("wifi") ? t("toggle.on", { label: t("toggle.wifi") }) : t("toggle.off", { label: t("toggle.wifi") })}` }
        : { icon: Wifi, label: t("toggle.wifi"), title: adapter ? t("network.wifi", { name: adapter }) : undefined };
  return (
    <>
    <WidgetCard span={span} cardRef={cardRef} padded={false} className="gap-1 px-1 py-px">
      <TogglePill
        icon={network.icon}
        label={network.label}
        title={network.title}
        on={state("wifi")}
        busy={busy === "wifi"}
        onClick={() => show("wifi")}
        showLabel={showLabel}
        expanded={open && panel === "wifi"}
      />
      <TogglePill icon={Bluetooth} label={t("toggle.bluetooth")} on={state("bluetooth")} busy={busy === "bluetooth"} onClick={() => show("bluetooth")} showLabel={showLabel} expanded={open && panel === "bluetooth"} />
      <TogglePill icon={RadioTower} label={t("toggle.hotspot")} on={state("hotspot")} busy={busy === "hotspot"} onClick={() => void toggle("hotspot")} showLabel={showLabel} />
      <TogglePill
        icon={Moon}
        label={t("toggle.focus")}
        on={settings?.doNotDisturb ?? false}
        busy={false}
        showLabel={showLabel}
        onClick={() => !preview && void patchSettings((s) => ({ ...s, doNotDisturb: !s.doNotDisturb }))}
      />
    </WidgetCard>
    <Popover anchor={cardRef} open={open} onClose={() => setOpen(false)} width={320} testId="radio-flyout">
      {panel === "wifi" ? (
        <WifiView radioOn={state("wifi")} openPage={openPage} radio={radio("wifi")} />
      ) : (
        <BluetoothView radioOn={state("bluetooth")} openPage={openPage} radio={radio("bluetooth")} />
      )}
    </Popover>
    </>
  );
}

// ---------------------------------------------------------------- hardware metrics

interface MetricSpec {
  icon: LucideIcon;
  label: TranslationKey;
  color: string;
  value: (s: TelemetrySample) => number | null;
  format: (s: TelemetrySample, t: Translate) => ReactNode;
  max?: (s: TelemetrySample) => number;
}

function batteryIcon(s: TelemetrySample): LucideIcon {
  if (s.charging) return BatteryCharging;
  const p = s.batteryPercent ?? 100;
  return p > 70 ? BatteryFull : p > 30 ? BatteryMedium : BatteryLow;
}

/** Network tile: the connection it measures (Wi-Fi, Ethernet or offline), icon + tooltip. */
function networkStatus(s: TelemetrySample, t: Translate): { icon: LucideIcon; text: string } {
  const name = s.networkAdapter;
  if (s.networkType === "ethernet") return { icon: EthernetPort, text: t("network.ethernet", { name: name ?? "Ethernet" }) };
  if (s.networkType === "disconnected") return { icon: WifiOff, text: t("network.offline") };
  return { icon: Wifi, text: name ? t("network.wifi", { name }) : t("toggle.wifi") };
}

/** The widest reading each 1x1 capsule can show, so its value slot never grows (see `StableValue`). */
const WIDEST = { cpuPercent: 100, gpuPercent: 100, ramUsedGb: 88.8, cpuTempC: 100, netDownBps: 999.9 * 2 ** 20, netUpBps: 999.9 * 2 ** 20, batteryPercent: 100 } as TelemetrySample;

const METRICS: Record<string, MetricSpec> = {
  cpu: { icon: Cpu, label: "metric.cpu", color: "var(--lb-accent)", value: (s) => s.cpuPercent, format: (s) => formatPercent(s.cpuPercent), max: () => 100 },
  ram: {
    icon: MemoryStick,
    label: "metric.ram",
    color: "var(--lb-purple)",
    value: (s) => s.ramUsedGb,
    format: (s) => formatGb(Number(s.ramUsedGb.toFixed(1))),
    max: (s) => s.ramTotalGb,
  },
  gpu: {
    icon: Gpu,
    label: "metric.gpu",
    color: "var(--lb-green)",
    value: (s) => s.gpuPercent,
    format: (s) => (s.gpuPercent === null ? "–" : formatPercent(s.gpuPercent)),
    max: () => 100,
  },
  temp: {
    icon: Thermometer,
    label: "metric.temp",
    color: "var(--lb-amber)",
    value: (s) => s.cpuTempC,
    format: (s) => (s.cpuTempC === null ? "–" : `${Math.round(s.cpuTempC)}°C`),
  },
  network: {
    icon: ArrowDown,
    label: "metric.network",
    color: "var(--lb-green)",
    value: (s) => s.netDownBps,
    format: (s) => (
      <span className="flex flex-col leading-[1.05]" style={{ fontSize: "var(--lb-small)" }}>
        <span className="flex items-center gap-0.5">
          <ArrowDown size={9} />
          {formatBytesPerSecond(s.netDownBps)}
        </span>
        <span className="flex items-center gap-0.5 lb-muted">
          <ArrowUp size={9} />
          {formatBytesPerSecond(s.netUpBps)}
        </span>
      </span>
    ),
  },
  battery: {
    icon: BatteryFull,
    label: "metric.battery",
    color: "var(--lb-green)",
    value: (s) => s.batteryPercent,
    format: (s, t) => (s.batteryPercent === null ? t("metric.plugged") : formatPercent(s.batteryPercent)),
    max: () => 100,
  },
  storage: {
    icon: HardDrive,
    label: "metric.storage",
    color: "var(--lb-accent)",
    value: (s) => s.diskFreeGb,
    format: (s) => formatGb(s.diskFreeGb),
    max: (s) => s.diskTotalGb,
  },
};

/** The costly telemetry each hardware tile shows; CPU, RAM and battery need none. */
const METRIC_PARTS: Record<string, readonly TelemetryPart[]> = {
  gpu: ["pdh"],
  temp: ["pdh"],
  network: ["network"],
  storage: ["disk"],
};
/** The system monitor flyout: GPU, VRAM, cores and the system drive. */
const MONITOR_PARTS: readonly TelemetryPart[] = ["pdh", "disk"];

const GIB = 1024 ** 3;

/** Flyout data, refreshed every 2 s while it is open. */
function useSystemDetails(open: boolean): SystemDetails | null {
  const [details, setDetails] = useState<SystemDetails | null>(null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const load = () => void ipc.systemDetails().then((d) => alive && setDetails(d)).catch(() => undefined);
    load();
    // Opening the monitor starts the GPU and per-core counters: their first reading lands a moment later.
    const early = window.setTimeout(load, 600);
    const timer = window.setInterval(load, 2000);
    return () => {
      alive = false;
      window.clearTimeout(early);
      window.clearInterval(timer);
    };
  }, [open]);
  return details;
}

function MonitorBlock(props: { icon: LucideIcon; color: string; title: string; value: ReactNode; children: ReactNode; wide?: boolean }) {
  const { icon: Icon, color, title, value, children, wide } = props;
  return (
    <section className={`min-w-0 rounded-[8px] p-2.5 ${wide ? "col-span-2" : ""}`} style={{ background: "var(--lb-card)" }}>
      <header className="mb-1.5 flex items-center gap-1.5">
        <Icon size={13} strokeWidth={2.4} style={{ color }} className="shrink-0" />
        <span className="truncate text-[11.5px] font-semibold">{title}</span>
        <span className="ms-auto shrink-0 text-[11.5px] font-semibold tabular-nums">{value}</span>
      </header>
      {children}
    </section>
  );
}

const CHART_W = 168;

/** « Libérer la RAM »: trims other apps' working sets (not the foreground app); shows what was freed. */
function ClearRamButton() {
  const { t } = useI18n();
  const [state, setState] = useState<"idle" | "busy" | number>("idle");
  useEffect(() => {
    if (typeof state !== "number") return;
    const timer = window.setTimeout(() => setState("idle"), 4000);
    return () => window.clearTimeout(timer);
  }, [state]);
  const run = () => {
    setState("busy");
    void ipc.clearRam().then((bytes) => setState(bytes), () => setState("idle"));
  };
  return (
    <button
      type="button"
      data-testid="clear-ram"
      disabled={state === "busy"}
      onClick={run}
      className="ms-auto shrink-0 rounded-[6px] px-2 py-0.5 text-[10.5px] font-semibold disabled:opacity-60"
      style={{ background: "var(--lb-track)", color: "var(--lb-text)" }}
      aria-live="polite"
    >
      {state === "busy" ? t("monitor.clearing") : typeof state === "number" ? t("monitor.cleared", { size: formatGb(state / GIB) }) : t("monitor.clearRam")}
    </button>
  );
}

/** « Moniteur système »: the last minute of telemetry plus a 2 s details snapshot. */
function SystemMonitorPanel({ history, open }: { history: TelemetrySample[]; open: boolean }) {
  const { t } = useI18n();
  const details = useSystemDetails(open);
  const last = history[history.length - 1];
  if (!last) return <div className="py-6 text-center text-[12px] lb-muted">{t("common.loading")}</div>;
  const series = (f: (s: TelemetrySample) => number | null) => history.map(f).filter((v): v is number => v !== null);
  const cores = details?.cores ?? [];
  const topMax = details?.topMemory[0]?.bytes ?? 1;
  return (
    <div data-testid="system-monitor">
      <div className="mb-2 flex items-baseline justify-between">
        <span className="font-semibold">{t("monitor.title")}</span>
        <span className="text-[11px] lb-faint">{t("monitor.lastMinute")}</span>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <MonitorBlock icon={Cpu} color="var(--lb-accent)" title={t("metric.cpu")} value={formatPercent(last.cpuPercent)}>
          <Sparkline values={series((s) => s.cpuPercent)} width={CHART_W} height={34} max={100} />
          {cores.length > 0 && (
            <div className="mt-1.5 flex h-[22px] items-end gap-[2px]" role="img" aria-label={t("monitor.cores", { n: cores.length })} title={t("monitor.cores", { n: cores.length })}>
              {cores.map((c, i) => (
                <span key={i} className="min-w-[2px] flex-1 rounded-[2px]" style={{ height: `${Math.max(8, c)}%`, background: usageColor(c, "var(--lb-accent)") }} />
              ))}
            </div>
          )}
        </MonitorBlock>
        <MonitorBlock icon={MemoryStick} color="var(--lb-purple)" title={t("metric.ram")} value={`${formatGb(last.ramUsedGb)} / ${formatGb(last.ramTotalGb)}`}>
          <Sparkline values={series((s) => s.ramUsedGb)} width={CHART_W} height={34} color="var(--lb-purple)" max={last.ramTotalGb} />
          <div className="mt-1.5 flex items-center gap-2 text-[10.5px] tabular-nums lb-faint">
            <span>{formatPercent(last.ramPercent)}</span>
            <ClearRamButton />
          </div>
        </MonitorBlock>
        {last.gpuPercent !== null && (
          <MonitorBlock icon={Gpu} color="var(--lb-green)" title={details?.gpuName ?? t("metric.gpu")} value={formatPercent(last.gpuPercent)}>
            <Sparkline values={series((s) => s.gpuPercent)} width={CHART_W} height={34} color="var(--lb-green)" max={100} />
            {last.vramUsedGb !== null && last.vramTotalGb !== null && (
              <div className="mt-1.5">
                <ProgressBar value={(last.vramUsedGb / last.vramTotalGb) * 100} color="var(--lb-green)" height={4} />
                <div className="mt-1 text-[10.5px] tabular-nums lb-faint">{t("monitor.vram", { used: formatGb(last.vramUsedGb), total: formatGb(last.vramTotalGb) })}</div>
              </div>
            )}
          </MonitorBlock>
        )}
        <MonitorBlock
          icon={ArrowDown}
          color="var(--lb-green)"
          title={t("metric.network")}
          value=""
        >
          <Sparkline values={series((s) => s.netDownBps)} width={CHART_W} height={20} color="var(--lb-green)" />
          <div className="mt-1">
            <Sparkline values={series((s) => s.netUpBps)} width={CHART_W} height={14} color="var(--lb-accent)" />
          </div>
          <div className="mt-1.5 flex items-center gap-2 text-[10.5px] tabular-nums">
            <span className="flex items-center gap-0.5" style={{ color: "var(--lb-green)" }}><ArrowDown size={10} strokeWidth={2.6} />{formatBytesPerSecond(last.netDownBps)}</span>
            <span className="flex items-center gap-0.5" style={{ color: "var(--lb-accent)" }}><ArrowUp size={10} strokeWidth={2.6} />{formatBytesPerSecond(last.netUpBps)}</span>
          </div>
        </MonitorBlock>
        <MonitorBlock icon={MemoryStick} color="var(--lb-purple)" title={t("monitor.topApps")} value="" wide>
          {details ? (
            <ul className="flex flex-col gap-1">
              {details.topMemory.map((p) => (
                <li key={p.name} className="flex items-center gap-2 text-[11.5px]">
                  <span className="w-[120px] shrink-0 truncate" title={p.processes > 1 ? `${p.name} (${p.processes})` : p.name}>{p.name}</span>
                  <span className="h-[4px] min-w-0 flex-1 overflow-hidden rounded-full" style={{ background: "var(--lb-track)" }}>
                    <span className="block h-full rounded-full" style={{ width: `${(p.bytes / topMax) * 100}%`, background: "var(--lb-purple)" }} />
                  </span>
                  <span className="w-[56px] shrink-0 text-end tabular-nums lb-muted">{formatGb(p.bytes / GIB)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="text-[11px] lb-faint">{t("common.loading")}</div>
          )}
        </MonitorBlock>
        <MonitorBlock icon={HardDrive} color="var(--lb-accent)" title={t("monitor.disks")} value="" wide>
          <ul className="flex flex-col gap-1.5">
            {(details?.drives ?? [{ root: "", freeGb: last.diskFreeGb, totalGb: last.diskTotalGb }]).map((d) => {
              const used = d.totalGb > 0 ? 100 - (d.freeGb / d.totalGb) * 100 : 0;
              return (
                <li key={d.root || "system"} className="flex items-center gap-2 text-[11.5px]">
                  <span className="w-[22px] shrink-0 font-semibold">{d.root}</span>
                  <span className="min-w-0 flex-1">
                    <ProgressBar value={used} color={used > 90 ? "var(--lb-red)" : "var(--lb-accent)"} height={4} />
                  </span>
                  <span className="shrink-0 tabular-nums lb-muted">{t("storage.freeOf", { free: formatGb(d.freeGb), total: formatGb(d.totalGb) })}</span>
                </li>
              );
            })}
          </ul>
        </MonitorBlock>
      </div>
    </div>
  );
}

function HardwareMetricWidget(props: WidgetProps & { metric: keyof typeof METRICS }) {
  const { span, metric } = props;
  const spec = METRICS[metric];
  const { t } = useI18n();
  const preview = usePreview();
  const [open, setOpen] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  // Battery has nothing more to show; every other hardware tile opens the monitor.
  const hasFlyout = metric !== "battery";
  const toggle = hasFlyout && !preview ? () => setOpen((o) => !o) : undefined;
  const label = t(spec.label);
  const tileParts = METRIC_PARTS[metric] ?? [];
  const history = useTelemetry(open ? [...tileParts, ...MONITOR_PARTS] : tileParts);
  const last = history[history.length - 1];
  const network = metric === "network" && last ? networkStatus(last, t) : null;
  const Icon = metric === "battery" && last ? batteryIcon(last) : network ? network.icon : spec.icon;
  const values = history.map(spec.value).filter((v): v is number => v !== null);
  const max = last && spec.max ? spec.max(last) : undefined;
  const flyout = hasFlyout && (
    <Popover anchor={cardRef} open={open} onClose={() => setOpen(false)} width={400} testId="system-monitor-flyout">
      <SystemMonitorPanel history={history} open={open} />
    </Popover>
  );

  if (metric === "battery") {
    const value = last ? spec.format(last, t) : "–";
    const hasCharge = last?.batteryPercent != null;
    return (
      <WidgetCard span={span} fit="icon" className="lb-battery justify-center" title={hasCharge ? undefined : `${label} · ${value}`}>
        <span role="img" aria-label={`${label} · ${value}`} className="relative grid shrink-0 place-items-center">
          <Icon className="lb-battery-glyph" size={20} style={{ color: spec.color }} />
          {hasCharge && <span aria-hidden className="lb-battery-value absolute font-semibold tabular-nums">{value}</span>}
        </span>
        {span === "2x1" && hasCharge && (
          <Sparkline values={values.slice(-40)} width={72} height={16} color={spec.color} max={max} />
        )}
      </WidgetCard>
    );
  }

  if (metric === "storage" && last) {
    const usedPct = last.diskTotalGb > 0 ? 100 - (last.diskFreeGb / last.diskTotalGb) * 100 : 0;
    return (
      <>
      <WidgetCard span={span} cardRef={cardRef} onClick={toggle} className={toggle ? "cursor-pointer" : ""} title={`${label} · ${t("storage.freeOf", { free: formatGb(last.diskFreeGb), total: formatGb(last.diskTotalGb) })}`}>
        <div className="flex w-full min-w-0 items-center gap-2">
          <Icon size={16} className="shrink-0" style={{ color: spec.color }} />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate font-semibold tabular-nums" style={span === "1x1" ? { fontSize: "var(--lb-small)" } : undefined}>{spec.format(last, t)}</div>
            <div className="mt-1 h-[4px] w-full overflow-hidden rounded-full" style={{ background: "var(--lb-track)" }}>
              <div className="h-full rounded-full" style={{ width: `${usedPct}%`, background: usedPct > 90 ? "var(--lb-red)" : spec.color }} />
            </div>
          </div>
        </div>
      </WidgetCard>
      {flyout}
      </>
    );
  }

  return (
    <>
    <WidgetCard span={span} cardRef={cardRef} onClick={toggle} className={toggle ? "cursor-pointer" : ""} title={network ? `${label} · ${network.text}` : label} fit="value">
      <div className={`flex min-w-0 items-center gap-2 ${span === "1x1" ? "" : "w-full"}`}>
        <Icon size={16} className="shrink-0" style={{ color: last?.networkType === "disconnected" && network ? "var(--lb-red)" : spec.color }} />
        <div className="min-w-0 leading-tight">
          <div className="truncate font-semibold tabular-nums">
            {span === "1x1" ? <StableValue widest={spec.format(WIDEST, t)}>{last ? spec.format(last, t) : "–"}</StableValue> : last ? spec.format(last, t) : "–"}
          </div>
          {/* 1x1 capsules hug icon + value; the label stays in the tooltip. */}
          {metric !== "network" && span !== "1x1" && (
            <div className="truncate lb-muted" style={{ fontSize: "var(--lb-small)" }}>
              {label}
            </div>
          )}
        </div>
        {span !== "1x1" && (
          <div className="min-w-[16px] flex-1 [&>svg]:w-full">
            <Sparkline values={values.slice(-40)} width={span === "3x1" ? 170 : 72} height={22} color={spec.color} max={max} />
          </div>
        )}
      </div>
    </WidgetCard>
    {flyout}
    </>
  );
}

export const CpuWidget = (p: WidgetProps) => <HardwareMetricWidget {...p} metric="cpu" />;
export const RamWidget = (p: WidgetProps) => <HardwareMetricWidget {...p} metric="ram" />;
export const GpuWidget = (p: WidgetProps) => <HardwareMetricWidget {...p} metric="gpu" />;
export const TempWidget = (p: WidgetProps) => <HardwareMetricWidget {...p} metric="temp" />;
export const NetworkWidget = (p: WidgetProps) => <HardwareMetricWidget {...p} metric="network" />;
export const BatteryWidget = (p: WidgetProps) => <HardwareMetricWidget {...p} metric="battery" />;
export const StorageWidget = (p: WidgetProps) => <HardwareMetricWidget {...p} metric="storage" />;

// ---------------------------------------------------------------- top apps (CPU / RAM)

const SAMPLE_TOP: TopProcesses = {
  cpu: [
    { name: "chrome", percent: 14.2, processes: 18 },
    { name: "Code", percent: 6.8, processes: 9 },
    { name: "Discord", percent: 2.1, processes: 4 },
  ],
  memory: [
    { name: "chrome", bytes: 2.4e9, processes: 18 },
    { name: "Code", bytes: 1.3e9, processes: 9 },
    { name: "Discord", bytes: 4.2e8, processes: 4 },
  ],
};

/** Top CPU and Top RAM tiles share one sample: each costs two `\Process(*)` reads half a second apart. */
let topShared: { at: number; sample: Promise<TopProcesses> } | null = null;
function loadTop(): Promise<TopProcesses> {
  const now = performance.now();
  if (!topShared || now - topShared.at > 2000) topShared = { at: now, sample: ipc.topProcesses() };
  return topShared.sample;
}

/** The flyout reads telemetry itself: a Top apps tile keeps the 1 Hz sampler running only while it is open. */
function LiveMonitorPanel({ open }: { open: boolean }) {
  const history = useTelemetry(open ? MONITOR_PARTS : undefined);
  // History older than a minute is from before the sampler last parked: not « the last minute ».
  const newest = history[history.length - 1]?.ts ?? 0;
  return <SystemMonitorPanel history={history.filter((s) => s.ts > newest - 60_000)} open={open} />;
}

/** « Top processeur » / « Top mémoire »: the heaviest apps inline (2 on 2x1, 3 on 3x1); click = system monitor. */
function TopAppsWidget({ span, kind }: WidgetProps & { kind: "cpu" | "ram" }) {
  const { t } = useI18n();
  const preview = usePreview();
  const [open, setOpen] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [live] = usePolled(loadTop, 3000, !preview);
  const top = preview ? SAMPLE_TOP : live;
  const rows = (kind === "cpu" ? top?.cpu.map((p) => ({ name: p.name, value: formatPercent(p.percent) })) : top?.memory.map((p) => ({ name: p.name, value: formatGb(p.bytes / GIB) }))) ?? [];
  const shown = rows.slice(0, span === "3x1" ? 3 : 2);
  const label = kind === "cpu" ? t("widget.top-cpu.name") : t("widget.top-ram.name");
  const Icon = kind === "cpu" ? Cpu : MemoryStick;
  const color = kind === "cpu" ? "var(--lb-accent)" : "var(--lb-purple)";
  return (
    <>
      <WidgetCard span={span} cardRef={cardRef} title={rows.map((r) => `${r.name} ${r.value}`).join(" · ") || label} onClick={preview ? undefined : () => setOpen((o) => !o)} className="cursor-pointer">
        <div className="flex w-full min-w-0 items-center gap-2">
          <Icon size={16} strokeWidth={2.2} className="shrink-0" style={{ color }} />
          {shown.length === 0 ? (
            <span className="truncate lb-muted" style={{ fontSize: "var(--lb-small)" }}>{top ? label : t("common.loading")}</span>
          ) : (
            <div className="flex min-w-0 flex-1 flex-col leading-tight">
              {shown.slice(0, 2).map((r, i) => (
                <div key={r.name} className={`flex min-w-0 items-baseline gap-1.5 ${i === 0 ? "font-semibold" : "lb-muted"}`} style={i === 0 ? undefined : { fontSize: "var(--lb-small)" }}>
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  <span className="shrink-0 tabular-nums">{r.value}</span>
                </div>
              ))}
            </div>
          )}
          {shown[2] && (
            <div className="flex min-w-0 max-w-[40%] flex-col border-0 border-l border-solid ps-2 leading-tight lb-muted" style={{ borderColor: "rgb(255 255 255 / 0.12)", fontSize: "var(--lb-small)" }}>
              <span className="truncate">{shown[2].name}</span>
              <span className="tabular-nums">{shown[2].value}</span>
            </div>
          )}
        </div>
      </WidgetCard>
      <Popover anchor={cardRef} open={open} onClose={() => setOpen(false)} width={400} testId="system-monitor-flyout">
        <LiveMonitorPanel open={open} />
      </Popover>
    </>
  );
}

export const TopCpuWidget = (p: WidgetProps) => <TopAppsWidget {...p} kind="cpu" />;
export const TopRamWidget = (p: WidgetProps) => <TopAppsWidget {...p} kind="ram" />;

/** Click: the installed keyboards, the foreground app's one checked; a pick switches to it. Never a one-click cycle: a
 *  stray click at the end of the bar switched the input language behind the user's back. */
export function KeyboardLayoutWidget({ span }: WidgetProps) {
  const history = useTelemetry();
  const preview = usePreview();
  const { t } = useI18n();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [layouts, setLayouts] = useState<KeyboardLayoutEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const layout = history[history.length - 1]?.keyboardLayout ?? "–";
  useEffect(() => {
    if (!open) return;
    setError(null);
    ipc.keyboardLayouts().then(setLayouts).catch((e) => setError(errorMessage(e)));
  }, [open]);
  const pick = (l: KeyboardLayoutEntry) => {
    if (l.active) return setOpen(false);
    ipc
      .setKeyboardLayout(l.hkl)
      .then(() => setOpen(false))
      .catch((e) => setError(errorMessage(e)));
  };
  return (
    <>
      <WidgetCard span={span} cardRef={cardRef} title={t("widget.keyboard.name")} onClick={() => !preview && setOpen((o) => !o)} className="cursor-pointer">
        <div className="flex w-full items-center justify-center gap-1.5">
          <Keyboard size={15} className="lb-muted" />
          <span className="font-semibold tracking-wide">{layout}</span>
        </div>
      </WidgetCard>
      <Popover anchor={cardRef} open={open} onClose={() => setOpen(false)} width={280} testId="keyboard-flyout">
        <div className="mb-1 font-semibold">{t("widget.keyboard.name")}</div>
        {error && <div className="mb-1 text-[11.5px]" style={{ color: "var(--lb-red)" }}>{error}</div>}
        {!layouts ? (
          <div className="px-1.5 py-4 text-center text-[12px] lb-muted">{t("common.loading")}</div>
        ) : (
          <div role="radiogroup" aria-label={t("widget.keyboard.name")}>
            {layouts.map((l) => (
              <button
                key={l.hkl}
                role="radio"
                aria-checked={l.active}
                data-testid="keyboard-layout"
                className="lb-row lb-focus flex w-full items-center gap-2.5 rounded-lg border-none bg-transparent px-2 py-1.5 text-start"
                style={{ color: "var(--lb-text)" }}
                onClick={() => pick(l)}
              >
                <span className="w-8 shrink-0 text-[11px] font-semibold tracking-wide" style={{ color: l.active ? "var(--lb-accent)" : "var(--lb-muted)" }}>
                  {l.code}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold">{l.name}</span>
                {l.active && <Check size={15} strokeWidth={2.6} className="shrink-0" style={{ color: "var(--lb-accent)" }} />}
              </button>
            ))}
          </div>
        )}
      </Popover>
    </>
  );
}
