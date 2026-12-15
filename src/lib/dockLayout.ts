// System controls represent a single action. Other widgets (notes, timers,
// image frames…) can carry independent data under their own instance IDs.
const singleControls = new Set(["apps", "search", "hidden-tray", "volume", "brightness", "desktops", "quick-toggles"]);

export function isSingleControl(id: string): boolean {
  return singleControls.has(id);
}

/** Preserve the user's order, widget sizes and intentional empty layouts.
 * The built-in Orbit menu already includes search. Retire only the original
 * factory tile, never a resized one or one added explicitly via the picker. */
export function uniqueDockControls<T extends { widgetId: string; instanceId?: string; span: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter(({ widgetId, instanceId, span }) => {
    if (widgetId === "search" && instanceId === "search-default" && span === "2x1") return false;
    if (!isSingleControl(widgetId)) return true;
    if (seen.has(widgetId)) return false;
    seen.add(widgetId);
    return true;
  });
}
