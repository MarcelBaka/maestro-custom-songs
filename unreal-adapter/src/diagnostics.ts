/**
 * One-file diagnostic bundle for a VR test session: game fingerprint and compatibility, mod state and
 * conflicts, our receipt, backups, last build report, our log, and whatever the game itself left in
 * %LOCALAPPDATA%\Maestro\Saved (log tails and crash folder names). Stays on the user's machine.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { GameInstaller } from "./game-installer";

export interface DiagnosticsBundle {
  createdAt: string;
  platform: string;
  node: string;
  ffmpeg: string | null;
  status: unknown;
  modsFolder: Array<{ name: string; size: number }>;
  lastBuildReport: unknown;
  log: unknown[];
  gameSaved: { logs: Array<{ name: string; size: number; tail?: string[] }>; crashes: string[] } | null;
}

function ffmpegVersion(ffmpeg: string): string | null {
  try {
    return execFileSync(ffmpeg, ["-version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n")[0]!.trim();
  } catch {
    return null;
  }
}

export async function collectDiagnostics(installer: GameInstaller, opts: { lastBuildReportFile?: string; ffmpeg?: string; gameSavedDir?: string | null } = {}): Promise<DiagnosticsBundle> {
  const status = await installer.status();
  const modsFolder = existsSync(installer.modsDir) ? readdirSync(installer.modsDir).map((name) => ({ name, size: statSync(join(installer.modsDir, name)).size })) : [];
  let lastBuildReport: unknown = null;
  if (opts.lastBuildReportFile && existsSync(opts.lastBuildReportFile)) {
    try { lastBuildReport = JSON.parse(readFileSync(opts.lastBuildReportFile, "utf8")); } catch { lastBuildReport = "unreadable"; }
  }
  const savedDir = opts.gameSavedDir === undefined ? (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Maestro", "Saved") : null) : opts.gameSavedDir;
  let gameSaved: DiagnosticsBundle["gameSaved"] = null;
  if (savedDir && existsSync(savedDir)) {
    const logsDir = join(savedDir, "Logs");
    const logs = existsSync(logsDir)
      ? readdirSync(logsDir).filter((n) => n.endsWith(".log")).map((name) => {
          const p = join(logsDir, name);
          const size = statSync(p).size;
          const tail = size < 20 * 1024 * 1024 ? readFileSync(p, "utf8").split(/\r?\n/).slice(-300) : undefined;
          return { name, size, tail };
        })
      : [];
    const crashesDir = join(savedDir, "Crashes");
    gameSaved = { logs, crashes: existsSync(crashesDir) ? readdirSync(crashesDir) : [] };
  }
  return {
    createdAt: new Date().toISOString(),
    platform: `${process.platform} ${process.arch}`,
    node: process.version,
    ffmpeg: ffmpegVersion(opts.ffmpeg ?? "ffmpeg"),
    status,
    modsFolder,
    lastBuildReport,
    log: installer.log.tail(500),
    gameSaved,
  };
}
