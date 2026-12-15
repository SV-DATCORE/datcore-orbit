// Surface themes + size presets, applied as CSS custom properties on <html>.

import type { GlassTint, SizePreset, SizeTokens, ThemeId, ThemeTokens } from "../types/orbit";

/**
 * A matte bar in one fixed tile colour, built like Beige:
 * opaque surface, cards one step toward the ink, the ink with the better contrast on that colour.
 */
function matte(id: ThemeId, tile: string, light: boolean): ThemeTokens {
  const ink = light ? "#111113" : "#F5F5F7";
  const step = (pct: number) => `color-mix(in oklch, ${tile}, ${light ? "black" : "white"} ${pct}%)`;
  const line = light ? "rgb(0 0 0 / 0.09)" : "rgb(255 255 255 / 0.12)";
  return {
    id,
    scheme: light ? "light" : "dark",
    surface: tile,
    border: "1px solid transparent",
    card: step(light ? 5 : 8),
    cardBorder: "transparent",
    cardHover: step(light ? 9 : 14),
    text: ink,
    muted: `color-mix(in srgb, ${ink} 72%, transparent)`,
    faint: `color-mix(in srgb, ${ink} 42%, transparent)`,
    track: line,
    backdrop: "blur(20px) saturate(140%)",
    menu: tile,
    shadow: light ? "0 8px 28px rgb(0 0 0 / 0.14)" : "0 10px 36px rgb(0 0 0 / 0.4)",
    usesGlassShader: false,
  };
}

