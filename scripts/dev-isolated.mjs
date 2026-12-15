// `npm run dev:isolated`: `tauri dev` with its own %APPDATA% (.dev-data/), so a dev run never opens the real
// orbit.db. Needed when launched from a sandboxed shell (MSIX): its per-file copy-on-write of
// %APPDATA% paired a db with a WAL from another moment and corrupted the database (2026-12-02).
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const appData = fileURLToPath(new URL("../.dev-data/", import.meta.url));
mkdirSync(appData, { recursive: true });
console.log(`[dev-isolated] APPDATA=${appData}`);
const child = spawn("npx", ["tauri", "dev", ...process.argv.slice(2)], {
  stdio: "inherit",
  shell: true,
  env: { ...process.env, APPDATA: appData },
});
child.on("exit", (code) => process.exit(code ?? 1));
