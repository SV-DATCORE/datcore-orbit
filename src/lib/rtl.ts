// Right-to-left helper. `setActiveLang` (i18n) sets `<html dir>`; CSS mirrors itself through logical
// properties, but pointer and keyboard maths read physical x and need the reading direction.

export function isRtl(): boolean {
  return typeof document !== "undefined" && document.documentElement.dir === "rtl";
}