export const THEMES: Record<ThemeId, ThemeTokens> = {
  // iOS Liquid Glass (default): the shader refracts the live desktop through a curved, clear lens.
  "liquid-glass": {
    id: "liquid-glass",
    scheme: "dark",
    surface: "rgba(16, 18, 24, 0.30)",
    border: "1px solid rgb(255 255 255 / 0.2)",
    // Near-clear tiles with a thin specular edge: they must not darken the clear capsule.
    card: "rgb(255 255 255 / 0.045)",
    cardBorder: "rgb(255 255 255 / 0.14)",
    cardHover: "rgb(255 255 255 / 0.09)",
    text: "#F5F5F7",
    muted: "rgba(235, 235, 245, 0.7)",
    faint: "rgba(235, 235, 245, 0.4)",
    track: "rgb(255 255 255 / 0.16)",
    backdrop: "none",
    // Popovers (tray grid, volume mixer, search, previews, menus) share the clear glossy finish:
    // a top sheen over a lighter veil, plus a specular inner lip.
    menu: "linear-gradient(180deg in oklch, rgb(255 255 255 / 0.1), rgb(255 255 255 / 0.02) 42%, rgb(255 255 255 / 0)), rgba(28, 30, 36, 0.8)",
    shadow: "0 10px 36px rgb(0 0 0 / 0.3), inset 0 1px 0 rgb(255 255 255 / 0.2)",
    usesGlassShader: true,
  },
  // Matte Liquid Glass: same lens, deeper creamy diffusion, subdued rim, velvety dark veil.
  "matte-glass": {
    id: "matte-glass",
    scheme: "dark",
    surface: "rgba(14, 15, 20, 0.42)",
    border: "1px solid rgb(255 255 255 / 0.14)",
    card: "rgb(255 255 255 / 0.06)",
    cardBorder: "rgb(255 255 255 / 0.09)",
    cardHover: "rgb(255 255 255 / 0.12)",
    text: "#F2F2F5",
    muted: "rgba(232, 232, 240, 0.66)",
    faint: "rgba(232, 232, 240, 0.38)",
    track: "rgb(255 255 255 / 0.13)",
    backdrop: "none",
    menu: "linear-gradient(180deg in oklch, rgb(255 255 255 / 0.06), rgb(255 255 255 / 0) 45%), rgba(26, 27, 32, 0.88)",
    shadow: "0 10px 40px rgb(0 0 0 / 0.36), inset 0 1px 0 rgb(255 255 255 / 0.12)",
    usesGlassShader: true,
  },
  // Frost White: luminous alabaster, dark crisp type, soft shadow.
  white: {
    id: "white",
    scheme: "light",
    surface: "oklch(98% 0.004 95 / 0.92)",
    border: "1px solid rgb(0 0 0 / 0.07)",
    card: "oklch(94.5% 0.005 95 / 0.9)",
    cardBorder: "transparent",
    cardHover: "oklch(91% 0.006 95 / 0.95)",
    text: "#111113",
    muted: "rgba(60, 60, 67, 0.7)",
    faint: "rgba(60, 60, 67, 0.4)",
    track: "rgb(0 0 0 / 0.08)",
    backdrop: "blur(20px) saturate(160%)",
    menu: "oklch(98.5% 0.004 95 / 0.97)",
    shadow: "0 8px 28px rgb(0 0 0 / 0.12), inset 0 1px 0 rgb(255 255 255 / 0.85)",
    usesGlassShader: false,
  },
  // Beige: the original Orbit icon's tile colour (median of the tile, #F0EBE4), warm dark ink.
  beige: {
    id: "beige",
    scheme: "light",
    surface: "#F0EBE4",
    border: "1px solid rgb(60 40 20 / 0.09)",
    card: "oklch(88.6% 0.017 70)",
    cardBorder: "transparent",
    cardHover: "oklch(85.5% 0.02 70)",
    text: "#1d1813",
    muted: "rgb(70 55 40 / 0.72)",
    faint: "rgb(70 55 40 / 0.42)",
    track: "rgb(60 40 20 / 0.09)",
    backdrop: "blur(20px) saturate(140%)",
    menu: "#F0EBE4",
    shadow: "0 8px 28px rgb(60 40 20 / 0.14), inset 0 1px 0 rgb(255 255 255 / 0.8)",
    usesGlassShader: false,
  },
  // The other app-icon tiles. Ink by WCAG contrast: rose and orange read better with dark ink than white.
  obsidian: matte("obsidian", "#141414", false),
  cobalt: matte("cobalt", "#233C96", false),
  purple: matte("purple", "#451B71", false),
  teal: matte("teal", "#2C6D6C", false),
  frost: matte("frost", "#E6E6E6", true),
  rose: matte("rose", "#D35077", true),
  orange: matte("orange", "#E46731", true),
  cerulean: matte("cerulean", "#137FA8", false),
  // Pure OLED Black: every surface is #000 (pixels off), no outline or glass rim anywhere.
  black: {
    id: "black",
    scheme: "dark",
    surface: "#000000",
    border: "1px solid transparent",
    card: "#000000",
    cardBorder: "transparent",
    // Hover is the one lit state: a faint white wash, everything at rest stays #000.
    cardHover: "rgb(255 255 255 / 0.12)",
    text: "#F4F4F5",
    muted: "rgba(228, 228, 231, 0.6)",
    faint: "rgba(228, 228, 231, 0.32)",
    track: "rgb(255 255 255 / 0.12)",
    backdrop: "none",
    menu: "#000000",
    shadow: "none",
    usesGlassShader: false,
  },
  // Fully transparent: the bar and every pill have no fill at all, only a 1 px white hairline; white type and icons
  // carry a soft shadow (index.css) so they read on bright and dark wallpapers. Flyouts keep a readable dark glass.
  transparent: {
    id: "transparent",
    scheme: "dark",
    surface: "transparent",
    border: "1px solid rgb(255 255 255 / 0.18)",
    // Cards inside flyouts keep a faint fill; on the bar itself index.css takes every fill away.
    card: "rgb(255 255 255 / 0.06)",
    cardBorder: "rgb(255 255 255 / 0.18)",
    cardHover: "rgb(255 255 255 / 0.1)",
    text: "#FFFFFF",
    muted: "rgb(255 255 255 / 0.82)",
    faint: "rgb(255 255 255 / 0.55)",
    track: "rgb(255 255 255 / 0.28)",
    backdrop: "none",
    menu: "linear-gradient(180deg in oklch, rgb(255 255 255 / 0.08), rgb(255 255 255 / 0) 42%), rgba(24, 26, 32, 0.86)",
    shadow: "none",
    usesGlassShader: false,
  },
};

