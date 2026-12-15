// « Bureaux virtuels » (Task View desktops: dots, click to switch, wheel to step, new desktop) and
// « Étagère » (a file shelf: drop files from Explorer on the tile, copy them back out to paste anywhere).
// The shelf only keeps paths in Orbit's database: files are never moved, copied or deleted by it.

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Check, ClipboardCopy, ExternalLink, File, Folder, Inbox, Layers, Plus, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Popover, WidgetCard } from "../components/ui";
import { useI18n } from "../i18n";
import { usePolled } from "../lib/hooks";
import { errorMessage, ipc } from "../lib/ipc";
import type { Desktops, ShelfItem, WidgetProps } from "../types/orbit";

const SAMPLE_DESKTOPS: Desktops = { names: ["", "Dev", ""], current: 1 };
const MAX_DOTS = 9;

export function DesktopsWidget({ span, preview }: WidgetProps) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [polled, setPolled] = usePolled(ipc.virtualDesktops, open ? 1000 : 2500, !preview);
  const desktops = preview ? SAMPLE_DESKTOPS : polled;
  const count = desktops?.names.length ?? 1;
  const current = desktops?.current ?? 0;
  const nameOf = (i: number) => desktops?.names[i] || t("desktops.name", { n: i + 1 });

  const go = useCallback(
    (target: { index?: number; step?: number }) => {
      setError(null);
      ipc
        .switchDesktop(target)
        .then(setPolled)
        .catch((e) => setError(errorMessage(e)));
    },
    [setPolled],
  );

  // Native non-passive listener: the wheel steps between desktops instead of scrolling the dock.
  useEffect(() => {
    const el = ref.current;
    if (!el || preview) return;
    let last = 0;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const now = performance.now();
      if (now - last < 350) return;
      last = now;
      go({ step: e.deltaY > 0 ? 1 : -1 });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [go, preview]);

  const title = error ?? `${t("desktops.title")} · ${nameOf(current)}`;
  return (
    <>
      <WidgetCard span={span} cardRef={ref} title={title} onClick={() => !preview && setOpen((o) => !o)} className="cursor-pointer">
        <div className={`flex w-full min-w-0 items-center gap-2 ${span === "1x1" ? "justify-center" : ""}`}>
          <Layers size={16} strokeWidth={2.2} className="shrink-0" style={{ color: "var(--lb-accent)" }} />
          {span === "1x1" ? (
            <span className="font-semibold tabular-nums">{current + 1}</span>
          ) : (
            <span className="flex min-w-0 flex-1 items-center gap-1.5" role="group" aria-label={t("desktops.title")}>
              {Array.from({ length: Math.min(count, MAX_DOTS) }, (_, i) => (
                <button
                  key={i}
                  className="lb-focus h-2.5 shrink-0 rounded-full border-none p-0"
                  style={{ width: i === current ? 18 : 10, background: i === current ? "var(--lb-accent)" : "var(--lb-track)", transition: "width 220ms cubic-bezier(0.2, 0.9, 0.3, 1.2), background-color 160ms ease" }}
                  aria-label={nameOf(i)}
                  aria-current={i === current}
                  title={nameOf(i)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!preview && i !== current) go({ index: i });
                  }}
                />
              ))}
              <span className="min-w-0 flex-1 truncate text-end lb-muted" style={{ fontSize: "var(--lb-small)" }}>
                {nameOf(current)}
              </span>
            </span>
          )}
        </div>
      </WidgetCard>
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} width={260} testId="desktops-flyout">
        <div className="mb-1 font-semibold">{t("desktops.title")}</div>
        {error && <div className="mb-1 text-[11.5px]" style={{ color: "var(--lb-red)" }}>{error}</div>}
        <div className="lb-thin-scroll -mx-1 max-h-[300px] overflow-y-auto px-1" role="list">
          {Array.from({ length: count }, (_, i) => (
            <button
              key={i}
              role="listitem"
              className="lb-row lb-focus flex w-full items-center gap-2.5 rounded-lg border-none bg-transparent px-2 py-1.5 text-start"
              style={{ color: "var(--lb-text)" }}
              aria-current={i === current}
              onClick={() => {
                setOpen(false);
                if (i !== current) go({ index: i });
              }}
            >
              <span className="w-4 shrink-0 text-center text-[11px] tabular-nums lb-muted">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{nameOf(i)}</span>
              {i === current && <Check size={14} strokeWidth={2.6} className="shrink-0" style={{ color: "var(--lb-accent)" }} />}
            </button>
          ))}
        </div>
        <button
          className="lb-row lb-focus mt-1 flex w-full items-center gap-2.5 rounded-lg border-none bg-transparent px-2 py-1.5 text-start"
          style={{ color: "var(--lb-text)" }}
          onClick={() => {
            setOpen(false);
            go({});
          }}
        >
          <Plus size={15} strokeWidth={2.2} className="shrink-0 lb-muted" />
          <span className="text-[12.5px] font-medium">{t("desktops.new")}</span>
        </button>
        <div className="mt-1.5 px-1.5 text-[10.5px] leading-snug lb-faint">{t("desktops.hint")}</div>
      </Popover>
    </>
  );
}

