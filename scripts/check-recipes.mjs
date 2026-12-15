// Self-check for src/lib/recipes.ts (Node >= 23 strips the TypeScript types): node scripts/check-recipes.mjs
import assert from "node:assert/strict";
import { STARTER_RECIPES, applyRecipeSettings, parseRecipe, recipeFrom } from "../src/lib/recipes.ts";
import { uniqueDockControls } from "../src/lib/dockLayout.ts";

const SIZES = { apps: ["auto"], clock: ["1x1", "2x1"], search: ["2x1", "3x1"], cpu: ["1x1", "2x1", "3x1"] };
const sizesOf = (id) => (Object.hasOwn(SIZES, id) ? SIZES[id] : undefined);
const code = (fn) => {
  try {
    fn();
    return "ok";
  } catch (e) {
    return e.message;
  }
};

// A valid file round-trips; bad values are dropped, not trusted.
const good = parseRecipe(
  JSON.stringify({
    format: "orbit-recipe",
    version: 1,
    name: "  Mine\u0007 ",
    settings: { theme: "obsidian", size: "huge", glassFrostLevel: 3, glassBulge: true, accent: "#f00", monitor: "\\\\.\\DISPLAY9", __proto__: { theme: "x" } },
    layout: [{ widgetId: "apps", span: "auto" }, { widgetId: "apps", span: "auto" }, { widgetId: "clock", span: "9x9" }, { widgetId: "evil", span: "1x1" }, { widgetId: "constructor" }, null, "x"],
  }),
  sizesOf,
);
assert.equal(good.name, "Mine");
assert.deepEqual(good.settings, { theme: "obsidian", glassBulge: true });
assert.deepEqual(good.layout, [{ widgetId: "apps", span: "auto" }, { widgetId: "clock", span: "1x1" }]);

// Keep the first explicitly placed control, even if duplicates have other IDs/sizes.
const placed = (widgetId, instanceId, span = "2x1") => ({ widgetId, instanceId, span });
const old = [placed("search", "search-default"), placed("apps", "a"), placed("search", "first", "1x1"),
  placed("apps", "b"), placed("search", "second"), placed("note", "n1"), placed("note", "n2")];
assert.deepEqual(uniqueDockControls(old), [old[1], old[2], old[5], old[6]]);
assert.deepEqual(uniqueDockControls([old[0]]), []);
assert.deepEqual(uniqueDockControls([]), []);
assert.deepEqual(uniqueDockControls([placed("search", "search-default", "3x1")]), [placed("search", "search-default", "3x1")]);
const duplicates = parseRecipe(JSON.stringify({ format: "orbit-recipe", version: 1, layout: old }), sizesOf);
assert.deepEqual(duplicates.layout, [{ widgetId: "search", span: "2x1" }, { widgetId: "apps", span: "auto" }]);

assert.equal(code(() => parseRecipe("{", sizesOf)), "json");
assert.equal(code(() => parseRecipe("[]", sizesOf)), "format");
assert.equal(code(() => parseRecipe(JSON.stringify({ format: "other", version: 1 }), sizesOf)), "format");
assert.equal(code(() => parseRecipe(JSON.stringify({ format: "orbit-recipe", version: 2 }), sizesOf)), "version");
assert.equal(code(() => parseRecipe(JSON.stringify({ format: "orbit-recipe", version: 1, layout: [{ widgetId: "nope" }] }), sizesOf)), "empty");
assert.equal(code(() => parseRecipe("x".repeat(300 * 1024), sizesOf)), "size");

// Export keeps only the appearance whitelist; apply keeps everything else.
const current = { theme: "white", size: "medium", position: "bottom", monitor: "\\\\.\\DISPLAY2", glassFrostLevel: 0.2, language: "fr" };
const out = recipeFrom("x", "", current, [{ instanceId: "a", widgetId: "clock", span: "1x1" }]);
assert.deepEqual(out.settings, { theme: "white", size: "medium", position: "bottom", glassFrostLevel: 0.2 });
assert.deepEqual(out.layout, [{ widgetId: "clock", span: "1x1" }]);
const applied = applyRecipeSettings(current, good);
assert.equal(applied.theme, "obsidian");
assert.equal(applied.monitor, "\\\\.\\DISPLAY2");
assert.equal(applied.language, "fr");

// Starters are valid recipes themselves.
for (const r of STARTER_RECIPES) {
  const again = parseRecipe(JSON.stringify(r), (id) => ["auto", "1x1", "2x1", "3x1"].includes(id) ? undefined : ["auto", "1x1", "2x1", "3x1"]);
  assert.equal(again.layout.length, r.layout.length, r.id);
  assert.deepEqual(again.settings, r.settings, r.id);
}
console.log("recipes: ok");