/** Glass tint swatches, fed to the shader as its ambient palette (dominant, mid, far end). Clear = none. */
export const GLASS_TINTS: Record<GlassTint, string[]> = {
  clear: [],
  azure: ["oklch(62% 0.19 250)", "oklch(54% 0.21 262)", "oklch(70% 0.15 228)"],
  violet: ["oklch(56% 0.25 295)", "oklch(48% 0.26 288)", "oklch(64% 0.22 315)"],
  mint: ["oklch(70% 0.17 162)", "oklch(60% 0.16 168)", "oklch(76% 0.14 150)"],
  smoke: ["oklch(40% 0.02 260)", "oklch(24% 0.015 260)", "oklch(32% 0.02 255)"],
  rose: ["oklch(66% 0.17 2)", "oklch(58% 0.19 355)", "oklch(72% 0.13 15)"],
  amber: ["oklch(74% 0.15 75)", "oklch(64% 0.16 60)", "oklch(80% 0.12 90)"],
  ocean: ["oklch(52% 0.12 215)", "oklch(42% 0.11 230)", "oklch(62% 0.10 200)"],
};
export const GLASS_TINT_ORDER: GlassTint[] = ["clear", "azure", "violet", "mint", "smoke", "rose", "amber", "ocean"];

/** One-click glass styles (Settings › Liquid Glass): each sets the four optics settings at once. */
export interface GlassStyle {
  theme: ThemeId;
  glassFrostLevel: number;
  glassRefraction: number;
  glassTint: GlassTint;
}
export type GlassStyleId = "calibrated" | "optical" | "frost" | "smoked" | "lagoon" | "blush";
export const GLASS_STYLES: Record<GlassStyleId, GlassStyle> = {
  calibrated: { theme: "liquid-glass", glassFrostLevel: 0.2, glassRefraction: 1, glassTint: "clear" },
  optical: { theme: "liquid-glass", glassFrostLevel: 0, glassRefraction: 1.4, glassTint: "clear" },
  frost: { theme: "liquid-glass", glassFrostLevel: 0.85, glassRefraction: 0.8, glassTint: "clear" },
  smoked: { theme: "matte-glass", glassFrostLevel: 0.55, glassRefraction: 1, glassTint: "smoke" },
  lagoon: { theme: "liquid-glass", glassFrostLevel: 0.3, glassRefraction: 1.2, glassTint: "ocean" },
  blush: { theme: "liquid-glass", glassFrostLevel: 0.35, glassRefraction: 1.1, glassTint: "rose" },
};
export const GLASS_STYLE_ORDER: GlassStyleId[] = ["calibrated", "optical", "frost", "smoked", "lagoon", "blush"];

/** The style whose four values the settings match exactly (null once the user fine-tunes). */
export function activeGlassStyle(s: { theme: ThemeId; glassFrostLevel?: number; glassRefraction?: number; glassTint?: GlassTint }): GlassStyleId | null {
  const near = (a: number | undefined, b: number) => Math.abs((a ?? NaN) - b) < 0.005;
  return (
    GLASS_STYLE_ORDER.find((id) => {
      const g = GLASS_STYLES[id];
      return s.theme === g.theme && near(s.glassFrostLevel, g.glassFrostLevel) && near(s.glassRefraction, g.glassRefraction) && (s.glassTint ?? "clear") === g.glassTint;
    }) ?? null
  );
}

export const THEME_ORDER: ThemeId[] = [
  "liquid-glass", "matte-glass", "white", "beige",
  "obsidian", "cobalt", "purple", "teal", "frost", "rose", "orange", "cerulean", "black", "transparent",
];

export const APP_ICON_URL = "/orbit.png";

/** Solid colours used by the setup wizard and the dock's flat shader. */
export const MATTE_THEMES: ThemeId[] = ["beige", "obsidian", "cobalt", "purple", "teal", "frost", "rose", "orange", "cerulean", "black"];

/** The Start button's tile uses the dock colour with a diagonal highlight. */
export const ICON_TILE_BACKGROUND =
  "linear-gradient(to bottom right in oklab, oklab(from var(--lb-surface) calc(l + 0.039) a b), oklab(from var(--lb-surface) calc(l - 0.039) a b))";

