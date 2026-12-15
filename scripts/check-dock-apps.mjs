// Self-check for src/lib/dockApps.ts (Node >= 23 strips the TypeScript types): node scripts/check-dock-apps.mjs
import assert from "node:assert/strict";
import { exeKey, moveId, orderApps, sameAppList, stepVolume } from "../src/lib/dockApps.ts";

// Repeated scans return new objects. A change to any displayed or launch field must still refresh the bar.
const group = {
  id: "mail", name: "Mail", exePath: null, iconKey: "mail.ico", pinnedPath: null, launchPath: "Mail",
  isActive: true, windows: [
    { hwnd: 7, title: "Inbox", isMinimized: false, isActive: true },
    { hwnd: 8, title: "Draft", isMinimized: true, isActive: false },
  ],
};
const scan = [group, { ...group, id: "browser", windows: [] }];
assert(sameAppList(scan, structuredClone(scan)));
assert(!sameAppList(scan, [...scan].reverse()));
assert(!sameAppList(scan, [group]));
assert(!sameAppList(scan, [{ ...group, windows: [...group.windows].reverse() }, scan[1]]));
for (const part of [app => app, app => app.windows[1]]) {
  for (const key of Object.keys(part(group))) {
    const changed = structuredClone(scan);
    const item = part(changed[0]);
    item[key] = key === "windows" ? [] : typeof item[key] === "boolean" ? !item[key] : typeof item[key] === "number" ? 10 : "new";
    assert(!sameAppList(scan, changed), key);
  }
}

// Volume step: wheel up = louder, clamped to 0..100, only 1 / 2 / 5.
assert.equal(stepVolume(40, -100, 5), 45);
assert.equal(stepVolume(40, 100, 2), 38);
assert.equal(stepVolume(98, -100, 5), 100);
assert.equal(stepVolume(1, 100, 5), 0);
assert.equal(stepVolume(0, 100, 1), 0);
assert.equal(stepVolume(100, -100, 1), 100);
assert.equal(stepVolume(50, 0, 5), 50);
assert.equal(stepVolume(50, -1, 7), 55); // unknown step -> 5
assert.equal(stepVolume(44.6, -1, 1), 46);

assert.equal(exeKey("C:\\Apps\\Spotify.exe"), "spotify");
assert.equal(exeKey("Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic"), "microsoft.zunemusic");

// Order: saved ids first, the rest keep the backend order; max keeps the first N.
const apps = ["a", "b", "c", "d"].map((id) => ({ id }));
const ids = (list) => list.map((x) => x.id).join("");
assert.equal(ids(orderApps(apps, [])), "abcd");
assert.equal(ids(orderApps(apps, ["c", "a"])), "cabd");
assert.equal(ids(orderApps(apps, ["gone", "d"])), "dabc");
assert.equal(ids(orderApps(apps, ["c", "a"], 2)), "ca");
assert.equal(ids(orderApps(apps, [], 10)), "abcd");

// Orbit used to identify Store windows by executable. Retain their saved positions
// when upgrading to the package identity, even when the case differs.
const packaged = { id: "shell:AppsFolder\\Example_123!App", exePath: "C:\\Apps\\Example.exe" };
assert.equal(orderApps([apps[0], packaged], ["c:\\apps\\example.exe"])[0], packaged);
assert.equal(orderApps([apps[0], packaged], ["SHELL:APPSFOLDER\\EXAMPLE_123!APP"])[0], packaged);
const sibling = { ...packaged, id: "shell:AppsFolder\\Example_123!Editor" };
assert.equal(orderApps([apps[0], packaged, sibling], [packaged.exePath])[0], apps[0]);
assert.equal(orderApps([apps[0], packaged], [packaged.exePath, "a", packaged.id])[0], apps[0]);

assert.deepEqual(moveId(["a", "b", "c", "d"], 0, 2), ["b", "c", "a", "d"]);
assert.deepEqual(moveId(["a", "b", "c", "d"], 3, 0), ["d", "a", "b", "c"]);
assert.deepEqual(moveId(["a", "b"], 1, 9), ["a", "b"]);

console.log("dock apps: ok");
