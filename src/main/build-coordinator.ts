/**
 * Coordinates pak builds with song changes (PR #2 review): a build takes a snapshot of the songs when it
 * starts, so a change made while it runs must keep the pak marked as pending instead of being cleared when
 * that build finishes. Every change bumps a generation; a build is fresh only if no change happened since it
 * started. Free of Electron so the race is unit-tested.
 */
export class BuildCoordinator<R> {
  private generation = 0;
  /** Generation the last finished build started from; -1 = no fresh build yet. */
  private builtGeneration: number;
  private running: Promise<R> | null = null;

  constructor(
    private readonly build: () => Promise<R>,
    private readonly hooks: {
      /** Called when a build finishes; fresh = no song change happened while it ran. */
      onSettled?: (fresh: boolean) => void;
      /** Asked after a stale build: start another one now? (automatic rebuild). */
      rebuildAfterStale?: () => boolean;
      onError?: (e: unknown) => void;
    } = {},
    /** Whether the stored state says a rebuild is needed (settings.buildPending) when the app starts. */
    initiallyPending = false,
  ) {
    this.builtGeneration = initiallyPending ? -1 : 0;
  }

  /** Songs, enabled songs or build options changed: the current pak no longer matches. */
  markChanged(): void {
    this.generation++;
  }

  get isRunning(): boolean {
    return this.running !== null;
  }

  /** True when the last finished build started after the last change. */
  get isFresh(): boolean {
    return this.builtGeneration === this.generation;
  }

  /** Starts a build, or returns the one already running. */
  run(): Promise<R> {
    if (this.running) return this.running;
    const started = this.generation;
    this.running = (async () => {
      try {
        const r = await this.build();
        this.builtGeneration = Math.max(this.builtGeneration, started);
        this.hooks.onSettled?.(started === this.generation);
        return r;
      } finally {
        this.running = null;
        if (started !== this.generation && this.hooks.rebuildAfterStale?.()) {
          this.run().catch((e) => this.hooks.onError?.(e));
        }
      }
    })();
    return this.running;
  }

  /**
   * Builds until the result reflects every change made so far (used before installing). A build already
   * running from an older snapshot is awaited and then followed by a new one.
   */
  async runUntilFresh(maxBuilds = 3): Promise<R> {
    let r: R | undefined;
    for (let i = 0; i < maxBuilds; i++) {
      r = await this.run();
      if (this.isFresh && !this.running) return r;
    }
    throw new Error("songs kept changing while the pak was being built — try again");
  }
}
