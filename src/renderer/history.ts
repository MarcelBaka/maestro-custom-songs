/** Snapshot-based undo/redo (projects are small JSON documents). */
export class History<T> {
  private past: string[] = [];
  private future: string[] = [];
  constructor(private readonly limit = 300) {}

  record(state: T): void {
    this.past.push(JSON.stringify(state));
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  undo(current: T): T | undefined {
    const prev = this.past.pop();
    if (prev === undefined) return undefined;
    this.future.push(JSON.stringify(current));
    return JSON.parse(prev);
  }
  redo(current: T): T | undefined {
    const next = this.future.pop();
    if (next === undefined) return undefined;
    this.past.push(JSON.stringify(current));
    return JSON.parse(next);
  }
  clear(): void {
    this.past = [];
    this.future = [];
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
}
