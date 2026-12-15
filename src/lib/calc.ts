// Command palette math: « 12*(3+4) », « 2^10 », « sqrt(2) », « 15% of 80 », and unit conversions
// « 5 km to mi », « 72 f en c », « 3 GB in MB ». A small recursive-descent parser (never eval), so typed
// text cannot run code. Returns null for anything that is not a complete expression.
// Self-check: node scripts/check-calc.mjs

const FUNCS: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  ln: Math.log,
  log: Math.log10,
  exp: Math.exp,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

/** Parses `src` completely; throws on anything unexpected. */
function parse(src: string): number {
  // « 1,5 » is a decimal comma when it is not a thousands group.
  const s = src.replace(/(\d),(\d)(?!\d{2})/g, "$1.$2").replace(/\s+/g, "").replace(/×/g, "*").replace(/÷/g, "/");
  let i = 0;
  const peek = () => s[i];
  const eat = (c: string) => (s[i] === c ? (i++, true) : false);

  const primary = (): number => {
    if (eat("(")) {
      const v = sum();
      if (!eat(")")) throw new Error(")");
      return v;
    }
    const num = /^\d+(\.\d+)?|^\.\d+/.exec(s.slice(i));
    if (num) {
      i += num[0].length;
      return Number(num[0]);
    }
    const word = /^[a-z]+/i.exec(s.slice(i));
    if (word) {
      const w = word[0].toLowerCase();
      i += word[0].length;
      if (Object.hasOwn(CONSTS, w)) return CONSTS[w];
      if (Object.hasOwn(FUNCS, w) && peek() === "(") return FUNCS[w](primary());
    }
    throw new Error("token");
  };
  const unary = (): number => (eat("-") ? -unary() : eat("+") ? unary() : postfix());
  const postfix = (): number => {
    let v = primary();
    while (eat("!")) {
      if (v < 0 || v > 170 || !Number.isInteger(v)) throw new Error("!");
      let f = 1;
      for (let k = 2; k <= v; k++) f *= k;
      v = f;
    }
    return v;
  };
  // Right-associative power.
  const power = (): number => {
    const base = unary();
    return eat("^") ? base ** power() : base;
  };
  const product = (): number => {
    let v = power();
    for (;;) {
      if (eat("*")) v *= power();
      else if (eat("/")) v /= power();
      else if (s[i] === "%" ) {
        i++;
        v /= 100;
      } else return v;
    }
  };
  const sum = (): number => {
    let v = product();
    for (;;) {
      if (eat("+")) v += product();
      else if (eat("-")) v -= product();
      else return v;
    }
  };
  const v = sum();
  if (i !== s.length) throw new Error("trailing");
  return v;
}

/** Unit -> [dimension, factor to the base unit]. Temperatures are handled apart. */
const UNITS: Record<string, [string, number]> = {
  mm: ["len", 0.001], cm: ["len", 0.01], m: ["len", 1], km: ["len", 1000], in: ["len", 0.0254], inch: ["len", 0.0254], ft: ["len", 0.3048], yd: ["len", 0.9144], mi: ["len", 1609.344],
  mg: ["mass", 0.001], g: ["mass", 1], kg: ["mass", 1000], t: ["mass", 1e6], oz: ["mass", 28.349523125], lb: ["mass", 453.59237], lbs: ["mass", 453.59237],
  ml: ["vol", 0.001], cl: ["vol", 0.01], l: ["vol", 1], gal: ["vol", 3.785411784],
  ms: ["time", 0.001], s: ["time", 1], sec: ["time", 1], min: ["time", 60], h: ["time", 3600], d: ["time", 86400], day: ["time", 86400], days: ["time", 86400], wk: ["time", 604800],
  b: ["data", 1], kb: ["data", 1e3], mb: ["data", 1e6], gb: ["data", 1e9], tb: ["data", 1e12], kib: ["data", 1024], mib: ["data", 1024 ** 2], gib: ["data", 1024 ** 3], tib: ["data", 1024 ** 4],
  "m/s": ["speed", 1], "km/h": ["speed", 1 / 3.6], kmh: ["speed", 1 / 3.6], mph: ["speed", 0.44704], kn: ["speed", 0.514444],
};
const TEMPS = new Set(["c", "f", "k", "°c", "°f"]);

function toKelvin(v: number, u: string): number {
  return u.endsWith("c") ? v + 273.15 : u.endsWith("f") ? (v - 32) * (5 / 9) + 273.15 : v;
}
function fromKelvin(k: number, u: string): number {
  return u.endsWith("c") ? k - 273.15 : u.endsWith("f") ? (k - 273.15) * (9 / 5) + 32 : k;
}

function convert(value: number, from: string, to: string): number | null {
  const [f, t] = [from.toLowerCase(), to.toLowerCase()];
  if (TEMPS.has(f) && TEMPS.has(t)) return fromKelvin(toKelvin(value, f), t);
  const a = UNITS[f];
  const b = UNITS[t];
  if (!a || !b || a[0] !== b[0]) return null;
  return (value * a[1]) / b[1];
}

/** Compact display: up to 10 significant digits, no float noise (0.1+0.2 -> 0.3). */
export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  const rounded = Number(v.toPrecision(10));
  return Math.abs(rounded) >= 1e15 || (rounded !== 0 && Math.abs(rounded) < 1e-6) ? rounded.toExponential(6) : String(rounded);
}

export interface CalcResult {
  /** What was understood, e.g. « 5 km → mi ». */
  expression: string;
  value: string;
}

export function evaluate(input: string): CalcResult | null {
  const q = input.trim();
  if (!q || q.length > 200) return null;
  // « 15% of 80 » / « 15 % de 80 »
  const pct = /^(-?[\d.,]+)\s*%\s*(of|de|von|di|del)\s+(.+)$/i.exec(q);
  if (pct) {
    try {
      const v = (parse(pct[1]) / 100) * parse(pct[3]);
      return { expression: q, value: formatNumber(v) };
    } catch {
      return null;
    }
  }
  const conv = /^(.+?)\s*([a-zµ°/]+)\s+(?:to|in|en|in|nach|a|em|->|=)\s+([a-z°/]+)$/i.exec(q);
  if (conv) {
    try {
      const n = parse(conv[1]);
      const out = convert(n, conv[2], conv[3]);
      if (out !== null) return { expression: `${formatNumber(n)} ${conv[2]} → ${conv[3]}`, value: `${formatNumber(out)} ${conv[3]}` };
    } catch {
      /* not a conversion */
    }
  }
  // A bare number is not a calculation (it is probably an app name like « 7zip »).
  if (/^[\d.,\s]+$/.test(q) || !/[\d)]/.test(q)) return null;
  try {
    const v = parse(q);
    return Number.isFinite(v) ? { expression: q, value: formatNumber(v) } : null;
  } catch {
    return null;
  }
}
