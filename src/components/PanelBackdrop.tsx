// Live desktop behind the Settings window (`glass://capture?panel=1`, see graphics/dxgi_capture.rs).
// The window is excluded from capture, so this is exactly what sits behind it: drawn as the page
// background (half resolution, RGBA, scaled up by the canvas), it is what the clear glass panels blur
// and refract (`backdrop-filter`). Per frame it only paints and sets `--g-dim` / `--g-veil` on the
// Settings root from the frame's luminance (no React render); `onState` fires when the backdrop state
// changes: "live" once a frame landed, "none" when none comes (Settings on another screen than the
// dock, or no capture).

import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef } from "react";
import { subscribe } from "../lib/ipc";

export type BackdropState = "pending" | "live" | "none";

/** `glass://capture?panel=1`, resolved lazily: convertFileSrc throws until the Tauri bridge exists. */
const panelUrl = () => `${convertFileSrc("capture", "glass")}?panel=1`;
/** No frame this long after opening or moving: fall back to solid smoked glass. */
const FRAME_TIMEOUT_MS = 900;

/** How much the glass smokes the desktop behind it so white text holds (mean luminance 0..1 in):
 *  `dim` = backdrop brightness under the panels (keeps L * dim^2.2 near 0.12), `veil` = smoke over the window. */
export function smokeFor(luminance: number): { dim: number; veil: number } {
  const dim = Math.min(0.9, Math.max(0.42, (0.12 / Math.max(luminance, 0.01)) ** (1 / 2.2)));
  const veil = Math.min(0.5, Math.max(0.12, (luminance - 0.04) * 0.9));
  return { dim, veil };
}

export function PanelBackdrop(props: { onState: (state: BackdropState) => void }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const report = useRef(props.onState);
  report.current = props.onState;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    const root = canvas?.parentElement;
    if (!canvas || !ctx || !root) return;
    let disposed = false;
    let inflight = false;
    let wanted = Number.MAX_SAFE_INTEGER; // pick up a frame captured before mount
    let fetched = -1;
    let timer = 0;
    let state: BackdropState = "pending";
    const setState = (next: BackdropState) => {
      if (next !== state) report.current((state = next));
    };
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        setState("none");
      }, FRAME_TIMEOUT_MS);
    };

    const pull = async () => {
      if (inflight || disposed || wanted === fetched) return;
      inflight = true;
      const seq = wanted;
      try {
        const resp = await fetch(`${panelUrl()}&t=${seq}`, { cache: "no-store" });
        if (resp.status === 200) {
          const w = Number(resp.headers.get("X-Width"));
          const h = Number(resp.headers.get("X-Height"));
          const [x, y] = (resp.headers.get("X-Inner") ?? "0,0").split(",").map(Number);
          const lum = Number(resp.headers.get("X-Lum")) || 0;
          const buf = await resp.arrayBuffer();
          if (!disposed && w > 0 && h > 0 && buf.byteLength === w * h * 4) {
            // Half-resolution frame: the canvas is half the window's device pixels, stretched by CSS.
            const dpr = window.devicePixelRatio || 1;
            const cw = Math.round((canvas.clientWidth * dpr) / 2);
            const ch = Math.round((canvas.clientHeight * dpr) / 2);
            if (canvas.width !== cw || canvas.height !== ch) {
              canvas.width = cw;
              canvas.height = ch;
            }
            ctx.putImageData(new ImageData(new Uint8ClampedArray(buf), w, h), x || 0, y || 0);
            const { dim, veil } = smokeFor(lum);
            root.style.setProperty("--g-dim", dim.toFixed(3));
            root.style.setProperty("--g-veil", veil.toFixed(3));
            window.clearTimeout(timer);
            setState("live");
          }
        }
        fetched = seq;
      } catch (err) {
        console.warn("[orbit] settings backdrop fetch failed", err);
      } finally {
        inflight = false;
        if (wanted !== fetched) void pull();
      }
    };

    const off = subscribe("glass:panel", (seq) => {
      wanted = seq;
      void pull();
    });
    // Moved onto a screen the capture does not cover: the old picture would be wrong, so fall back.
    let offMoved: Promise<() => void> | null = null;
    try {
      offMoved = getCurrentWindow().onMoved(arm);
    } catch {
      // No Tauri window (browser preview): the frame timeout still falls back.
    }
    arm();
    void pull();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      off();
      void offMoved?.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, []);

  return <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden />;
}