const SAMPLE_SHELF: ShelfItem[] = [
  { path: "C:\\Users\\you\\Downloads\\brief.pdf", name: "brief.pdf", isDir: false },
  { path: "C:\\Users\\you\\Pictures\\Screenshots", name: "Screenshots", isDir: true },
];

export function ShelfWidget({ span, preview }: WidgetProps) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ShelfItem[]>(preview ? SAMPLE_SHELF : []);
  const [dropping, setDropping] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const dragFrom = useRef<{ x: number; y: number; path: string } | null>(null);

  useEffect(() => {
    if (!preview) void ipc.shelfList().then(setItems).catch(() => undefined);
  }, [preview]);

  // Files dragged from Explorer onto the tile join the shelf (positions are physical px).
  useEffect(() => {
    if (preview) return;
    const inside = (p: { x: number; y: number }) => {
      const r = ref.current?.getBoundingClientRect();
      const x = p.x / devicePixelRatio;
      const y = p.y / devicePixelRatio;
      return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    };
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "leave") return setDropping(false);
      const over = inside(payload.position);
      if (payload.type !== "drop") return setDropping(over);
      setDropping(false);
      if (!over || payload.paths.length === 0) return;
      ipc
        .shelfAdd(payload.paths)
        .then((list) => {
          setItems(list);
          setNote(null);
        })
        .catch((e) => setNote({ text: errorMessage(e), error: true }));
    });
    return () => void off.then((f) => f());
  }, [preview]);

  const run = (call: Promise<ShelfItem[] | void>, done?: string) =>
    call
      .then((list) => {
        if (Array.isArray(list)) setItems(list);
        setNote(done ? { text: done, error: false } : null);
      })
      .catch((e) => setNote({ text: errorMessage(e), error: true }));

  const label = items.length ? t("shelf.count", { n: items.length }) : t("shelf.emptyShort");
  return (
    <>
      <WidgetCard
        span={span}
        cardRef={ref}
        title={`${t("widget.shelf.name")} · ${label}`}
        onClick={() => !preview && setOpen((o) => !o)}
        className="cursor-pointer"
      >
        <div
          className={`flex w-full min-w-0 items-center gap-2 ${span === "1x1" ? "justify-center" : ""}`}
          style={{ transform: dropping ? "scale(1.06)" : undefined, transition: "transform 160ms cubic-bezier(0.2, 0.9, 0.3, 1.2)" }}
        >
          <span className="relative shrink-0">
            <Inbox size={17} strokeWidth={2.2} style={{ color: dropping ? "var(--lb-text)" : "var(--lb-accent)" }} />
            {span === "1x1" && items.length > 0 && (
              <span className="absolute -end-2 -top-1.5 min-w-[14px] rounded-full px-1 text-center text-[9px] font-bold leading-[14px]" style={{ background: "var(--lb-accent)", color: "#fff" }}>
                {items.length}
              </span>
            )}
          </span>
          {span !== "1x1" && (
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate font-semibold">{dropping ? t("shelf.drop") : t("widget.shelf.name")}</div>
              <div className="truncate lb-muted" style={{ fontSize: "var(--lb-small)" }}>
                {label}
              </div>
            </div>
          )}
        </div>
        {dropping && <span className="pointer-events-none absolute inset-0 rounded-[inherit]" style={{ boxShadow: "inset 0 0 0 1.5px var(--lb-accent)" }} />}
      </WidgetCard>
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} width={340} testId="shelf-flyout">
        <div className="mb-1 flex items-center gap-2">
          <span className="flex-1 font-semibold">{t("widget.shelf.name")}</span>
          {items.length > 0 && (
            <>
              <button className="lb-icon-btn lb-focus h-7 px-2 text-[11px] font-semibold" style={{ borderRadius: 8 }} onClick={() => run(ipc.shelfCopy(null), t("shelf.copied"))}>
                {t("shelf.copyAll")}
              </button>
              <button className="lb-icon-btn lb-focus h-7 w-7" style={{ borderRadius: 8 }} aria-label={t("shelf.clear")} title={t("shelf.clear")} onClick={() => run(ipc.shelfRemove(null))}>
                <Trash2 size={13} strokeWidth={2.2} />
              </button>
            </>
          )}
        </div>
        {note && (
          <div className="mb-1 text-[11.5px]" style={{ color: note.error ? "var(--lb-red)" : "var(--lb-muted)" }}>
            {note.text}
          </div>
        )}
        {items.length === 0 ? (
          <div className="px-1.5 py-6 text-center text-[12px] lb-muted">{t("shelf.empty")}</div>
        ) : (
          <div className="lb-thin-scroll -mx-1 max-h-[320px] overflow-y-auto px-1" role="list">
            {items.map((item) => {
              const Icon = item.isDir ? Folder : File;
              return (
                <div
                  key={item.path}
                  role="listitem"
                  className="lb-row group flex cursor-grab items-center gap-2 rounded-lg px-2 py-1.5"
                  title={item.path}
                  // Held and moved 5 px: a real Windows file drag (Explorer, the desktop, chat apps take it).
                  onPointerDown={(e) => {
                    if (e.button === 0 && !(e.target as Element).closest("button")) dragFrom.current = { x: e.clientX, y: e.clientY, path: item.path };
                  }}
                  onPointerUp={() => (dragFrom.current = null)}
                  onPointerMove={(e) => {
                    const from = dragFrom.current;
                    if (!from || !(e.buttons & 1) || Math.hypot(e.clientX - from.x, e.clientY - from.y) <= 5) return;
                    dragFrom.current = null;
                    void ipc.shelfDrag(from.path).catch((err) => setNote({ text: errorMessage(err), error: true }));
                  }}
                >
                  <Icon size={15} strokeWidth={2.2} className="shrink-0" style={{ color: item.isDir ? "var(--lb-amber)" : "var(--lb-accent)" }} />
                  <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{item.name}</span>
                  <button className="lb-icon-btn lb-focus h-6 w-6 shrink-0" style={{ borderRadius: 6 }} aria-label={t("shelf.open", { name: item.name })} title={t("shelf.open", { name: item.name })} onClick={() => run(ipc.shelfOpen(item.path))}>
                    <ExternalLink size={12} strokeWidth={2.2} />
                  </button>
                  <button className="lb-icon-btn lb-focus h-6 w-6 shrink-0" style={{ borderRadius: 6 }} aria-label={t("shelf.copy", { name: item.name })} title={t("shelf.copy", { name: item.name })} onClick={() => run(ipc.shelfCopy(item.path), t("shelf.copied"))}>
                    <ClipboardCopy size={12} strokeWidth={2.2} />
                  </button>
                  <button className="lb-icon-btn lb-focus h-6 w-6 shrink-0" style={{ borderRadius: 6 }} aria-label={t("shelf.remove", { name: item.name })} title={t("shelf.remove", { name: item.name })} onClick={() => run(ipc.shelfRemove(item.path))}>
                    <X size={12} strokeWidth={2.2} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
        <div className="mt-1.5 px-1.5 text-[10.5px] leading-snug lb-faint">{t("shelf.hint")}</div>
      </Popover>
    </>
  );
}
