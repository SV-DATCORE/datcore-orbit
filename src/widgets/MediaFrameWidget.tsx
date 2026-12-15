// « Cadre image »: an AIO-screen-style tile showing the user's GIF / WebP / PNG / JPG (or a looping
// preset) in a concentric glass frame. Files are copied by the backend into
// %APPDATA%\datcore-orbit\widget_media and served as wgmedia://; SQLite keeps only the settings (notes
// table, key `media-frame:<instance>`). The image is unmounted while the dock is hidden, so a GIF
// costs no decoding and no memory behind a fullscreen app.

import { convertFileSrc } from "@tauri-apps/api/core";
import { ImagePlus, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Popover } from "../components/ui";
import { useHub } from "../engine/DataHub";
import { useI18n, type TranslationKey } from "../i18n";
import { errorMessage, ipc } from "../lib/ipc";
import type { WidgetProps } from "../types/orbit";
import { isRtl } from "../lib/rtl";

type Source = { kind: "file"; name: string } | { kind: "url"; url: string } | { kind: "preset"; id: PresetId } | null;
type PresetId = "aurora" | "dusk" | "mono";
interface FrameConfig {
  source: Source;
  fit: "cover" | "contain";
  shape: "square" | "wide" | "banner";
  /** Width / height set by dragging the tile's right edge; overrides `shape` until a shape is picked again. */
  ratio?: number;
}

const MIN_RATIO = 1;
const MAX_RATIO = 12;

