import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import type { Fetcher } from "./fetch.ts";

export const LIVERTOX_BOOK_ACCESSION = "NBK547852";
export const LITARCH_BASE_URL = "https://ftp.ncbi.nlm.nih.gov/pub/litarch/";
export const LITARCH_FILE_LIST_URL = `${LITARCH_BASE_URL}file_list.txt`;
export const DEFAULT_LIVERTOX_BULK_URL = `${LITARCH_BASE_URL}29/31/livertox_${LIVERTOX_BOOK_ACCESSION}.tar.gz`;
export const LIVERTOX_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_LIVERTOX_CACHE_DIR = ".cache/rf-verify/livertox";
const DEFAULT_USER_AGENT = "rangefinder-verify/1.0";
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

export interface LivertoxIndex {
  fetchedAt: string;
  sourceUrl: string;
  chapters: Record<string, string>;
}

export interface TarEntry {
  name: string;
  size: number;
  type: string;
  content: Buffer;
}

export interface LivertoxChapterResult {
  ok: boolean;
  xml: string | null;
  notLivertox?: boolean;
  error?: string;
}

export interface LivertoxLoader {
  getChapter(nbk: string): Promise<LivertoxChapterResult>;
}

export interface RefreshPolicyOptions {
  now?: number;
  ttlMs?: number;
  forceRefresh?: boolean;
  chapterExists?: (nbk: string, filename: string) => boolean;
}

export interface LivertoxLoaderOptions {
  neededNbks: Iterable<string>;
  fetcher: Fetcher;
  cacheDir?: string;
  forceRefresh?: boolean;
  ttlMs?: number;
  userAgent?: string;
  downloadTimeoutMs?: number;
  log?: (message: string) => void;
}

/**
 * Extract unique sorted NBK accession IDs from NCBI Bookshelf URLs
 * (https://www.ncbi.nlm.nih.gov/books/NBK<n>/).
 */
export function collectNeededNbkIds(urls: Iterable<string>): string[] {
  const ids = new Set<string>();
  for (const url of urls) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "www.ncbi.nlm.nih.gov") {
        continue;
      }
      const match = parsed.pathname.match(/^\/books\/(NBK\d+)\/?$/i);
      if (match) {
        ids.add(match[1].toUpperCase());
      }
    } catch {
      // Ignore invalid URLs.
    }
  }
  return [...ids].sort();
}

/**
 * Resolve the current archive URL for a book accession (default LiverTox NBK547852)
 * from NCBI's litarch file_list.txt (tab-separated).
 */
export function parseLitarchFileList(
  fileListText: string,
  bookAccession = LIVERTOX_BOOK_ACCESSION,
): string | null {
  const target = bookAccession.toUpperCase();
  for (const rawLine of fileListText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes("\t")) continue;
    const cols = line.split("\t");
    const relPath = cols[0]?.trim();
    const accession = cols[4]?.trim().toUpperCase();
    if (!relPath) continue;
    if (accession === target || relPath.toUpperCase().includes(`_${target}.TAR.GZ`)) {
      return `${LITARCH_BASE_URL}${relPath.replace(/^\/+/, "")}`;
    }
  }
  return null;
}

/**
 * Extract an explicit NBK accession ID from a BITS/JATS chapter XML document, if present.
 * Prefers <book-part-id>, <book-part>/<book-part-wrapper id="...">, and <book-part-meta>.
 * Avoids matching unrelated cross-reference NBK IDs in body prose when a non-NBK book-part-id exists.
 */