/** Concentric with the capsule: inner = outer − padding − the pill's 1px border, never under 8px. */
export const concentric = (radius: number, padding: number): number => Math.max(8, radius - padding - 1);

export const SIZES: Record<SizePreset, SizeTokens> = {
  xs: { id: "xs", height: 30, padding: 2, padX: 5, gap: 3, unit: 66, radius: 15, cardRadius: concentric(15, 2), icon: 17, font: 11, small: 9, large: 14 },
  compact: { id: "compact", height: 36, padding: 3, padX: 6, gap: 4, unit: 76, radius: 18, cardRadius: concentric(18, 3), icon: 21, font: 12, small: 10, large: 15 },
  medium: { id: "medium", height: 42, padding: 4, padX: 8, gap: 5, unit: 88, radius: 21, cardRadius: concentric(21, 4), icon: 26, font: 13, small: 11, large: 17 },
  large: { id: "large", height: 52, padding: 5, padX: 10, gap: 6, unit: 102, radius: 22, cardRadius: concentric(22, 5), icon: 31, font: 14, small: 12, large: 19 },
};

export const SIZE_ORDER: SizePreset[] = ["xs", "compact", "medium", "large"];

export function spanWidth(span: "1x1" | "2x1" | "3x1", size: SizeTokens): number {
  const units = span === "1x1" ? 1 : span === "2x1" ? 2 : 3;
  return units * size.unit + (units - 1) * size.gap;
}

export function applyTheme(themeId: ThemeId, sizeId: SizePreset, accent: string): void {
  const theme = THEMES[themeId] ?? THEMES["liquid-glass"];
  const size = SIZES[sizeId] ?? SIZES.medium;
  const root = document.documentElement;
  const vars: Record<string, string> = {
    "--lb-surface": theme.surface,
    "--lb-border": theme.border,
    "--lb-card": theme.card,
    "--lb-card-border": theme.cardBorder,
    "--lb-card-hover": theme.cardHover,
    "--lb-text": theme.text,
    "--lb-muted": theme.muted,
    "--lb-faint": theme.faint,
    "--lb-track": theme.track,
    "--lb-backdrop": theme.backdrop,
    "--lb-menu": theme.menu,
    "--lb-shadow": theme.shadow,
    // « Contour » off: the theme shadow without its inset lips (those read as lines).
    "--lb-shadow-drop": theme.shadow.split(/,(?![^(]*\))/).filter((p) => !p.includes("inset")).join(",") || "none",
    "--lb-accent": accent,
    "--lb-height": `${size.height}px`,
    "--lb-padding": `${size.padding}px`,
    "--lb-padding-x": `${size.padX}px`,
    "--lb-gap": `${size.gap}px`,
    "--lb-unit": `${size.unit}px`,
    "--lb-radius": `${size.radius}px`,
    "--lb-card-radius": `${size.cardRadius}px`,
    "--lb-icon": `${size.icon}px`,
    "--lb-font": `${size.font}px`,
    "--lb-small": `${size.small}px`,
    "--lb-large": `${size.large}px`,
  };
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  root.dataset.theme = theme.id;
  root.dataset.scheme = theme.scheme;
  // Size-specific layouts that cannot follow the CSS variables alone (the media tile's single line at xs).
  root.dataset.size = size.id;
  root.style.colorScheme = theme.scheme;
}

// ---------------------------------------------------------------- liquid-glass optics

/** Everything the glass shader needs, derived from the theme and the « Clair ↔ Givré » slider. */
export interface FrostPreset {
  /** Dual-Kawase pyramid depth (each level doubles the blur radius). */
  levels: number;
  /** Kawase sample offset in half-texels. */
  offset: number;
  /** Sigma (in taps) of the separable Gaussian smoothing pass after the pyramid. */
  gauss: number;
  /** Veil opacity over the blurred desktop (the adaptive luminance adds to it). */
  tint: number;
  /** Veil colour, 0..1. */
  tintRgb: [number, number, number];
  /** Inward UV displacement at the very rim, CSS px. */
  refraction: number;
  /** How much of the sharp (barely blurred) desktop the curved rim shows, 0..1. */
  clarity: number;
  /** Specular rim / bevel / glint strength multiplier. */
  rim: number;
  /** Luminance-preserving saturation boost of the backdrop. */
  vibrancy: number;
  /** 1 = paint the whole capsule flat in the solid surface colour (Pure OLED Black, the app-icon themes): the bulge keeps its shape, no rim or haze. */
  pure?: number;
}

