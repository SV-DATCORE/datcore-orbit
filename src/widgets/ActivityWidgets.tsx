// « Micro » (mute switch, live level, which app is listening) and « Récemment ouverts » (the files
// and folders in Windows' Recent list, one click to reopen). Backends: win32/microphone.rs, win32/recent.rs.

import {
  File,
  FileArchive,
  FileAudio,
  FileClock,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  Mic,
  MicOff,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { Popover, WidgetCard } from "../components/ui";
import { useI18n } from "../i18n";
import { formatRelativeDay, formatTime } from "../lib/format";
import { usePolled } from "../lib/hooks";
import { errorMessage, ipc } from "../lib/ipc";
import type { MicState, RecentItem, WidgetProps } from "../types/orbit";

// ---------------------------------------------------------------- microphone

const SAMPLE_MIC: MicState = { available: true, name: "Microphone (USB Audio)", muted: false, volume: 80, level: 0.42, inUse: ["Discord"] };

/** Four bars that follow the input peak (only moves while an app is capturing). */
function LevelBars({ level }: { level: number }) {
  return (
    <span className="flex h-[14px] shrink-0 items-end gap-[2px]" aria-hidden>
      {[0.15, 0.35, 0.6, 0.85].map((threshold) => (
        <span
          key={threshold}
          className="w-[3px] rounded-full"
          style={{
            height: `${30 + threshold * 70}%`,
            background: level >= threshold ? "var(--lb-green)" : "var(--lb-track)",
            transition: "background-color 120ms",
          }}
        />
      ))}
    </span>
  );
}

export function MicrophoneWidget({ span, preview }: WidgetProps) {
  const { t } = useI18n();
  const [live, setLive] = usePolled(ipc.micState, 1000, !preview);
  const [error, setError] = useState<string | null>(null);
  const mic = preview ? SAMPLE_MIC : live;

  const toggle = () => {
    if (preview || !mic?.available) return;
    setError(null);
    setLive({ ...mic, muted: !mic.muted });
    ipc.micSetMute(!mic.muted).then(setLive).catch((e) => setError(errorMessage(e)));
  };

  const capturing = !!mic && mic.inUse.length > 0;
  const status = !mic ? t("common.loading") : !mic.available ? t("mic.none") : mic.muted ? t("mic.muted") : capturing ? t("mic.inUse", { apps: mic.inUse.join(", ") }) : t("mic.idle");
  const Icon = mic?.muted ? MicOff : Mic;
  const color = !mic?.available ? "var(--lb-faint)" : mic.muted ? "var(--lb-red)" : capturing ? "var(--lb-green)" : "var(--lb-text)";
  const title = error ?? (mic?.available ? `${mic.name} · ${status}\n${t("mic.toggle")}` : status);

  return (
    <WidgetCard span={span} fit="icon" title={title} onClick={toggle} className="cursor-pointer">
      <div className={`flex w-full min-w-0 items-center gap-2 ${span === "1x1" ? "justify-center" : ""}`}>
        <span className="relative shrink-0">
          <Icon size={17} strokeWidth={2.4} style={{ color }} />
          {/* Recording dot: some app is listening and the mic is live. */}
          {capturing && !mic?.muted && <span className="lb-mic-dot absolute -end-0.5 -top-0.5 h-[6px] w-[6px] rounded-full" style={{ background: "var(--lb-red)" }} />}
        </span>
        {span !== "1x1" && (
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate font-semibold">{t("widget.mic.name")}</div>
            <div className="truncate lb-muted" style={{ fontSize: "var(--lb-small)" }}>{status}</div>
          </div>
        )}
        {capturing && !mic?.muted && <LevelBars level={mic?.level ?? 0} />}
      </div>
    </WidgetCard>
  );
}

// ---------------------------------------------------------------- recently opened

const KIND_ICONS: [RegExp, LucideIcon][] = [
  [/\.(png|jpe?g|gif|webp|bmp|svg|heic|avif|ico)$/i, FileImage],
  [/\.(mp4|mkv|mov|avi|webm|wmv)$/i, FileVideo],
  [/\.(mp3|wav|flac|m4a|ogg|aac)$/i, FileAudio],
  [/\.(zip|rar|7z|tar|gz)$/i, FileArchive],
  [/\.(xlsx?|csv|ods)$/i, FileSpreadsheet],
  [/\.(ts|tsx|js|jsx|rs|py|json|html|css|md|toml|ya?ml|c|cpp|cs|java|go)$/i, FileCode],
  [/\.(pdf|docx?|txt|rtf|odt|pptx?)$/i, FileText],
];

function kindIcon(item: RecentItem): LucideIcon {
  if (item.isDir) return Folder;
  return KIND_ICONS.find(([re]) => re.test(item.name))?.[1] ?? File;
}

function sampleRecent(): RecentItem[] {
  const now = Date.now();
  return [
    { path: "C:\\Users\\you\\Documents\\Q4 report.pdf", name: "Q4 report.pdf", isDir: false, openedAt: now - 12 * 60_000 },
    { path: "C:\\Users\\you\\Pictures\\Screenshots", name: "Screenshots", isDir: true, openedAt: now - 55 * 60_000 },
    { path: "C:\\Users\\you\\Desktop\\budget.xlsx", name: "budget.xlsx", isDir: false, openedAt: now - 3 * 3_600_000 },
  ];
}

function openedWhen(at: number): string {
  const d = new Date(at);
  return Date.now() - at < 86_400_000 ? formatTime(d) : formatRelativeDay(d);
}

/** Parent folder for the row's second line. */
function folderOf(path: string): string {
  const cut = path.lastIndexOf("\\");
  return cut > 0 ? path.slice(0, cut) : path;
}

export function RecentFilesWidget({ span, preview }: WidgetProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  // Every 30 s for the tile; every 5 s while the list is open.
  const [live] = usePolled(ipc.recentFiles, open ? 5000 : 30_000, !preview);
  const [error, setError] = useState<string | null>(null);
  const items = preview ? sampleRecent() : (live ?? []);
  const latest = items[0];
  const LatestIcon = latest ? kindIcon(latest) : FileClock;

  const openItem = (item: RecentItem) => {
    setOpen(false);
    setError(null);
    ipc.openRecent(item.path).catch((e) => setError(errorMessage(e)));
  };

  return (
    <>
      <WidgetCard span={span} cardRef={ref} title={error ?? t("widget.recent.name")} onClick={() => !preview && setOpen((o) => !o)} className="cursor-pointer">
        <div className={`flex w-full min-w-0 items-center gap-2 ${span === "1x1" ? "justify-center" : ""}`}>
          <FileClock size={17} strokeWidth={2.2} className="shrink-0" style={{ color: "var(--lb-accent)" }} />
          {span !== "1x1" && (
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate font-semibold">{t("widget.recent.name")}</div>
              <div className="flex min-w-0 items-center gap-1 lb-muted" style={{ fontSize: "var(--lb-small)" }}>
                {latest && <LatestIcon size={10} strokeWidth={2.6} className="shrink-0" />}
                <span className="truncate">{latest ? latest.name : live ? t("recent.empty") : t("common.loading")}</span>
              </div>
            </div>
          )}
        </div>
      </WidgetCard>
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} width={360} testId="recent-flyout">
        <div className="mb-1 font-semibold">{t("widget.recent.name")}</div>
        {error && <div className="mb-1 text-[11.5px]" style={{ color: "var(--lb-red)" }}>{error}</div>}
        {items.length === 0 ? (
          <div className="px-1.5 py-6 text-center text-[12px] lb-muted">{live ? t("recent.empty") : t("common.loading")}</div>
        ) : (
          <div className="lb-thin-scroll -mx-1 max-h-[340px] overflow-y-auto px-1">
            {items.map((item) => {
              const Icon = kindIcon(item);
              return (
                <button
                  key={item.path}
                  className="lb-row lb-focus flex w-full items-center gap-2.5 rounded-lg border-none bg-transparent px-2 py-1.5 text-start"
                  style={{ color: "var(--lb-text)" }}
                  title={item.path}
                  onClick={() => openItem(item)}
                >
                  <Icon size={16} strokeWidth={2.2} className="shrink-0" style={{ color: item.isDir ? "var(--lb-amber)" : "var(--lb-accent)" }} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-semibold">{item.name}</span>
                    <span className="block truncate text-[10.5px] lb-faint">{folderOf(item.path)}</span>
                  </span>
                  <span className="shrink-0 text-[10.5px] tabular-nums lb-muted">{openedWhen(item.openedAt)}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className="mt-1.5 px-1.5 text-[10.5px] leading-snug lb-faint">{t("recent.hint")}</div>
      </Popover>
    </>
  );
}