const DEFAULT: FrameConfig = { source: { kind: "preset", id: "aurora" }, fit: "cover", shape: "square" };
const PRESETS: Array<{ id: PresetId; label: TranslationKey }> = [
  { id: "aurora", label: "frame.preset.aurora" },
  { id: "dusk", label: "frame.preset.dusk" },
  { id: "mono", label: "frame.preset.mono" },
];
export const EXTENSIONS: Record<string, string> = { "image/gif": "gif", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

const noteKey = (instanceId: string) => `media-frame:${instanceId}`;

function parse(raw: string): FrameConfig {
  try {
    const v = JSON.parse(raw) as Partial<FrameConfig>;
    return { ...DEFAULT, ...v };
  } catch {
    return DEFAULT;
  }
}

/** http(s) only: a pasted `file:` or `javascript:` URL is never used as an image source. */
export function safeImageUrl(text: string): string | null {
  try {
    const url = new URL(text.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** GIF / WebP may be animated: every frame is decoded and kept while the image is on screen. */
export const mayAnimate = (url: string) => /\.(gif|webp)(?:$|[?#])/i.test(url);

/**
 * First frame of `url` painted once into a canvas at the tile's pixel size; the decoded image is dropped
 * right after, so no frame is decoded or cached while it shows. « Mode économie » uses it for animated images.
 */
export function StillFrame({ url, fit, ratio }: { url: string; fit: "cover" | "contain"; ratio: number }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      const canvas = ref.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx || !img.naturalWidth || !img.naturalHeight) return;
      const box = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(box.width * devicePixelRatio));
      canvas.height = Math.max(1, Math.round(box.height * devicePixelRatio));
      const pick = fit === "cover" ? Math.max : Math.min;
      const scale = pick(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
      const w = img.naturalWidth * scale;
      const h = img.naturalHeight * scale;
      ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
      img.src = "";
    };
    img.src = url;
    return () => {
      img.onload = null;
      img.src = "";
    };
  }, [url, fit, ratio]);
  return <canvas ref={ref} aria-hidden className="absolute inset-0 h-full w-full" />;
}

function FrameContent({ config, still, ratio }: { config: FrameConfig; still: boolean; ratio: number }) {
  const src = config.source;
  if (!src) return <ImagePlus size={16} strokeWidth={2.2} className="lb-muted" />;
  if (src.kind === "preset") return <div aria-hidden className={`lb-frame-preset lb-frame-${src.id}`} />;
  const url = src.kind === "file" ? convertFileSrc(src.name, "wgmedia") : src.url;
  if (still && mayAnimate(url)) return <StillFrame url={url} fit={config.fit} ratio={ratio} />;
  return <img src={url} alt="" draggable={false} className="absolute inset-0 h-full w-full" style={{ objectFit: config.fit }} />;
}

export function MediaFrameWidget({ instance, preview }: WidgetProps) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState<FrameConfig>(DEFAULT);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveRatio, setLiveRatio] = useState<number | null>(null);
  const hidden = useHub((s) => s.fullscreen);
  // « Mode économie »: an animated image plays only under the pointer.
  const eco = useHub((s) => s.settings?.ecoMode === true);
  const [hover, setHover] = useState(false);

  useEffect(() => {
    if (preview) return;
    void ipc.getNote(noteKey(instance.instanceId)).then((raw) => raw && setConfig(parse(raw))).catch(() => undefined);
  }, [instance.instanceId, preview]);

  const save = (next: FrameConfig) => {
    setConfig(next);
    void ipc.saveNote(noteKey(instance.instanceId), JSON.stringify(next)).catch((e) => setError(errorMessage(e)));
  };
  const previousFile = config.source?.kind === "file" ? config.source.name : null;
  /** Switching away from an uploaded file deletes it (one file per frame at most). */
  const pickSource = (source: Source) => {
    if (previousFile) void ipc.mediaFrameDelete(previousFile).catch(() => undefined);
    setError(null);
    save({ ...config, source });
  };

  const upload = async (file: File) => {
    const ext = EXTENSIONS[file.type];
    if (!ext) return setError(t("frame.badType"));
    setBusy(true);
    setError(null);
    try {
      const name = await ipc.mediaFrameSave(new Uint8Array(await file.arrayBuffer()), ext, previousFile);
      save({ ...config, source: { kind: "file", name } });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const ratio = liveRatio ?? config.ratio ?? (config.shape === "banner" ? 5 / 2 : config.shape === "wide" ? 16 / 9 : 1);
  const side = `calc(var(--lb-cell) * ${ratio})`;

  /** Right-edge handle: the tile follows the pointer (1:1 .. 12:1), saved on release. */
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (preview || e.button !== 0) return;
    e.stopPropagation(); // not a dock reorder drag, not a click on the tile
    e.preventDefault();
    const tile = ref.current;
    if (!tile) return;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    // Side dock: the tile runs down the column, so the bottom edge resizes it (same ratio: length / thickness).
    const vertical = tile.closest('[data-orient="vertical"]') !== null;
    const { width, height } = tile.getBoundingClientRect();
    const [length, thickness] = vertical ? [height, width] : [width, height];
    const start = vertical ? e.clientY : e.clientX;
    let next = length / thickness;
    const move = (ev: PointerEvent) => {
      // The handle sits on the end edge: in RTL that is the left one, so dragging left grows the tile.
      const delta = (vertical ? ev.clientY : ev.clientX) - start;
      next = Math.min(MAX_RATIO, Math.max(MIN_RATIO, (length + (!vertical && isRtl() ? -delta : delta)) / thickness));
      setLiveRatio(next);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      save({ ...config, ratio: Math.round(next * 100) / 100 });
      setLiveRatio(null);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const pill = (active: boolean) => (active ? { background: "var(--lb-accent)", color: "#fff" } : { background: "var(--lb-track)" });

  return (
    <>
      <div
        ref={ref}
        role="button"
        tabIndex={0}
        aria-label={t("widget.media-frame.name")}
        title={t("widget.media-frame.name")}
        className="lb-card lb-frame lb-focus relative flex shrink-0 cursor-pointer items-center justify-center overflow-hidden"
        style={{ width: side, height: "var(--lb-cell)", ["--frame-ratio" as string]: ratio }}
        onClick={() => !preview && setOpen((o) => !o)}
        onPointerEnter={() => setHover(true)}
        onPointerLeave={() => setHover(false)}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && !preview && setOpen((o) => !o)}
      >
        {!hidden && <FrameContent config={preview ? DEFAULT : config} still={eco && !hover} ratio={ratio} />}
        {!preview && (
          <div
            aria-hidden
            className="lb-frame-resize"
            title={t("frame.resize")}
            onPointerDown={startResize}
            onClick={(e) => e.stopPropagation()}
          />
        )}
      </div>
      {/* Outside the flyout: the file dialog blurs the dock, which closes the flyout and would unmount the input before its change event. */}
      <input
        ref={fileRef}
        type="file"
        accept="image/gif,image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void upload(file);
        }}
      />
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} width={296} testId="frame-flyout">
        <div className="mb-2 font-semibold">{t("widget.media-frame.name")}</div>
        <button className="lb-icon-btn lb-focus mb-2 flex h-8 w-full items-center justify-center gap-1.5 font-semibold" style={pill(true)} disabled={busy} onClick={() => fileRef.current?.click()}>
          <Upload size={13} strokeWidth={2.4} /> {busy ? t("common.loading") : t("frame.choose")}
        </button>
        <form
          className="mb-2 flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            const safe = safeImageUrl(url);
            if (!safe) return setError(t("frame.badUrl"));
            pickSource({ kind: "url", url: safe });
            setUrl("");
          }}
        >
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={t("frame.urlPlaceholder")}
            aria-label={t("frame.urlPlaceholder")}
            maxLength={2048}
            className="lb-focus min-w-0 flex-1 rounded-lg border-none px-2 py-1 text-[12px] outline-none"
            style={{ background: "var(--lb-card-hover)", color: "var(--lb-text)" }}
          />
          <button type="submit" className="lb-icon-btn lb-focus h-7 px-2.5 text-[12px]" style={pill(false)}>
            {t("frame.use")}
          </button>
        </form>
        {error && <div className="mb-2 text-[11.5px]" style={{ color: "var(--lb-red)" }}>{error}</div>}
        <div className="mb-1 text-[11px] lb-faint">{t("frame.presets")}</div>
        <div className="mb-2 flex gap-1.5">
          {PRESETS.map((p) => {
            const active = config.source?.kind === "preset" && config.source.id === p.id;
            return (
              <button key={p.id} className="lb-focus relative h-9 flex-1 overflow-hidden rounded-[8px] border-none" aria-pressed={active} title={t(p.label)} onClick={() => pickSource({ kind: "preset", id: p.id })} style={{ outline: active ? "2px solid var(--lb-accent)" : "none" }}>
                <span aria-hidden className={`lb-frame-preset lb-frame-${p.id}`} />
                <span className="relative text-[10.5px] font-semibold text-white" style={{ textShadow: "0 1px 2px rgb(0 0 0 / 0.6)" }}>{t(p.label)}</span>
              </button>
            );
          })}
        </div>
        <div className="mb-1.5 flex items-center gap-1.5">
          <span className="w-[64px] shrink-0 text-[11px] lb-faint">{t("frame.fit")}</span>
          {(["cover", "contain"] as const).map((fit) => (
            <button key={fit} className="lb-icon-btn lb-focus h-7 flex-1 text-[12px]" style={pill(config.fit === fit)} aria-pressed={config.fit === fit} onClick={() => save({ ...config, fit })}>
              {t(fit === "cover" ? "frame.cover" : "frame.contain")}
            </button>
          ))}
        </div>
        <div className="mb-2 flex items-center gap-1.5">
          <span className="w-[64px] shrink-0 text-[11px] lb-faint">{t("frame.shape")}</span>
          {(["square", "wide", "banner"] as const).map((shape) => (
            <button key={shape} className="lb-icon-btn lb-focus h-7 flex-1 text-[12px]" style={pill(!config.ratio && config.shape === shape)} aria-pressed={!config.ratio && config.shape === shape} onClick={() => save({ ...config, shape, ratio: undefined })}>
              {t(`frame.${shape}`)}
            </button>
          ))}
        </div>
        {config.source && (
          <button className="lb-icon-btn lb-focus flex h-7 w-full items-center justify-center gap-1.5 text-[12px]" style={{ color: "var(--lb-red)" }} onClick={() => pickSource(null)}>
            <Trash2 size={12} strokeWidth={2.4} /> {t("frame.remove")}
          </button>
        )}
      </Popover>
    </>
  );
}