interface GlassOptics {
  tintRgb: [number, number, number];
  /** Slider range mapped onto the frost curve: the matte theme never gets fully clear. */
  frost: [number, number];
  rim: number;
  refraction: number;
  vibrancy: number;
}

const OPTICS: Partial<Record<ThemeId, GlassOptics>> = {
  "liquid-glass": { tintRgb: [16 / 255, 18 / 255, 24 / 255], frost: [0, 1], rim: 1, refraction: 1, vibrancy: 1.38 },
  "matte-glass": { tintRgb: [14 / 255, 15 / 255, 20 / 255], frost: [0.45, 1], rim: 0.55, refraction: 0.6, vibrancy: 1.12 },
};

/** Mirrors `DEFAULT_FROST_LEVEL` in storage/settings.rs: clear enough for the desktop to read through. */
export const DEFAULT_FROST_LEVEL = 0.2;

/**
 * `level` 0 = ultra-clear optical glass (light blur, strong edge refraction, low tint, bright rim),
 * ~0.2 = the default crystal-clear liquid glass, 1 = deep matte frost (heavy creamy diffusion, rich tint).
 * Blur and tint stay near zero over the clear quarter (tint 0.02–0.06) and low at the midpoint
 * (tint ~0.13, ~10px blur) so windows read through crisply; the frost only builds up past it.
 * Continuous: the blur radius grows exponentially and the pyramid depth is picked so the Kawase
 * offset stays in its artefact-free 1.5–3 half-texel band.
 */
export function frostPreset(themeId: ThemeId | undefined, level: number | undefined): FrostPreset {
  const o = OPTICS[themeId ?? "liquid-glass"] ?? (OPTICS["liquid-glass"] as GlassOptics);
  const l = Math.min(1, Math.max(0, typeof level === "number" && Number.isFinite(level) ? level : DEFAULT_FROST_LEVEL));
  const t = o.frost[0] + (o.frost[1] - o.frost[0]) * l;
  // ~60 % less diffusion over the clear half so desktop detail stays sharp, back to full at deep frost.
  const crisp = 0.4 + 0.6 * t ** 4;
  // 2 source px floor = one Kawase level at 0.5 px, the sharpest band: ~2.1 (clear) .. ~2.4 (default) .. 168 (deep)
  const radius = 2 + (0.3 + 164 * t ** 3.6) * crisp;
  const levels = Math.min(6, Math.max(2, Math.ceil(Math.log2(radius / 3))));
  return {
    levels,
    offset: radius / 2 ** levels,
    gauss: (1 + 5.5 * t ** 2.5) * crisp,
    tint: 0.008 + 0.06 * t + 0.447 * t ** 3, // thinner veil over the clear half, same deep-frost ceiling
    tintRgb: o.tintRgb,
    refraction: (40 - 18 * t) * o.refraction,
    clarity: 0.9 * (1 - t) ** 1.5,
    rim: (1.15 - 0.5 * t) * o.rim,
    vibrancy: o.vibrancy,
  };
}

/**
 * Adaptive diffusion over bright backdrops. `bright` 0..1 (from the eased luminance behind the pill):
 * clear glass over a white document or web page let the text behind it read through and compete with
 * the dock's own type, so the blur grows by up to ~5 source px there (a deeply frosted preset barely
 * changes). Dark and colourful wallpapers (bright = 0) keep the preset untouched. Same Kawase band rule
 * as `frostPreset`.
 */
export function brightDiffusion(f: FrostPreset, bright: number): FrostPreset {
  const b = Math.min(1, Math.max(0, bright));
  if (b === 0) return f;
  const radius = f.offset * 2 ** f.levels + 5 * b;
  const levels = Math.min(6, Math.max(2, Math.ceil(Math.log2(radius / 3))));
  return { ...f, levels, offset: radius / 2 ** levels, gauss: f.gauss + 0.6 * b };
}
