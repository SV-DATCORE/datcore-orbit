// Self-check for the liquid-glass math (Node >= 23 strips the TypeScript types): node scripts/check-glass.mjs
import assert from "node:assert/strict";
import { MAG_PEAK, magnifyScale, maxIconScale, springStep } from "../src/lib/magnify.ts";
import { SIZES, brightDiffusion, frostPreset } from "../src/engine/ThemeEngine.ts";

// Magnification profile: 1.34x hovered, 0.84x / 0.92x neighbours, 1x beyond.
assert.equal(MAG_PEAK, 1.34);
assert.equal(magnifyScale(0), 1.34);
assert.equal(magnifyScale(1), 0.84);
assert.equal(magnifyScale(2), 0.92);
assert.equal(magnifyScale(3), 1);
// A grown icon never leaves the capsule (+ bulge): 30px icon centred in a 58px pill, 8.5px bulge.
assert.ok(maxIconScale(29, 15, 0, 58, "bottom", 8.5, 4) <= MAG_PEAK);
assert.ok(maxIconScale(23, 18, 0, 46, "bottom", 0, 4) * 18 <= 23 - 1.5);

// Critically damped spring: reaches the target without overshoot, at any frame time.
for (const dt of [1 / 120, 1 / 60, 0.05]) {
  let [x, v] = [0, 0];
  let max = 0;
  for (let i = 0; i < Math.ceil(1 / dt); i++) {
    [x, v] = springStep(x, v, 100, 45, dt);
    max = Math.max(max, x);
  }
  assert.ok(max <= 100 + 1e-9, `overshoot at dt=${dt}: ${max}`);
  assert.ok(Math.abs(x - 100) < 0.01 && Math.abs(v) < 0.5, `settles at dt=${dt}: x=${x} v=${v}`);
}
// Moving right gives a positive velocity (the droplet leans with the motion).
assert.ok(springStep(0, 0, 50, 45, 1 / 60)[1] > 0);

// « Clair ↔ Givré »: blur and tint rise and refraction / clarity / rim fall monotonically.
const radius = (p) => p.offset * 2 ** p.levels;
let prev = frostPreset("liquid-glass", 0);
assert.ok(radius(prev) >= 2 && radius(prev) <= 2.5 && prev.tint <= 0.02 && prev.vibrancy === 1.38);
for (let i = 1; i <= 20; i++) {
  const p = frostPreset("liquid-glass", i / 20);
  assert.ok(radius(p) > radius(prev) && p.tint > prev.tint, `frost rises at ${i / 20}`);
  assert.ok(p.refraction < prev.refraction && p.clarity <= prev.clarity && p.rim < prev.rim, `optics fall at ${i / 20}`);
  assert.ok(p.levels >= 2 && p.levels <= 6 && p.offset >= 0.5 && p.offset <= 3.01, `kawase band at ${i / 20}: ${p.levels}/${p.offset}`);
  prev = p;
}
assert.ok(radius(prev) > 160 && prev.tint > 0.5);
// The matte theme is never fully clear; out-of-range / missing levels are clamped to sane values.
assert.ok(frostPreset("matte-glass", 0).tint > frostPreset("liquid-glass", 0.4).tint);
assert.deepEqual(frostPreset("liquid-glass", 7), frostPreset("liquid-glass", 1));
assert.deepEqual(frostPreset(undefined, Number.NaN), frostPreset("liquid-glass", 0.2));
// The default is crystal clear: barely any blur and a thin veil.
assert.ok(radius(frostPreset("liquid-glass", 0.2)) < 6 && frostPreset("liquid-glass", 0.2).tint < 0.05);
// Clear quarter: near-crystal; midpoint: low tint and ~45% less blur than v0.4.1 (31.7px).
assert.ok(frostPreset("liquid-glass", 0.25).tint <= 0.06 && radius(frostPreset("liquid-glass", 0.25)) < 6);
const mid = frostPreset("liquid-glass", 0.5);
assert.ok(mid.tint >= 0.08 && mid.tint <= 0.14 && radius(mid) < 31.7 * 0.6, JSON.stringify(mid));

// Concentric cards: outer radius - padding - the 1px border (xs, small, medium, large).
assert.deepEqual(Object.values(SIZES).map((s) => s.height), [30, 36, 42, 52]);
for (const s of Object.values(SIZES)) {
  const inner = s.height - 2 * (s.padding + 1);
  assert.equal(s.cardRadius, s.radius - s.padding - 1);
  assert.ok(s.icon <= inner - 6, `${s.id} needs clearance around the icon`);
  assert.ok(s.icon + 9 >= 24, `${s.id} needs a usable target`);
}

// Adaptive diffusion over bright backdrops: untouched over dark ones, blur grows with brightness,
// stays in the Kawase band, and only blur changes (tint, rim and refraction are the preset's).
for (const level of [0, 0.2, 0.5, 1]) {
  const base = frostPreset("liquid-glass", level);
  assert.deepEqual(brightDiffusion(base, 0), base);
  let prevR = radius(base);
  for (let b = 0.1; b <= 1.0001; b += 0.1) {
    const f = brightDiffusion(base, b);
    assert.ok(radius(f) > prevR && f.levels <= 6 && f.offset >= 0.5 && f.offset <= 3.01, `diffusion at level ${level}, bright ${b}`);
    assert.ok(f.tint === base.tint && f.rim === base.rim && f.refraction === base.refraction);
    prevR = radius(f);
  }
}
// The default glass over a white page gets a light frost (~5 px more blur): text behind softens, the glass stays clear.
assert.ok(radius(brightDiffusion(frostPreset("liquid-glass", 0.2), 1)) > 6 && radius(brightDiffusion(frostPreset("liquid-glass", 0.2), 1)) < 9);

console.log("check-glass: ok");
