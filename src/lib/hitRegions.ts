// Interactive-region bookkeeping for click-through overlay windows (dock + toast).
// Every registered element's bounding box (physical px) is sent to the backend, which toggles
// set_ignore_cursor_events as the cursor enters/leaves them. "Capture" mode makes the entire
// window interactive (drags, open context menus). "Hold" tells the auto-hide engine to keep the dock
// shown: a flyout / preview / menu is open or a text field has focus.

import { useEffect, type RefObject } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ipc, subscribe, type HitRect } from "./ipc";

const elements = new Set<HTMLElement>();
const holdElements = new Set<HTMLElement>();
let captureCount = 0;
let lastSent = "";
let frame = 0;
let started = false;

function flush(): void {
  frame = 0;
  // CSS px: the backend maps them with the window's real client width, so a stale or zoomed
  // devicePixelRatio (dock moved to a screen with another scale) can no longer shift the right side.
  const rects: HitRect[] = [];
  let visibleHold = false;
  for (const el of elements) {
    if (!el.isConnected) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (holdElements.has(el)) visibleHold = true;
    rects.push([r.left, r.top, r.width, r.height]);
  }
  const capture = captureCount > 0;
  const active = document.activeElement;
  // Only fields you type in hold the dock: a file / checkbox / colour input keeps focus after use (the image
  // frame's file picker did) and would keep an auto-hiding dock shown forever.
  const textInput = active instanceof HTMLInputElement && !["file", "checkbox", "radio", "button", "submit", "range", "color"].includes(active.type);
  const typing = document.hasFocus() && (textInput || active instanceof HTMLTextAreaElement);
  const hold = capture || typing || visibleHold;
  const cssWidth = window.innerWidth;
  const key = JSON.stringify([rects, capture, hold, cssWidth]);
  if (key === lastSent) return;
  lastSent = key;
  void ipc.setHitRegions(rects, capture, hold, cssWidth).catch(() => {
    lastSent = "";
  });
}

export function scheduleHitFlush(): void {
  if (!frame) frame = requestAnimationFrame(flush);
}

function ensureStarted(): void {
  if (started) return;
  started = true;
  // Catch unreported CSS shifts only while visible. Resize and capture updates
  // stay live so a hidden dock can still release a hold or handle a drag.
  let watchdog: number | undefined;
  const syncWatchdog = () => {
    if (document.documentElement.dataset.hidden === "true") {
      window.clearInterval(watchdog);
      watchdog = undefined;
    } else if (watchdog === undefined) {
      scheduleHitFlush();
      watchdog = window.setInterval(scheduleHitFlush, 250);
    }
  };
  new MutationObserver(syncWatchdog).observe(document.documentElement, {
    attributes: true, attributeFilter: ["data-hidden"],
  });
  syncWatchdog();
  window.addEventListener("resize", scheduleHitFlush);
  window.addEventListener("focusin", scheduleHitFlush);
  window.addEventListener("focusout", scheduleHitFlush);
  window.addEventListener("blur", scheduleHitFlush);
  // Backend watchdog (window_manager `StaleHold`): a hold outlived the pointer, the buttons and focus. A synthetic
  // blur closes everything that listens for it: popovers, menus, the tray overflow, previews, magnification, drags.
  const label = getCurrentWindow().label;
  subscribe("dock:release-holds", (target) => {
    if (target === label) window.dispatchEvent(new Event("blur"));
  });
}

/** `hold`: a visible flyout or menu keeps an auto-hiding dock shown. */
export function registerHitElement(el: HTMLElement, hold = false): () => void {
  ensureStarted();
  elements.add(el);
  if (hold) holdElements.add(el);
  const ro = new ResizeObserver(scheduleHitFlush);
  ro.observe(el);
  scheduleHitFlush();
  return () => {
    ro.disconnect();
    elements.delete(el);
    holdElements.delete(el);
    scheduleHitFlush();
  };
}

/** Make the whole window interactive until the returned release function is called. */
export function pushCapture(): () => void {
  ensureStarted();
  captureCount += 1;
  scheduleHitFlush();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    captureCount = Math.max(0, captureCount - 1);
    scheduleHitFlush();
  };
}

/**
 * `pushCapture` for a pointer drag: `end` also runs on a window-level pointerup / pointercancel / blur, so a drag
 * whose element lost its pointer capture or unmounted still ends. Otherwise the whole dock window stayed
 * interactive (clicks on the desktop under it lost) and auto-hide stayed held. `end` must be idempotent.
 */
export function pushDragCapture(end: (e: Event) => void): () => void {
  const release = pushCapture();
  // A move with no button down means the release was lost: cancel (not a drop) instead of keeping the whole window
  // eating clicks (#35, half the screen dead until the dock lost focus).
  const move = (e: PointerEvent) => {
    if ((e.buttons & 1) === 0) end(new Event("pointercancel"));
  };
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
  window.addEventListener("blur", end);
  window.addEventListener("pointermove", move);
  return () => {
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    window.removeEventListener("blur", end);
    window.removeEventListener("pointermove", move);
    release();
  };
}

export function useHitRegion(ref: RefObject<HTMLElement | null>, enabled = true, hold = false): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    return registerHitElement(el, hold);
  }, [ref, enabled, hold]);
}

export function useCapture(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    return pushCapture();
  }, [active]);
}
