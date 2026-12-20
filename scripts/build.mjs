import { build } from "esbuild";
import { cpSync, mkdirSync } from "node:fs";

mkdirSync("dist", { recursive: true });
const common = { bundle: true, sourcemap: true, logLevel: "warning", target: "es2022" };
await Promise.all([
  build({ ...common, entryPoints: ["src/main/main.ts"], outfile: "dist/main.js", platform: "node", format: "cjs", external: ["electron"] }),
  build({ ...common, entryPoints: ["src/main/unreal-worker.ts"], outfile: "dist/unreal-worker.js", platform: "node", format: "cjs" }),
  build({ ...common, entryPoints: ["src/preload/preload.ts"], outfile: "dist/preload.js", platform: "node", format: "cjs", external: ["electron"] }),
  build({ ...common, entryPoints: ["src/renderer/index.ts"], outfile: "dist/renderer.js", platform: "browser", format: "iife" }),
]);
cpSync("src/renderer/index.html", "dist/index.html");
cpSync("src/renderer/styles.css", "dist/styles.css");
cpSync("build/icon.png", "dist/icon.png"); // window and taskbar icon
console.log("built dist/");
