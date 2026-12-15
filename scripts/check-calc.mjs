// Self-check for src/lib/calc.ts (Node >= 23 strips the TypeScript types): node scripts/check-calc.mjs
import assert from "node:assert/strict";
import { evaluate, formatNumber } from "../src/lib/calc.ts";

const v = (q) => evaluate(q)?.value ?? null;

assert.equal(v("12*(3+4)"), "84");
assert.equal(v("2^10"), "1024");
assert.equal(v("2^3^2"), "512");
assert.equal(v("-3 + 5"), "2");
assert.equal(v("0.1+0.2"), "0.3");
assert.equal(v("1,5*2"), "3");
assert.equal(v("sqrt(16) + abs(-2)"), "6");
assert.equal(v("5!"), "120");
assert.equal(v("50%"), "0.5");
assert.equal(v("15% of 80"), "12");
assert.equal(v("10 / 4"), "2.5");
assert.equal(v("5 km to mi"), "3.106855961 mi");
assert.equal(v("100 c to f"), "212 f");
assert.equal(v("32 F en C"), "0 C");
assert.equal(v("1 GiB in MB"), "1073.741824 MB");
assert.equal(v("90 km/h to m/s"), "25 m/s");
// Not calculations: app names, bare numbers, code, unknown or mixed units.
assert.equal(v("7zip"), null);
assert.equal(v("42"), null);
assert.equal(v("chrome"), null);
assert.equal(v("alert(1)"), null);
assert.equal(v("constructor"), null);
assert.equal(v("constructor(1)"), null);
assert.equal(v("toString(2)+1"), null);
assert.equal(v("5 kg to km"), null);
assert.equal(v("2 +"), null);
assert.equal(formatNumber(1e20), "1.000000e+20");
console.log("calc: ok");
