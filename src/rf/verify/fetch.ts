import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface FetchResult {
  status: number;
  body: string;
  contentType: string;
  error?: string;
}

export type Fetcher = (url: string) => Promise<FetchResult>;

interface CachedEntry extends FetchResult {
  url: string;
  fetchedAt: number;
}

export interface CachedFetcherOptions {
  cacheDir?: string;
  ttlMs?: number;
  ncbiDelayMs?: number;
  userAgent?: string;
  timeoutMs?: number;
}

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_NCBI_DELAY_MS = 400;
const DEFAULT_USER_AGENT = "rangefinder-verify/1.0";
const DEFAULT_TIMEOUT_MS = 20_000;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function isNcbiHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "ncbi.nlm.nih.gov" || host.endsWith(".ncbi.nlm.nih.gov");
  } catch {
    return false;
  }
}

function isTransientRateLimit(res: FetchResult): boolean {
  if (res.status === 429) return true;
  if (res.body.includes("API rate limit exceeded")) return true;
  return false;
}

/**
 * Plain HTTP GET fetcher with 24h file cache in .cache/rf-verify/ and
 * sequential NCBI rate limiting (<= 2.5 req/s to stay below NCBI's 3 req/s cap).
 * Never sends spoofed browser headers or tries to solve bot challenges.
 */
export function createCachedFetcher(options: CachedFetcherOptions = {}): Fetcher {
  const cacheDir = resolve(options.cacheDir ?? ".cache/rf-verify");
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const ncbiDelayMs = options.ncbiDelayMs ?? DEFAULT_NCBI_DELAY_MS;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const mem = new Map<string, FetchResult>();
  let lastNcbiRequestAt = 0;

  function cachePath(url: string): string {
    const key = createHash("sha256").update(url, "utf8").digest("hex");
    return join(cacheDir, `${key}.json`);
  }

  function readDiskCache(url: string): FetchResult | null {
    try {
      const raw = readFileSync(cachePath(url), "utf8");
      const entry = JSON.parse(raw) as CachedEntry;
      if (entry.url === url && Date.now() - entry.fetchedAt < ttlMs) {
        return {
          status: entry.status,
          body: entry.body,
          contentType: entry.contentType,
          error: entry.error,
        };
      }
    } catch {
      // Cache miss or corrupt entry; re-fetch.
    }
    return null;
  }

  function writeDiskCache(url: string, res: FetchResult): void {
    try {
      mkdirSync(cacheDir, { recursive: true });
      const entry: CachedEntry = { url, fetchedAt: Date.now(), ...res };
      writeFileSync(cachePath(url), JSON.stringify(entry), "utf8");
    } catch {
      // Non-fatal if cache directory is unwritable.
    }
  }

  async function doFetch(url: string): Promise<FetchResult> {
    if (isNcbiHost(url)) {
      const elapsed = Date.now() - lastNcbiRequestAt;
      if (elapsed < ncbiDelayMs) {
        await sleep(ncbiDelayMs - elapsed);
      }
      lastNcbiRequestAt = Date.now();
    }

    try {
      const response = await fetch(url, {
        headers: { "User-Agent": userAgent },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const contentType = response.headers.get("content-type") ?? "";
      // Avoid storing huge binary blobs (e.g., PDFs) in the JSON text cache.
      const isBinary = /^application\/pdf\b|^image\/|^application\/octet-stream\b/i.test(contentType);
      const body = isBinary ? "" : await response.text();
      return { status: response.status, body, contentType };
    } catch (err) {
      return {
        status: 0,
        body: "",
        contentType: "",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return async function cachedFetch(url: string): Promise<FetchResult> {
    const inMem = mem.get(url);
    if (inMem) return inMem;

    const onDisk = readDiskCache(url);
    if (onDisk) {
      mem.set(url, onDisk);
      return onDisk;
    }

    let res = await doFetch(url);
    if (isNcbiHost(url) && isTransientRateLimit(res)) {
      await sleep(1100);
      res = await doFetch(url);
    }

    mem.set(url, res);
    if (res.status > 0 && !isTransientRateLimit(res)) {
      writeDiskCache(url, res);
    }
    return res;
  };
}
