// Overlay windows (dock, toast): no native tooltips. WebView2 shows a `title` in its own top-most window, which
// flashed as a dark box at the screen edge each time the dock re-rendered or slid away under it (#32). Every
// `title` is moved to `data-tip` (and an accessible name / description), and shown by this label, drawn inside
// the page: it goes away with the dock and never opens a window.

const DELAY_MS = 600;
const GAP = 8;

/** Name from the title when the element has none, else a description (title's own accessibility mapping). */
function moveTitle(el: Element): void {
  const title = el.getAttribute("title");
  if (title === null) return;
  el.removeAttribute("title");
  if (!title) return el.removeAttribute("data-tip");
  el.setAttribute("data-tip", title);
  if (!el.hasAttribute("aria-label") && !el.textContent?.trim()) el.setAttribute("aria-label", title);
  else if (el.getAttribute("aria-label") !== title) el.setAttribute("aria-description", title);
}

export function installTooltips(): () => void {
  const scan = (root: Element) => {
    moveTitle(root);
    root.querySelectorAll("[title]").forEach(moveTitle);
  };
  scan(document.body);
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "attributes") moveTitle(r.target as Element);
      else r.addedNodes.forEach((n) => n instanceof Element && scan(n));
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["title"] });

  const tip = document.createElement("div");
  tip.className = "lb-tip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  document.body.append(tip);
  let timer = 0;
  let current: HTMLElement | null = null;

  const hide = () => {
    window.clearTimeout(timer);
    current = null;
    tip.hidden = true;
  };
  const show = (el: HTMLElement) => {
    // Gone, or the dock slid away meanwhile.
    if (!el.isConnected || document.documentElement.dataset.hidden === "true") return;
    tip.textContent = el.dataset.tip ?? "";
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    // Above the element (toward the screen centre for a bottom dock), below when there is no room.
    const top = r.top - t.height - GAP >= 0 ? r.top - t.height - GAP : r.bottom + GAP;
    const left = Math.min(Math.max(4, r.left + r.width / 2 - t.width / 2), window.innerWidth - t.width - 4);
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  };
  const over = (e: PointerEvent) => {
    const el = (e.target as Element | null)?.closest?.<HTMLElement>("[data-tip]") ?? null;
    if (el === current) return;
    hide();
    // Dock icons already show their name in the magnifier's label.
    if (!el || el.closest("[data-mag]")) return;
    current = el;
    timer = window.setTimeout(() => show(el), DELAY_MS);
  };
  document.addEventListener("pointerover", over, true);
  document.addEventListener("pointerdown", hide, true);
  document.addEventListener("wheel", hide, { capture: true, passive: true });
  document.documentElement.addEventListener("pointerleave", hide);
  window.addEventListener("blur", hide);
  return () => {
    observer.disconnect();
    hide();
    tip.remove();
    document.removeEventListener("pointerover", over, true);
    document.removeEventListener("pointerdown", hide, true);
    document.removeEventListener("wheel", hide, { capture: true });
    document.documentElement.removeEventListener("pointerleave", hide);
    window.removeEventListener("blur", hide);
  };
}
