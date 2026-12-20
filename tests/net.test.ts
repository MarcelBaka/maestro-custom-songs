import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchCapped } from "../src/core/manager/net";

let port = 0;
let streamed = 0;
const server = http.createServer((req, res) => {
  if (req.url === "/hang") return; // accepts the connection, never answers
  if (req.url === "/stall") {
    res.writeHead(200, { "content-length": "100" });
    res.write(Buffer.alloc(10)); // then goes silent
    return;
  }
  if (req.url === "/endless") {
    res.writeHead(200); // no content-length, streams until the client gives up
    const chunk = Buffer.alloc(64 * 1024);
    const pump = () => {
      while (!res.destroyed && streamed < 200 * 1024 * 1024) {
        streamed += chunk.length;
        if (!res.write(chunk)) return void res.once("drain", pump);
      }
      res.end();
    };
    res.on("close", () => {});
    return pump();
  }
  if (req.url === "/declared-big") {
    res.writeHead(200, { "content-length": String(50 * 1024 * 1024) });
    return void res.end();
  }
  res.writeHead(200, { "content-length": "5" });
  res.end("hello");
});
const url = (p: string) => `http://127.0.0.1:${port}${p}`;
const cap = (maxBytes: number) => ({ maxBytes, tooLargeCode: "E_HASH_MISMATCH" as const, label: "package" });

beforeAll(() => new Promise<void>((r) => server.listen(0, "127.0.0.1", () => { port = (server.address() as { port: number }).port; r(); })));
afterAll(() => { server.closeAllConnections(); server.close(); });

describe("fetchCapped", () => {
  it("reads a normal body and reports progress", async () => {
    const seen: number[] = [];
    const { bytes } = await fetchCapped(fetch, url("/ok"), {}, cap(100), { onProgress: (n) => seen.push(n) });
    expect(new TextDecoder().decode(bytes)).toBe("hello");
    expect(seen.at(-1)).toBe(5);
  });
  it("gives up on a server that never answers", async () => {
    await expect(fetchCapped(fetch, url("/hang"), {}, cap(100), { timeoutMs: 300 })).rejects.toMatchObject({ code: "E_NETWORK", message: expect.stringContaining("no response") });
  });
  it("gives up when the body stalls half way", async () => {
    await expect(fetchCapped(fetch, url("/stall"), {}, cap(100), { timeoutMs: 300 })).rejects.toMatchObject({ code: "E_NETWORK" });
  });
  it("stops an endless body at the cap instead of filling the memory", async () => {
    streamed = 0;
    await expect(fetchCapped(fetch, url("/endless"), {}, cap(1024 * 1024))).rejects.toMatchObject({ code: "E_HASH_MISMATCH" });
    expect(streamed).toBeLessThan(50 * 1024 * 1024); // cut off long before the 200 MB the server would send
  });
  it("refuses a declared size above the cap before reading", async () => {
    await expect(fetchCapped(fetch, url("/declared-big"), {}, { maxBytes: 1024, tooLargeCode: "E_TOO_LARGE", label: "index.json" })).rejects.toMatchObject({ code: "E_TOO_LARGE" });
  });
  it("can be cancelled", async () => {
    const ctl = new AbortController();
    const p = fetchCapped(fetch, url("/hang"), {}, cap(100), { signal: ctl.signal, timeoutMs: 10_000 });
    setTimeout(() => ctl.abort(), 100);
    await expect(p).rejects.toMatchObject({ code: "E_CANCELLED" });
    const pre = new AbortController();
    pre.abort();
    await expect(fetchCapped(fetch, url("/ok"), {}, cap(100), { signal: pre.signal })).rejects.toMatchObject({ code: "E_CANCELLED" });
  });
});
