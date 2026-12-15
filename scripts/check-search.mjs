// Self-check for src/lib/smartSearch.ts (Node >= 23 strips the TypeScript types): node scripts/check-search.mjs
import assert from "node:assert/strict";
import { searchScore, smartFilter } from "../src/lib/smartSearch.ts";

const autoHide = ["Masquer automatiquement le dock", "Le dock glisse hors de l'écran"];
// Synonyms, word order, filler words, accents.
assert.ok(searchScore("cacher la barre", autoHide) > 0);
assert.ok(searchScore("je veux que la barre disparaisse", autoHide) > 0);
assert.ok(searchScore("hide dock", autoHide) > 0);
assert.ok(searchScore("DOCK masquer", autoHide) > 0);
// One typo on a short word, two on a long one.
assert.ok(searchScore("masqer", autoHide) > 0);
assert.ok(searchScore("automatiqement", autoHide) > 0);
// Every meaningful word must match.
assert.equal(searchScore("cacher météo", autoHide), 0);
assert.equal(searchScore("", autoHide), 0);
assert.equal(searchScore("le la de", autoHide), 0);

// Best match first.
const items = [["Couleur d'accent"], ["Teinte du verre"], ["Masquer automatiquement le dock"]];
assert.deepEqual(smartFilter(items, "teinte", (x) => x), [["Teinte du verre"], ["Couleur d'accent"]]);
assert.deepEqual(smartFilter(items, "clé usb", (x) => x), []);

console.log("smartSearch ok");

// A word in two groups counts for both.
assert.ok(searchScore("clé", ["Éjecter USB"]) > 0);
assert.ok(searchScore("clé", ["Clé API"]) > 0);
console.log("smartSearch shared words ok");
