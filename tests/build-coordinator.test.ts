import { describe, expect, it } from "vitest";
import { BuildCoordinator } from "../src/main/build-coordinator";

/** A build that waits until the test releases it; records the snapshot it saw. */
function harness(opts: { autoRebuild?: boolean; initiallyPending?: boolean } = {}) {
  let songs = ["a"];
  const builds: string[][] = [];
  const releases: Array<() => void> = [];
  const settled: boolean[] = [];
  const c = new BuildCoordinator(
    async () => {
      const snapshot = [...songs];
      await new Promise<void>((r) => releases.push(r));
      builds.push(snapshot);
      return snapshot;
    },
    { onSettled: (fresh) => settled.push(fresh), rebuildAfterStale: () => !!opts.autoRebuild },
    opts.initiallyPending,
  );
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const releaseNext = async () => { await tick(); releases.shift()?.(); await tick(); await tick(); };
  return { c, builds, settled, releaseNext, change: (next: string[]) => { songs = next; c.markChanged(); } };
}

describe("build coordinator (changes during a build, PR #2 review)", () => {
  it("a build with no changes while it runs is fresh", async () => {
    const h = harness({ initiallyPending: true });
    expect(h.c.isFresh).toBe(false);
    const p = h.c.run();
    await h.releaseNext();
    expect(await p).toEqual(["a"]);
    expect(h.settled).toEqual([true]);
    expect(h.c.isFresh).toBe(true);
  });

  it("a song change during a build keeps the pak pending", async () => {
    const h = harness();
    const p = h.c.run();
    h.change(["a", "b"]); // installed while the build runs on the old snapshot
    expect(h.c.run()).toBe(p); // requesting a build returns the running one
    await h.releaseNext();
    expect(await p).toEqual(["a"]);
    expect(h.settled).toEqual([false]);
    expect(h.c.isFresh).toBe(false);
  });

  it("install builds again until the pak includes the change", async () => {
    const h = harness();
    void h.c.run();
    h.change(["a", "b"]);
    const install = h.c.runUntilFresh();
    await h.releaseNext(); // stale build finishes
    await h.releaseNext(); // the follow-up build sees the new song
    expect(await install).toEqual(["a", "b"]);
    expect(h.builds).toEqual([["a"], ["a", "b"]]);
    expect(h.c.isFresh).toBe(true);
  });

  it("automatic rebuild starts again after a stale build", async () => {
    const h = harness({ autoRebuild: true });
    void h.c.run();
    h.change(["b"]);
    await h.releaseNext();
    expect(h.c.isRunning).toBe(true); // follow-up started by itself
    await h.releaseNext();
    expect(h.builds).toEqual([["a"], ["b"]]);
    expect(h.settled).toEqual([false, true]);
    expect(h.c.isFresh).toBe(true);
  });

  it("without automatic rebuild a stale build just stays pending", async () => {
    const h = harness({ autoRebuild: false });
    void h.c.run();
    h.change(["b"]);
    await h.releaseNext();
    expect(h.c.isRunning).toBe(false);
    expect(h.c.isFresh).toBe(false);
  });

  it("a failed build leaves the pak pending", async () => {
    const c = new BuildCoordinator(async () => { throw new Error("ffmpeg missing"); }, {}, true);
    await expect(c.run()).rejects.toThrow("ffmpeg missing");
    expect(c.isFresh).toBe(false);
    expect(c.isRunning).toBe(false);
  });

  it("gives up if songs keep changing during every build", async () => {
    let n = 0;
    const c: BuildCoordinator<number> = new BuildCoordinator(async () => { c.markChanged(); return ++n; });
    await expect(c.runUntilFresh(3)).rejects.toThrow(/kept changing/);
    expect(n).toBe(3);
  });
});
