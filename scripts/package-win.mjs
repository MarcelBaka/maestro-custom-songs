// Builds a standalone Windows app in release/Maestro Custom Songs/ without extra dependencies:
// the Electron runtime from node_modules, electron.exe renamed, and the bundled app in resources/app
// (Electron's documented manual distribution layout). Run: npm run package
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (process.platform !== "win32") throw new Error("package-win builds the Windows app; run it on Windows");

const PRODUCT = "Maestro Custom Songs";
const root = process.cwd();
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const runtime = join(root, "node_modules", "electron", "dist");
if (!existsSync(join(runtime, "electron.exe"))) {
  // Electron 45 no longer downloads its runtime during npm install, only on first use: fetch it now with
  // Electron's own installer (same version and checksums as package-lock.json)
  const installer = join(root, "node_modules", "electron", "install.js");
  if (!existsSync(installer)) throw new Error("the electron package is missing — run npm install first");
  console.log("Electron runtime not downloaded yet — fetching it with node_modules/electron/install.js…");
  try {
    execFileSync(process.execPath, [installer], { stdio: "inherit", env: { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: "" } });
  } catch {
    throw new Error("could not download the Electron runtime (no internet?). Run `npx install-electron` and try again");
  }
  if (!existsSync(join(runtime, "electron.exe"))) throw new Error("the Electron runtime is still missing after the download — delete node_modules/electron, run npm install, then npx install-electron");
}

execFileSync(process.execPath, [join(root, "scripts", "build.mjs")], { stdio: "inherit" });

const outDir = join(root, "release", PRODUCT);
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
cpSync(runtime, outDir, { recursive: true });
rmSync(join(outDir, "resources", "default_app.asar"), { force: true });
renameSync(join(outDir, "electron.exe"), join(outDir, `${PRODUCT}.exe`));

const appDir = join(outDir, "resources", "app");
mkdirSync(appDir, { recursive: true });
// main, worker, preload and renderer are bundled by esbuild (ajv, fflate and the JSON schemas included)
cpSync(join(root, "dist"), join(appDir, "dist"), { recursive: true, filter: (src) => !src.endsWith(".map") });
// same "name" as in development, so the app keeps using %APPDATA%\maestro-custom-songs (settings, receipts, backups)
writeFileSync(
  join(appDir, "package.json"),
  JSON.stringify({ name: pkg.name, productName: PRODUCT, version: pkg.version, description: pkg.description, main: "dist/main.js" }, null, 2),
);
console.log(`packaged: ${join(outDir, `${PRODUCT}.exe`)}`);