export function extractNbkId(xml: string): string | null {
  const partIdMatch = xml.match(/<book-part-id\b[^>]*>\s*(NBK\d+)\s*<\/book-part-id>/i);
  if (partIdMatch) return partIdMatch[1].toUpperCase();

  const wrapperIdMatch = xml.match(/<book-part(?:-wrapper)?\b[^>]*\bid=["'](NBK\d+)["']/i);
  if (wrapperIdMatch) return wrapperIdMatch[1].toUpperCase();

  const metaMatch = xml.match(/<book-part-meta\b[^>]*>([\s\S]*?)<\/book-part-meta>/i);
  if (metaMatch) {
    const metaNbk = metaMatch[1].match(/\b(NBK\d+)\b/i);
    if (metaNbk) return metaNbk[1].toUpperCase();
  }

  // If the chapter already declares a non-NBK book-part-id (as real LiverTox BITS files do,
  // e.g. <book-part-id book-part-id-type="pmcid">Venlafaxine</book-part-id>), don't misidentify
  // the chapter from incidental NBK citations in body prose.
  if (/<book-part-id\b[^>]*>[^<]+<\/book-part-id>/i.test(xml)) {
    return null;
  }

  const anyNbk = xml.match(/\b(NBK\d+)\b/i);
  return anyNbk ? anyNbk[1].toUpperCase() : null;
}

/**
 * Extract the BITS chapter part identifier (e.g. "Ashwagandha", "GreenTea", "Turmeric")
 * from chapter XML or its archive filename.
 */
export function extractBookPartId(xml: string, entryName?: string): string | null {
  const partIdMatch = xml.match(/<book-part-id\b[^>]*>\s*([^<\s]+)\s*<\/book-part-id>/i);
  if (partIdMatch) return partIdMatch[1];

  const wrapperIdMatch = xml.match(/<book-part-wrapper\b[^>]*\bid=["']([^"']+)["']/i);
  if (wrapperIdMatch) return wrapperIdMatch[1];

  const partAttrMatch = xml.match(/<book-part\b[^>]*\bid=["']([^"']+)["']/i);
  if (partAttrMatch) return partAttrMatch[1];

  if (entryName) {
    const base = entryName.split("/").pop() ?? "";
    const stem = base.replace(/\.nxml$/i, "").trim();
    if (stem) return stem;
  }

  return null;
}

/**
 * Decide whether the cached LiverTox chapters must be re-streamed from NCBI.
 * Reuses cached chapters only if index.json is < 30 days old AND every needed NBK ID is present.
 */
export function shouldRefreshLivertox(
  index: LivertoxIndex | null,
  neededNbks: Iterable<string>,
  options: RefreshPolicyOptions = {},
): boolean {
  const needed = [...neededNbks].map((id) => id.toUpperCase());
  if (needed.length === 0) return false;
  if (options.forceRefresh) return true;
  if (!index || typeof index.fetchedAt !== "string" || !index.chapters) return true;

  const fetchedAtMs = Date.parse(index.fetchedAt);
  if (!Number.isFinite(fetchedAtMs)) return true;

  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? LIVERTOX_CACHE_TTL_MS;
  if (now - fetchedAtMs >= ttlMs) return true;

  for (const nbk of needed) {
    const filename = index.chapters[nbk];
    if (!filename) return true;
    if (options.chapterExists && !options.chapterExists(nbk, filename)) {
      return true;
    }
  }

  return false;
}

function readNullTerminatedString(buf: Buffer, start: number, end: number): string {
  const nul = buf.indexOf(0, start);
  const stop = nul === -1 || nul > end ? end : nul;
  return buf.subarray(start, stop).toString("utf8");
}

function parseTarSize(buf: Buffer, start: number, end: number): number {
  if ((buf[start] & 0x80) !== 0) {
    let val = 0;
    for (let i = start + 1; i < end; i++) {
      val = val * 256 + buf[i];
    }
    return val;
  }
  const str = buf
    .subarray(start, end)
    .toString("ascii")
    .replace(/\0.*$/, "")
    .trim();
  if (!str) return 0;
  const parsed = Number.parseInt(str, 8);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function isZeroBlock(block: Buffer): boolean {
  for (let i = 0; i < block.length; i++) {
    if (block[i] !== 0) return false;
  }
  return true;
}

/**
 * Minimal streaming POSIX ustar / GNU tar reader (512-byte headers).
 * Handles ustar prefix+name and GNU long name ('L') entries with zero external dependencies.
 */
export async function streamTarEntries(
  stream: AsyncIterable<Uint8Array>,
  onEntry: (entry: TarEntry) => void | Promise<void>,
  shouldReadContent?: (name: string) => boolean,
): Promise<void> {
  let leftover = Buffer.alloc(0);
  let current: { name: string; size: number; type: string; isLongName: boolean; collect: boolean } | null =
    null;
  let remaining = 0;
  let pad = 0;
  let chunks: Buffer[] = [];
  let pendingLongName: string | null = null;
  let zeroBlocks = 0;

  async function finishEntry(): Promise<void> {
    if (!current) return;
    if (current.isLongName) {
      pendingLongName = Buffer.concat(chunks).toString("utf8").replace(/\0+$/, "");
    } else if (current.type === "0" || current.type === "\0") {
      const content = current.collect ? Buffer.concat(chunks) : Buffer.alloc(0);
      await onEntry({ name: current.name, size: current.size, type: "0", content });
    }
    chunks = [];
  }

  for await (const rawChunk of stream) {
    const incoming = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    const chunk = leftover.length > 0 ? Buffer.concat([leftover, incoming]) : incoming;
    leftover = Buffer.alloc(0);
    let pos = 0;

    while (pos < chunk.length) {
      if (current === null) {
        if (chunk.length - pos < 512) {
          leftover = Buffer.from(chunk.subarray(pos));
          break;
        }
        const hdr = chunk.subarray(pos, pos + 512);
        pos += 512;

        if (isZeroBlock(hdr)) {
          zeroBlocks++;
          if (zeroBlocks >= 2) return;
          continue;
        }
        zeroBlocks = 0;

        const rawName = readNullTerminatedString(hdr, 0, 100);
        const magic = readNullTerminatedString(hdr, 257, 263);
        const prefix = magic.startsWith("ustar") ? readNullTerminatedString(hdr, 345, 500) : "";
        let name = prefix ? `${prefix.replace(/\/+$/, "")}/${rawName}` : rawName;
        const type = String.fromCharCode(hdr[156]);
        const isLongName = type === "L";
        if (!isLongName && pendingLongName !== null) {
          name = pendingLongName;
          pendingLongName = null;
        }

        const size = parseTarSize(hdr, 124, 136);
        pad = (512 - (size % 512)) % 512;
        remaining = size;
        const isRegular = type === "0" || type === "\0";
        const collect =
          isLongName || (isRegular && (shouldReadContent ? shouldReadContent(name) : true));
        chunks = [];
        current = { name, size, type, isLongName, collect };

        if (size === 0) {
          await finishEntry();
          current = null;
        }
      } else if (remaining > 0) {
        const take = Math.min(remaining, chunk.length - pos);
        if (current.collect) {
          chunks.push(Buffer.from(chunk.subarray(pos, pos + take)));
        }
        pos += take;
        remaining -= take;
        if (remaining === 0) {
          await finishEntry();
          if (pad === 0) current = null;
        }
      } else if (pad > 0) {
        const skip = Math.min(pad, chunk.length - pos);
        pos += skip;
        pad -= skip;
        if (pad === 0) current = null;
      }
    }
  }
}

interface BookshelfSummaryRecord {
  id?: string;
  book?: string;
  bookaccessionid?: string;
  chapteraccessionid?: string;
  bookinfo?: string;
}

/**
 * Parse an NCBI E-utilities esummary db=books record to determine whether it belongs to
 * LiverTox (NBK547852) and extract its chapter book-part ID (e.g. "Ashwagandha").
 */
export function parseBookshelfChapterPartId(record: BookshelfSummaryRecord): {
  isLivertox: boolean;
  partId: string | null;
} {
  const isLivertox =
    record.bookaccessionid?.toUpperCase() === LIVERTOX_BOOK_ACCESSION ||
    record.book?.toLowerCase() === "livertox";
  if (!isLivertox) {
    return { isLivertox: false, partId: null };
  }

  if (typeof record.bookinfo === "string") {
    const tagMatch =
      record.bookinfo.match(/<(?:Parent|Self)\b[^>]*\bid="([^"]+)"[^>]*\btype="chapter"/i) ??
      record.bookinfo.match(/<(?:Parent|Self)\b[^>]*\btype="chapter"[^>]*\bid="([^"]+)"/i);
    if (tagMatch?.[1]) {
      return { isLivertox: true, partId: tagMatch[1] };
    }
  }

  if (typeof record.id === "string") {
    const parts = record.id.split("/").filter(Boolean);
    if (parts[0]?.toLowerCase() === "livertox") {
      if (parts[1]?.toLowerCase() === "chapter" && parts[2] && parts[2].toUpperCase() !== "PMC") {
        return { isLivertox: true, partId: parts[2] };
      }
      if (parts[1] && parts[1].toUpperCase() !== "PMC") {
        return { isLivertox: true, partId: parts[1] };
      }
    }
  }

  return { isLivertox: true, partId: null };
}

/**
 * Resolve the current LiverTox bulk tarball URL from NCBI's litarch file_list.txt.
 */
export async function resolveLivertoxBulkUrl(fetcher?: Fetcher): Promise<string> {
  if (fetcher) {
    const res = await fetcher(LITARCH_FILE_LIST_URL);
    if (res.status === 200) {
      const resolved = parseLitarchFileList(res.body);
      if (resolved) return resolved;
      throw new Error(`LiverTox (${LIVERTOX_BOOK_ACCESSION}) not found in ${LITARCH_FILE_LIST_URL}`);
    }
    return DEFAULT_LIVERTOX_BULK_URL;
  }

  try {
    const response = await fetch(LITARCH_FILE_LIST_URL, {
      headers: { "User-Agent": DEFAULT_USER_AGENT },
      redirect: "follow",
      signal: AbortSignal.timeout(30_000),
    });
    if (response.ok) {
      const text = await response.text();
      const resolved = parseLitarchFileList(text);
      if (resolved) return resolved;
      throw new Error(`LiverTox (${LIVERTOX_BOOK_ACCESSION}) not found in ${LITARCH_FILE_LIST_URL}`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes(LIVERTOX_BOOK_ACCESSION)) {
      throw err;
    }
  }
  return DEFAULT_LIVERTOX_BULK_URL;
}

async function lookupBookshelfRecord(
  nbk: string,
  fetcher: Fetcher,
): Promise<BookshelfSummaryRecord | null> {
  for (const term of [nbk, `${nbk}[aid]`]) {
    const searchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=books&term=${encodeURIComponent(term)}&retmode=json`;
    const searchRes = await fetcher(searchUrl);
    if (searchRes.status !== 200) continue;

    let uid: string | undefined;
    try {
      const parsed = JSON.parse(searchRes.body) as { esearchresult?: { idlist?: string[] } };
      uid = parsed.esearchresult?.idlist?.[0];
    } catch {
      continue;
    }
    if (!uid) continue;

    const summaryUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=books&id=${encodeURIComponent(uid)}&retmode=json`;
    const summaryRes = await fetcher(summaryUrl);
    if (summaryRes.status !== 200) continue;

    try {
      const parsed = JSON.parse(summaryRes.body) as {
        result?: Record<string, BookshelfSummaryRecord>;
      };
      const record = parsed.result?.[uid];
      if (record && (!record.chapteraccessionid || record.chapteraccessionid.toUpperCase() === nbk)) {
        return record;
      }
    } catch {
      continue;
    }
  }
  return null;
}

async function resolveLivertoxChapterPartIds(
  nbks: Iterable<string>,
  fetcher: Fetcher,
): Promise<{ partIdToNbk: Map<string, string>; nonLivertox: Set<string> }> {
  const partIdToNbk = new Map<string, string>();
  const nonLivertox = new Set<string>();

  for (const rawNbk of nbks) {
    const nbk = rawNbk.toUpperCase();
    const record = await lookupBookshelfRecord(nbk, fetcher);
    if (!record) continue;
    const info = parseBookshelfChapterPartId(record);
    if (!info.isLivertox) {
      nonLivertox.add(nbk);
    } else if (info.partId) {
      partIdToNbk.set(info.partId.toLowerCase(), nbk);
    }
  }

  return { partIdToNbk, nonLivertox };
}

/**
 * Stream a decompressed tar stream, keeping ONLY needed .nxml chapters on disk
 * under cacheDir/NBK<n>.nxml, and write cacheDir/index.json.
 */
export async function extractLivertoxChaptersFromStream(
  tarStream: AsyncIterable<Uint8Array>,
  options: {
    neededNbks: Iterable<string>;
    partIdToNbk?: ReadonlyMap<string, string>;
    cacheDir: string;
    sourceUrl: string;
    now?: number;
  },
): Promise<LivertoxIndex> {
  const needed = new Set([...options.neededNbks].map((id) => id.toUpperCase()));
  const cacheDir = resolve(options.cacheDir);
  mkdirSync(cacheDir, { recursive: true });

  const chapters: Record<string, string> = {};

  await streamTarEntries(
    tarStream,
    (entry) => {
      if (!entry.name.toLowerCase().endsWith(".nxml")) return;
      const xml = entry.content.toString("utf8");

      const directNbk = extractNbkId(xml);
      let matchedNbk: string | null = null;
      if (directNbk && needed.has(directNbk)) {
        matchedNbk = directNbk;
      } else if (options.partIdToNbk && options.partIdToNbk.size > 0) {
        const partId = extractBookPartId(xml, entry.name);
        if (partId) {
          const mapped = options.partIdToNbk.get(partId.toLowerCase());
          if (mapped && needed.has(mapped)) {
            matchedNbk = mapped;
          }
        }
      }

      if (!matchedNbk) return;
      const filename = `${matchedNbk}.nxml`;
      writeFileSync(join(cacheDir, filename), xml, "utf8");
      chapters[matchedNbk] = filename;
    },
    (name) => name.toLowerCase().endsWith(".nxml"),
  );

  const index: LivertoxIndex = {
    fetchedAt: new Date(options.now ?? Date.now()).toISOString(),
    sourceUrl: options.sourceUrl,
    chapters,
  };
  writeFileSync(join(cacheDir, "index.json"), `${JSON.stringify(index, null, 2)}\n`, "utf8");
  return index;
}

export function readLivertoxIndex(cacheDir: string): LivertoxIndex | null {
  try {
    const raw = readFileSync(join(resolve(cacheDir), "index.json"), "utf8");
    const parsed = JSON.parse(raw) as LivertoxIndex;
    if (
      parsed &&
      typeof parsed.fetchedAt === "string" &&
      typeof parsed.sourceUrl === "string" &&
      parsed.chapters &&
      typeof parsed.chapters === "object"
    ) {
      return parsed;
    }
  } catch {
    // Missing or corrupt index; caller will refresh.
  }
  return null;
}

/**
 * Create a lazy LiverTox chapter loader backed by .cache/rf-verify/livertox/.
 * Performs zero network I/O until getChapter() is actually called.
 */
export function createLivertoxLoader(options: LivertoxLoaderOptions): LivertoxLoader {
  const cacheDir = resolve(options.cacheDir ?? DEFAULT_LIVERTOX_CACHE_DIR);
  const ttlMs = options.ttlMs ?? LIVERTOX_CACHE_TTL_MS;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const downloadTimeoutMs = options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
  const log = options.log ?? ((msg: string) => console.log(msg));

  const neededSet = new Set([...options.neededNbks].map((id) => id.toUpperCase()));
  const mem = new Map<string, LivertoxChapterResult>();
  const knownNonLivertox = new Set<string>();
  let refreshedThisRun = false;
  let inFlight: Promise<void> | null = null;

  async function ensureExtracted(requestedNbk: string): Promise<void> {
    neededSet.add(requestedNbk);

    const existingIndex = readLivertoxIndex(cacheDir);
    const shouldRefresh = shouldRefreshLivertox(existingIndex, neededSet, {
      ttlMs,
      forceRefresh: Boolean(options.forceRefresh) && !refreshedThisRun,
      chapterExists: (_nbk, filename) => existsSync(join(cacheDir, filename)),
    });

    if (!shouldRefresh) return;

    const { partIdToNbk, nonLivertox } = await resolveLivertoxChapterPartIds(
      neededSet,
      options.fetcher,
    );
    for (const id of nonLivertox) {
      knownNonLivertox.add(id);
    }

    const livertoxNeeded = [...neededSet].filter((id) => !knownNonLivertox.has(id));
    if (livertoxNeeded.length === 0 || knownNonLivertox.has(requestedNbk)) {
      return;
    }

    const bulkUrl = await resolveLivertoxBulkUrl(options.fetcher);
    log("Fetching LiverTox bulk file (~188 MB) once…");

    const response = await fetch(bulkUrl, {
      headers: { "User-Agent": userAgent },
      redirect: "follow",
      signal: AbortSignal.timeout(downloadTimeoutMs),
    });
    if (!response.ok || !response.body) {
      throw new Error(`LiverTox bulk download failed (HTTP ${response.status})`);
    }

    const nodeReadable = Readable.fromWeb(response.body as unknown as NodeWebReadableStream);
    const gunzip = createGunzip();
    nodeReadable.on("error", (err) => gunzip.destroy(err));
    const decompressed = nodeReadable.pipe(gunzip);

    await extractLivertoxChaptersFromStream(decompressed, {
      neededNbks: livertoxNeeded,
      partIdToNbk,
      cacheDir,
      sourceUrl: bulkUrl,
    });
    refreshedThisRun = true;
  }

  return {
    async getChapter(rawNbk: string): Promise<LivertoxChapterResult> {
      const nbk = rawNbk.toUpperCase();
      const cached = mem.get(nbk);
      if (cached) return cached;

      try {
        if (!inFlight) {
          inFlight = ensureExtracted(nbk).finally(() => {
            inFlight = null;
          });
        }
        await inFlight;
        // If another NBK was requested while a previous extraction ran, ensure this one too.
        if (
          !knownNonLivertox.has(nbk) &&
          !existsSync(join(cacheDir, `${nbk}.nxml`)) &&
          !refreshedThisRun
        ) {
          inFlight = ensureExtracted(nbk).finally(() => {
            inFlight = null;
          });
          await inFlight;
        }
      } catch (err) {
        const result: LivertoxChapterResult = {
          ok: false,
          xml: null,
          error: err instanceof Error ? err.message : String(err),
        };
        mem.set(nbk, result);
        return result;
      }

      if (knownNonLivertox.has(nbk)) {
        const result: LivertoxChapterResult = { ok: false, xml: null, notLivertox: true };
        mem.set(nbk, result);
        return result;
      }

      const index = readLivertoxIndex(cacheDir);
      const filename = index?.chapters[nbk] ?? `${nbk}.nxml`;
      const filePath = join(cacheDir, filename);
      if (!existsSync(filePath)) {
        const result: LivertoxChapterResult = {
          ok: false,
          xml: null,
          error: `LiverTox chapter ${nbk} not found in bulk archive`,
        };
        mem.set(nbk, result);
        return result;
      }

      const xml = readFileSync(filePath, "utf8");
      const result: LivertoxChapterResult = { ok: true, xml };
      mem.set(nbk, result);
      return result;
    },
  };
}
