import { CustomSongsError } from "../errors";

/** No response headers, or no new body bytes, for this long → the request is abandoned. */
export const NET_TIMEOUT_MS = 20_000;
/** index.json larger than this is refused (a real index is a few hundred KB at most). */
export const MAX_INDEX_BYTES = 8 * 1024 * 1024;

export interface NetOptions {
  /** Aborts the request (the user pressed Cancel). */
  signal?: AbortSignal;
  /** Timeout for the response headers and between body chunks, ms. */
  timeoutMs?: number;
  /** Called as body bytes arrive; total is 0 when unknown. */
  onProgress?: (received: number, total: number) => void;
}

export interface CappedRead {
  /** Never more than this many bytes are held in memory. */
  maxBytes: number;
  /** Error code when the body is larger than maxBytes. */
  tooLargeCode: "E_TOO_LARGE" | "E_HASH_MISMATCH";
  /** Shown in messages, e.g. "index.json" or "package". */
  label: string;
}

/**
 * fetch with cancellation, a timeout that also covers a stalled body, and a hard size cap: the body is read as a
 * stream and abandoned as soon as it passes maxBytes, so a lying or endless server cannot fill the memory.
 */
export async function fetchCapped(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  cap: CappedRead,
  opts: NetOptions = {},
): Promise<{ res: Response; bytes: Uint8Array }> {
  const timeoutMs = opts.timeoutMs ?? NET_TIMEOUT_MS;
  const ctl = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, timeoutMs);
  };
  const onCancel = () => ctl.abort();
  if (opts.signal?.aborted) throw new CustomSongsError("E_CANCELLED", "cancelled");
  opts.signal?.addEventListener("abort", onCancel, { once: true });
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  })();
  const mapAbort = (e: unknown): never => {
    if (e instanceof CustomSongsError) throw e;
    if (opts.signal?.aborted) throw new CustomSongsError("E_CANCELLED", "cancelled");
    if (timedOut) throw new CustomSongsError("E_NETWORK", `no response from ${host} for ${Math.round(timeoutMs / 1000)} s — check the connection and try again`);
    throw new CustomSongsError("E_NETWORK", `${cap.label} request failed: ${(e as Error).message}`);
  };
  try {
    arm();
    let res: Response;
    try {
      res = await fetchFn(url, { ...init, signal: ctl.signal });
    } catch (e) {
      return mapAbort(e);
    }
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > cap.maxBytes) {
      ctl.abort();
      throw new CustomSongsError(cap.tooLargeCode, `${cap.label} is ${declared} bytes, more than the allowed ${cap.maxBytes}`);
    }
    if (!res.body) return { res, bytes: new Uint8Array(0) };
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    try {
      for (;;) {
        arm();
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (received > cap.maxBytes) {
          ctl.abort();
          throw new CustomSongsError(cap.tooLargeCode, `${cap.label} is larger than the allowed ${cap.maxBytes} bytes — download stopped`);
        }
        chunks.push(value);
        opts.onProgress?.(received, declared || cap.maxBytes);
      }
    } catch (e) {
      return mapAbort(e);
    }
    const bytes = new Uint8Array(received);
    let off = 0;
    for (const c of chunks) {
      bytes.set(c, off);
      off += c.length;
    }
    return { res, bytes };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onCancel);
  }
}
