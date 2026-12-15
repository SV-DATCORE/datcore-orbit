// « Presse-papiers »: the last texts and images copied (backend: win32/clipboard.rs). The tile shows
// the latest item; the flyout lists pinned items, then recent ones. Clicking an item pastes it into
// the app that had focus; a pin keeps it across restarts. Unpinned history lives in memory only.

import { ClipboardList, Pin, PinOff, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Popover, WidgetCard } from "../components/ui";
import { useI18n, type Translate } from "../i18n";
import { formatRelativeDay, formatTime } from "../lib/format";
import { errorMessage, ipc, subscribe } from "../lib/ipc";
import type { ClipItem, WidgetProps } from "../types/orbit";

function sampleClips(t: Translate): ClipItem[] {
  const now = Date.now();
  const text = (id: number, value: string, minutesAgo: number, pinned = false): ClipItem => ({
    id,
    kind: "text",
    text: value,
    chars: value.length,
    thumb: null,
    width: 0,
    height: 0,
    pinned,
    at: now - minutesAgo * 60_000,
  });
  return [text(1, t("clipboard.sample"), 2), text(2, "npm run tauri dev", 14), text(3, "https://github.com/SV-DATCORE/datcore-orbit", 60, true)];
}

/** Live list: first call starts the backend listener, then `clipboard:changed` keeps it current. */
function useClipboard(enabled: boolean): [ClipItem[], (items: ClipItem[]) => void, string | null] {
  const [items, setItems] = useState<ClipItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const off = subscribe("clipboard:changed", setItems);
    ipc.clipboardList().then(setItems).catch((e) => setError(errorMessage(e)));
    return off;
  }, [enabled]);
  return [items, setItems, error];
}

/** One line for the tile: whitespace collapsed. */
function summary(item: ClipItem | undefined, t: Translate): string {
  if (!item) return t("clipboard.empty");
  if (item.kind === "image") return t("clipboard.image", { w: item.width, h: item.height });
  return item.text.replace(/\s+/g, " ").trim();
}

function when(at: number): string {
  const d = new Date(at);
  return Date.now() - at < 86_400_000 ? formatTime(d) : formatRelativeDay(d);
}

function ClipRow(props: { item: ClipItem; onPaste: () => void; onPin: () => void; onDelete: () => void }) {
  const { item, onPaste, onPin, onDelete } = props;
  const { t } = useI18n();
  const PinIcon = item.pinned ? PinOff : Pin;
  return (
    <div className="lb-row group flex items-start gap-1.5 rounded-lg px-1.5 py-1.5">
      <button
        className="lb-focus min-w-0 flex-1 rounded-md border-none bg-transparent p-0.5 text-start"
        style={{ color: "var(--lb-text)" }}
        title={t("clipboard.pasteHint")}
        onClick={onPaste}
      >
        {item.kind === "image" && item.thumb ? (
          <span className="flex items-center gap-2">
            <img src={item.thumb} alt={t("clipboard.image", { w: item.width, h: item.height })} draggable={false} className="max-h-[72px] max-w-[160px] rounded-md object-contain" style={{ background: "var(--lb-track)" }} />
            <span className="text-[11px] tabular-nums lb-muted">{item.width} × {item.height}</span>
          </span>
        ) : (
          <span className="line-clamp-2 whitespace-pre-wrap break-words text-[12.5px] leading-snug">{item.text}</span>
        )}
        <span className="mt-0.5 block text-[10.5px] tabular-nums lb-faint">
          {when(item.at)}
          {item.kind === "text" && item.chars > item.text.length ? ` · ${t("clipboard.chars", { n: item.chars })}` : ""}
        </span>
      </button>
      <button
        className={`lb-icon-btn h-6 w-6 shrink-0 ${item.pinned ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
        aria-label={item.pinned ? t("clipboard.unpin") : t("clipboard.pin")}
        title={item.pinned ? t("clipboard.unpin") : t("clipboard.pin")}
        aria-pressed={item.pinned}
        onClick={onPin}
      >
        <PinIcon size={12} strokeWidth={2.4} />
      </button>
      <button
        className="lb-icon-btn h-6 w-6 shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        aria-label={t("common.delete")}
        title={t("common.delete")}
        onClick={onDelete}
      >
        <X size={12} strokeWidth={2.4} />
      </button>
    </div>
  );
}

export function ClipboardWidget({ span, preview }: WidgetProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const [live, setLive, loadError] = useClipboard(!preview);
  const [error, setError] = useState<string | null>(null);
  const items = preview ? sampleClips(t) : live;
  const pinned = items.filter((i) => i.pinned);
  const recent = items.filter((i) => !i.pinned);

  const act = (p: Promise<ClipItem[]>) => {
    setError(null);
    p.then(setLive).catch((e) => setError(errorMessage(e)));
  };
  const paste = (id: number) => {
    setOpen(false);
    setError(null);
    ipc.clipboardPaste(id).catch((e) => setError(errorMessage(e)));
  };

  const row = (item: ClipItem) => (
    <ClipRow
      key={item.id}
      item={item}
      onPaste={() => paste(item.id)}
      onPin={() => act(ipc.clipboardPin(item.id, !item.pinned))}
      onDelete={() => act(ipc.clipboardDelete(item.id))}
    />
  );
  const sectionLabel = (text: string) => (
    <div className="px-1.5 pb-0.5 pt-1.5 text-[10.5px] font-semibold uppercase tracking-wide lb-faint">{text}</div>
  );

  const shownError = error ?? loadError;
  return (
    <>
      <WidgetCard
        span={span}
        cardRef={ref}
        title={shownError ?? t("widget.clipboard.name")}
        onClick={() => !preview && setOpen((o) => !o)}
        className="cursor-pointer"
      >
        <div className={`flex w-full min-w-0 items-center gap-2 ${span === "1x1" ? "justify-center" : ""}`}>
          <ClipboardList size={17} strokeWidth={2.2} className="shrink-0" style={{ color: "var(--lb-accent)" }} />
          {span === "1x1" ? (
            <span className="font-semibold tabular-nums">{items.length}</span>
          ) : (
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate font-semibold">{t("widget.clipboard.name")}</div>
              <div className="truncate lb-muted" style={{ fontSize: "var(--lb-small)" }}>
                {summary(recent[0] ?? pinned[0], t)}
              </div>
            </div>
          )}
        </div>
      </WidgetCard>
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} width={360} testId="clipboard-flyout">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="font-semibold">{t("widget.clipboard.name")}</span>
          {recent.length > 0 && (
            <button className="lb-icon-btn rounded-md px-2 py-0.5 text-[11.5px] lb-muted" onClick={() => act(ipc.clipboardClear())}>
              {t("clipboard.clear")}
            </button>
          )}
        </div>
        {shownError && <div className="mb-1 text-[11.5px]" style={{ color: "var(--lb-red)" }}>{shownError}</div>}
        {items.length === 0 ? (
          <div className="px-1.5 py-6 text-center text-[12px] lb-muted">{t("clipboard.emptyHint")}</div>
        ) : (
          <div className="lb-thin-scroll -mx-1 max-h-[340px] overflow-y-auto px-1">
            {pinned.length > 0 && sectionLabel(t("clipboard.pinned"))}
            {pinned.map(row)}
            {pinned.length > 0 && recent.length > 0 && sectionLabel(t("clipboard.recent"))}
            {recent.map(row)}
          </div>
        )}
        <div className="mt-1.5 px-1.5 text-[10.5px] leading-snug lb-faint">{t("clipboard.privacy")}</div>
      </Popover>
    </>
  );
}
