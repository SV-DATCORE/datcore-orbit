import { useLayoutEffect, useRef, useState, type WheelEvent } from "react";
import { clamp } from "../lib/format";
import { isRtl } from "../lib/rtl";

// Keep the same two slots throughout a scroll, including at either end.
export const SCROLL_BUTTON_SIZE = 24;
const FADE = 20;

function dimensions(el: HTMLElement, vertical: boolean) {
  const size = vertical ? el.clientHeight : el.clientWidth;
  const max = (vertical ? el.scrollHeight : el.scrollWidth) - size;
  const sign = !vertical && isRtl() ? -1 : 1;
  const pos = (vertical ? el.scrollTop : el.scrollLeft) * sign;
  return { size, max, sign, pos };
}

// Bring the next partly hidden tile to the opposite edge. An apps group can
// span several screens, so use its individual buttons as stops.
function pageDistance(el: HTMLElement, vertical: boolean, forward: boolean) {
  const { size, sign } = dimensions(el, vertical);
  const bounds = el.getBoundingClientRect();
  const reverse = forward !== (sign > 0);
  const start = vertical ? (reverse ? bounds.bottom : bounds.top) : (reverse ? bounds.right : bounds.left);
  const page = Math.max(1, size - 2 * FADE);
  let distance = page;
  for (const tile of el.children) {
    const apps = tile.querySelectorAll("[data-app-id]");
    for (const item of apps.length ? apps : [tile]) {
      const r = item.getBoundingClientRect();
      const near = vertical ? (reverse ? r.bottom : r.top) : (reverse ? r.right : r.left);
      const offset = (near - start) * (reverse ? -1 : 1);
      const extent = vertical ? r.height : r.width;
      if (offset + extent > size - FADE && offset > FADE && extent <= page) {
        distance = Math.min(distance, offset - FADE);
      }
    }
  }
  return forward ? distance : -distance;
}

export function useDockScroll(vertical: boolean, language: string) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const revealOnAdd = useRef<"start" | "end" | null>(null);
  const animation = useRef<{ target: number; frame: number } | null>(null);
  const [edges, setEdges] = useState("");
  const crowded = !!edges;

  function stop() {
    if (animation.current) cancelAnimationFrame(animation.current.frame);
    animation.current = null;
  }

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      const { pos, max } = dimensions(el, vertical);
      // Include the space that removing BOTH buttons would give back.
      const fits = max <= (crowded ? 2 * SCROLL_BUTTON_SIZE : 0) + 1;
      const value = fits ? "" : [pos > 1 && "start", max - pos > 1 && "end"].filter(Boolean).join(" ");
      setEdges(value);
    };
    const resize = new ResizeObserver(update);
    const watch = () => {
      resize.disconnect();
      resize.observe(el);
      for (const child of el.children) resize.observe(child);
      // The picker prepends apps and appends other widgets. Wait for the
      // arrow slots before going to the end if this is the first overflow.
      if (revealOnAdd.current) {
        const { max, sign } = dimensions(el, vertical);
        if (crowded || max <= 1) {
          stop();
          el[vertical ? "scrollTop" : "scrollLeft"] = revealOnAdd.current === "end" ? sign * max : 0;
          revealOnAdd.current = null;
        }
      }
      update();
    };
    const mutation = new MutationObserver(watch);
    mutation.observe(el, { childList: true });
    el.addEventListener("scroll", update, { passive: true });
    watch();
    return () => {
      stop();
      resize.disconnect();
      mutation.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [vertical, language, crowded]);

  function move(el: HTMLElement, delta: number) {
    const { pos, sign, max } = dimensions(el, vertical);
    const axis = vertical ? "scrollTop" : "scrollLeft";
    const target = clamp((animation.current?.target ?? pos) + delta, 0, max);
    stop();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el[axis] = sign * target;
      return;
    }
    // Interpolate from time, not the rounded scrollLeft read back from
    // WebView2. The last frame always terminates, even after a resize.
    const start = performance.now();
    const tick = (time: number) => {
      const t = clamp((time - start) / 190, 0, 1);
      el[axis] = sign * (target + (pos - target) * (1 - t) ** 3);
      animation.current = t < 1 ? { target, frame: requestAnimationFrame(tick) } : null;
    };
    animation.current = { target, frame: requestAnimationFrame(tick) };
  }

  function onWheel(e: WheelEvent<HTMLElement>) {
    const el = scrollRef.current;
    // Portalled menus bubble through React too. Leave their lists alone.
    if (!el || !crowded || e.ctrlKey || !e.currentTarget.contains(e.target as Node)) return;
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (horizontal !== vertical && el.contains(e.target as Node)) {
      stop(); // The browser already scrolls the strip on this axis.
      return;
    }
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? dimensions(el, vertical).size : 1;
    const delta = horizontal ? e.deltaX * (!vertical && isRtl() ? -1 : 1) : e.deltaY;
    if (delta) move(el, delta * unit);
  }

  function page(forward: boolean) {
    const el = scrollRef.current;
    if (el) move(el, pageDistance(el, vertical, forward));
  }

  return { scrollRef, edges, onWheel, page, revealOnAdd };
}
