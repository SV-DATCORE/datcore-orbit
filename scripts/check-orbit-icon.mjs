// Keep the default Start button, browser and Windows assets in sync.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APP_ICON_URL, MATTE_THEMES, THEMES } from "../src/engine/ThemeEngine.ts";

const read = (name) => readFileSync(new URL("../" + name, import.meta.url));
const logo = read("public" + APP_ICON_URL);
assert.deepEqual(logo, read("design/logo/orbit-fluent/orbit.png"));
assert.ok(read("index.html").toString().includes(`href="${APP_ICON_URL}"`));
for (const theme of MATTE_THEMES) assert.equal(THEMES[theme]?.id, theme);

for (const [file, size] of [["32x32", 32], ["128x128", 128], ["128x128@2x", 256], ["icon", 512]]) {
  const png = read(`src-tauri/icons/${file}.png`);
  assert.equal(png.toString("ascii", 12, 16), "IHDR", file);
  assert.equal(png.readUInt32BE(16), size, file);
  assert.equal(png.readUInt32BE(20), size, file);
}

const ico = read("src-tauri/icons/icon.ico");
assert.deepEqual(ico, read("design/logo/orbit-fluent/orbit.ico"));
assert.equal(ico.readUInt16LE(2), 1);
const sizes = new Set();
for (let i = 0; i < ico.readUInt16LE(4); i++) {
  const entry = 6 + 16 * i;
  assert.equal(ico[entry], ico[entry + 1]);
  assert.ok(ico.readUInt32LE(entry + 12) + ico.readUInt32LE(entry + 8) <= ico.length);
  sizes.add(ico[entry] || 256);
}
for (const size of [16, 24, 32, 48, 64, 256]) assert.ok(sizes.has(size), `missing ${size}px ICO entry`);
console.log("Orbit Start button, favicon and native icon sizes OK");
