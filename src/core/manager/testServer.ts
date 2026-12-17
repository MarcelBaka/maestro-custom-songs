import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Local stand-in for the GitHub index + release assets. Serves index.json (with ETag/304)
 * and package ZIPs from memory on 127.0.0.1. Used by tests and the e2e pipeline.
 */
export class LocalIndexServer {
  private server?: Server;
  readonly files = new Map<string, Uint8Array>();
  requests: string[] = [];
  /** Paths listed here answer with a truncated body (simulates a broken download). */
  readonly truncate = new Set<string>();

  get baseUrl(): string {
    const a = this.server!.address() as AddressInfo;
    return `http://127.0.0.1:${a.port}`;
  }

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      const path = decodeURIComponent((req.url ?? "/").split("?")[0]!);
      this.requests.push(`${req.method} ${path}`);
      const body = this.files.get(path);
      if (!body) {
        res.writeHead(404).end();
        return;
      }
      const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, { etag }).end();
        return;
      }
      const out = this.truncate.has(path) ? body.subarray(0, Math.floor(body.length / 2)) : body;
      res.writeHead(200, {
        etag,
        "content-type": path.endsWith(".json") ? "application/json" : "application/zip",
        "content-length": String(out.length),
      });
      res.end(Buffer.from(out));
    });
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r));
    return this;
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => this.server?.close(() => r()) ?? r());
  }
}
