/**
 * Child process for the cross-process lock test. Usage:
 *   node --import tsx tests/workers/lockWorker.ts <songsRoot> <logFile> <iterations> <holdMs>
 * Inside the critical section it creates `occupant` exclusively; if that fails, two processes overlapped.
 */
import { appendFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withSongsLock } from "../../src/core/manager/lock";

const [root, log, iterations, holdMs] = process.argv.slice(2) as [string, string, string, string];

async function main() {
  for (let i = 0; i < Number(iterations); i++) {
    await withSongsLock(root, async () => {
      const occupant = join(root, "occupant");
      try {
        writeFileSync(occupant, String(process.pid), { flag: "wx" });
      } catch {
        appendFileSync(log, `OVERLAP ${process.pid}\n`);
        return;
      }
      appendFileSync(log, `enter ${process.pid}\n`);
      await new Promise((r) => setTimeout(r, Number(holdMs)));
      appendFileSync(log, `exit ${process.pid}\n`);
      unlinkSync(occupant);
    }, { timeoutMs: 60_000 });
  }
}

main().catch((e) => {
  appendFileSync(log, `ERROR ${process.pid} ${String(e)}\n`);
  process.exitCode = 1;
});
