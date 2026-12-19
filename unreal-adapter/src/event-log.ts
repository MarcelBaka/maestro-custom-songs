/** Append-only JSON-lines log for the game integration, rotated at 1 MB. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

export interface LogEntry {
  at: string;
  level: "info" | "warn" | "error";
  event: string;
  detail?: unknown;
}

export class EventLog {
  constructor(readonly file: string, private readonly maxBytes = 1024 * 1024) {}

  write(level: LogEntry["level"], event: string, detail?: unknown): void {
    mkdirSync(dirname(this.file), { recursive: true });
    if (existsSync(this.file) && statSync(this.file).size > this.maxBytes) renameSync(this.file, `${this.file}.1`);
    const entry: LogEntry = { at: new Date().toISOString(), level, event, ...(detail === undefined ? {} : { detail }) };
    appendFileSync(this.file, JSON.stringify(entry) + "\n", "utf8");
  }

  info(event: string, detail?: unknown) { this.write("info", event, detail); }
  warn(event: string, detail?: unknown) { this.write("warn", event, detail); }
  error(event: string, detail?: unknown) { this.write("error", event, detail); }

  tail(lines = 200): LogEntry[] {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, "utf8").trim().split("\n").filter(Boolean).slice(-lines).map((l) => {
      try { return JSON.parse(l) as LogEntry; } catch { return { at: "", level: "warn", event: "unparsable log line", detail: l } as LogEntry; }
    });
  }
}
