// Liquid Glass toggle (Settings rows, Setup Wizard). A frosted pill track with an oversized glass lens
// thumb, 132 % of the track height, overflowing it above and below. The lens holds a copy of the track
// scaled 1.16x about its centre, counter-translated with the same spring as the thumb so the copy stays
// pinned under the glass: the track's edge and label visibly bend through it. Specular rim, red / cyan
// rim dispersion and the glyph sit on top. Styles: `.lgt*` in index.css.
//
// OFF: silver glass track, clear lens on the left, label on the right.
// ON: deep tinted track with an accent underglow, smoked lens on the right, label on the left.

import type { CSSProperties, ReactNode } from "react";
import { useI18n } from "../i18n";

export function LiquidGlassToggle(props: {
  checked: boolean;
  onChange: (value: boolean) => void;
  /** Accessible name: the visible label of the row the toggle sits in. */
  label?: string;
  /** Track text, On / Off by default. */
  onText?: string;
  offText?: string;
  /** Glyph inside the lens per state; a glowing dot by default. */
  iconOn?: ReactNode;
  iconOff?: ReactNode;
  /** Track height in px: 26 in Settings rows, 40 in the wizard. */
  size?: number;
  disabled?: boolean;
  /** "gel" (light Settings): recessed track, emerald fill, white sphere thumb, no text. */
  variant?: "lens" | "gel";
}) {
  const { t } = useI18n();
  const h = props.size ?? 26;
  if (props.variant === "gel") {
    return (
      <button
        type="button"
        role="switch"
        aria-checked={props.checked}
        aria-label={props.label}
        disabled={props.disabled}
        className="lgt-gel lb-focus"
        style={{ "--lgt-h": `${h}px` } as CSSProperties}
        onClick={() => props.onChange(!props.checked)}
      >
        <span className="lgt-gel-thumb" aria-hidden="true" />
      </button>
    );
  }
  const w = Math.round(h * 2.6);
  const tw = Math.round(h * 1.12);
  const th = Math.round(h * 1.32);
  const overhang = Math.round(h * 0.1);
  const xOff = -overhang;
  const xOn = w - tw + overhang;
  const style = {
    "--lgt-h": `${h}px`,
    "--lgt-w": `${w}px`,
    "--lgt-tw": `${tw}px`,
    "--lgt-th": `${th}px`,
    "--lgt-x-off": `${xOff}px`,
    "--lgt-x-on": `${xOn}px`,
    "--lgt-x": `${props.checked ? xOn : xOff}px`,
  } as CSSProperties;

  const face = (main: boolean) => (
    <span className={main ? "lgt-face lgt-face-main" : "lgt-face"}>
      <span className="lgt-layer lgt-layer-off" />
      <span className="lgt-layer lgt-layer-on" />
      <span className="lgt-text lgt-text-on">{props.onText ?? t("switch.on")}</span>
      <span className="lgt-text lgt-text-off">{props.offText ?? t("switch.off")}</span>
    </span>
  );

  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      disabled={props.disabled}
      className="lgt lb-focus"
      style={style}
      onClick={() => props.onChange(!props.checked)}
    >
      <span aria-hidden="true">{face(true)}</span>
      <span className="lgt-thumb" aria-hidden="true">
        <span className="lgt-lens">{face(false)}</span>
        <span className="lgt-icon lgt-icon-off">
          <span className="lgt-glyph">{props.iconOff ?? <span className="lgt-dot" />}</span>
        </span>
        <span className="lgt-icon lgt-icon-on">
          <span className="lgt-glyph">{props.iconOn ?? <span className="lgt-dot" />}</span>
        </span>
        <span className="lgt-rim" />
      </span>
    </button>
  );
}
