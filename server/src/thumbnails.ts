// Cover-thumbnail resolution for bookmark items.
//
// Only page metadata is read (og:image / twitter:image / image_src /
// JSON-LD thumbnail / video poster) — never the page body or gallery
// contents, so this stays identification, not a reader. hitomi/nozomi
// pages carry no preview metadata, so for those the cover is the single
// largest thumbnail variant (webpbigtn, 640px long edge) of the first
// file in galleryinfo; the rest of the file list is discarded and no
// body page is ever fetched. kemono.cr likewise has no preview
// metadata (and its API 403s), so kemono items take the single preview
// thumbnail variant (img.pawchive.pw/thumbnail, 800px wide WebP) of the
// post's first image file via the successor pawchive.pw API — if that
// first candidate is an extreme wide banner, the next candidate is
// used instead. The image bytes are downloaded once and stored as an
// owned blob; failures are cached with a reason so the UI can count
// and show them honestly.

import type { Ctx } from "@hatch/space-sdk";
import { and, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";
import { pageKindOf } from "./pagekind";

export interface ThumbResult {
  id: number;
  status: "ok" | "failed" | "na";
  url: string | null;
  reason: string | null;
}

const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const PAGE_TIMEOUT_MS = 6000;
const IMAGE_TIMEOUT_MS = 6000;
const MAX_HTML_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const CONCURRENCY = 6;

function isFetchableUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return null;
  // Block literal private / loopback / link-local IPs.
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a = 0, b = 0] = [Number(m[1]), Number(m[2])];
    if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) || (a === 169 && b === 254)) return null;
  }
  if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    if (host.includes(":")) return null;
  }
  return u;
}

// --- Wikimedia (wikipedia.org / wikimedia.org incl. upload.wikimedia.org) ---
// Wikimedia rate-limits (429) generic browser-spoofing user agents and
// parallel bursts. Requests to its hosts therefore use a descriptive
// User-Agent per its UA policy, run one at a time with spacing between
// starts (shared across thumbnail + metadata resolution in this process),
// and retry 429/503 honoring Retry-After with exponential backoff.
const WIKIMEDIA_UA =
  "SeihekiProfile/1.0 (single-user personal bookmark organizer; cover/metadata lookup)";
const WIKIMEDIA_MIN_INTERVAL_MS = 300;
const WIKIMEDIA_MAX_RETRIES = 3;
const WIKIMEDIA_MAX_WAIT_MS = 15_000;

function isWikimediaHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "wikimedia.org" || host.endsWith(".wikimedia.org") ||
    host === "wikipedia.org" || host.endsWith(".wikipedia.org") ||
    host === "wikidata.org" || host.endsWith(".wikidata.org") ||
    host === "wiktionary.org" || host.endsWith(".wiktionary.org")
  );
}

let wikimediaChain: Promise<void> = Promise.resolve();
let wikimediaLastStart = 0;

/** Serialize Wikimedia requests: one in flight, spaced starts. */
async function withWikimediaSlot<T>(fn: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const mine = new Promise<void>((resolve) => { release = resolve; });
  const prev = wikimediaChain;
  wikimediaChain = prev.then(() => mine);
  await prev;
  try {
    const wait = wikimediaLastStart + WIKIMEDIA_MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    wikimediaLastStart = Date.now();
    return await fn();
  } finally {
    release();
  }
}

function retryAfterMs(res: Response): number | null {
  const raw = res.headers.get("retry-after");
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

/**
 * Rate-limit / temporarily-unavailable failures must not be cached as
 * permanent: the next view should retry them.
 */
export function isTransientFailureReason(reason: string | null | undefined): boolean {
  return !!reason && /HTTP (429|503)\b/.test(reason);
}

// Manual redirect handling so every hop is revalidated against
// non-public hosts before the request is issued.
export async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  headers: Record<string, string>,
  init?: { method?: string; body?: string },
): Promise<Response> {
  let current = url;
  let method = init?.method ?? "GET";
  let body = init?.body;
  for (let hop = 0; hop <= 5; hop += 1) {
    const target = isFetchableUrl(current);
    if (!target) throw new Error("redirect to non-public host");
    const wikimedia = isWikimediaHost(target.hostname);
    const hopHeaders = wikimedia
      ? {
          ...Object.fromEntries(
            Object.entries(headers).filter(([k]) => k.toLowerCase() !== "user-agent"),
          ),
          "user-agent": WIKIMEDIA_UA,
        }
      : headers;
    let res: Response;
    for (let attempt = 0; ; attempt += 1) {
      const doFetch = async (): Promise<Response> => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          return await fetch(current, {
            method,
            body,
            headers: hopHeaders,
            redirect: "manual",
            signal: ctrl.signal,
          });
        } finally {
          clearTimeout(timer);
        }
      };
      res = wikimedia ? await withWikimediaSlot(doFetch) : await doFetch();
      const retryable = wikimedia && (res.status === 429 || res.status === 503);
      if (!retryable || attempt >= WIKIMEDIA_MAX_RETRIES) break;
      const asked = retryAfterMs(res);
      // A long Retry-After is respected by giving up for now (the failure
      // is transient and uncached) instead of retrying early or blocking
      // the action for minutes.
      if (asked !== null && asked > WIKIMEDIA_MAX_WAIT_MS) break;
      const backoff = 1000 * 2 ** attempt + Math.random() * 250;
      const wait = Math.min(Math.max(asked ?? 0, backoff), WIKIMEDIA_MAX_WAIT_MS);
      await res.body?.cancel().catch(() => undefined);
      await new Promise((r) => setTimeout(r, wait));
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) return res;
      current = new URL(location, current).toString();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      continue;
    }
    return res;
  }
  throw new Error("too many redirects");
}

export { isFetchableUrl };
export const BROWSER_UA = UA;

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

// Site-wide generic preview images (logos, default OGP cards) identify
// nothing about the item, so they count as unavailable.
function looksGeneric(imageUrl: URL): boolean {
  const path = imageUrl.pathname.toLowerCase();
  const base = path.split("/").filter(Boolean).pop() ?? "";
  if (/^(opengraph-image|og-image|ogp|og|logo|default|no[-_]?image|placeholder|favicon)/.test(base)) {
    return true;
  }
  return /(^|\/)(logo|default|no[-_]?image|placeholder)[-_.]/.test(path);
}

function extractPreviewImage(html: string, base: URL): string | null {
  const patterns = [
    /<meta[^>]+property=["']og:image(?::url)?["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:image(?::url)?["']/i,
    /<meta[^>]+name=["']twitter:image(?::src)?["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]*name=["']twitter:image(?::src)?["']/i,
    /<link[^>]+rel=["']image_src["'][^>]*href=["']([^"']+)["']/i,
    /"thumbnailUrl"\s*:\s*"([^"]+)"/i,
    /<video[^>]*poster=["']([^"']+)["']/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    const raw = m?.[1];
    if (!raw) continue;
    try {
      const resolved = new URL(decodeEntities(raw), base);
      if (isFetchableUrl(resolved.toString()) && !looksGeneric(resolved)) {
        return resolved.toString();
      }
    } catch {
      continue;
    }
  }
  return null;
}

const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length > 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return "image/gif";
  }
  if (bytes.length > 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return "image/webp";
  }
  return null;
}

// Pixel dimensions from the image header only (no decode), used to
// spot extreme wide-banner candidates. Null when unparseable.
function imageSize(bytes: Uint8Array, contentType: string): { w: number; h: number } | null {
  const u16le = (o: number) => (bytes[o] ?? 0) | ((bytes[o + 1] ?? 0) << 8);
  const u16be = (o: number) => ((bytes[o] ?? 0) << 8) | (bytes[o + 1] ?? 0);
  const u32be = (o: number) =>
    ((bytes[o] ?? 0) << 24) | ((bytes[o + 1] ?? 0) << 16) |
    ((bytes[o + 2] ?? 0) << 8) | (bytes[o + 3] ?? 0);
  if (contentType === "image/png" && bytes.length > 24) {
    return { w: u32be(16), h: u32be(20) };
  }
  if (contentType === "image/gif" && bytes.length > 10) {
    return { w: u16le(6), h: u16le(8) };
  }
  if (contentType === "image/webp" && bytes.length > 30) {
    const kind = String.fromCharCode(...bytes.subarray(12, 16));
    if (kind === "VP8 ") return { w: u16le(26) & 0x3fff, h: u16le(28) & 0x3fff };
    if (kind === "VP8L") {
      const v = (bytes[21] ?? 0) | ((bytes[22] ?? 0) << 8) |
        ((bytes[23] ?? 0) << 16) | ((bytes[24] ?? 0) << 24);
      return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 };
    }
    if (kind === "VP8X") {
      const w = (bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16);
      const h = (bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16);
      return { w: w + 1, h: h + 1 };
    }
    return null;
  }
  if (contentType === "image/jpeg") {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const marker = bytes[i + 1] ?? 0;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { w: u16be(i + 7), h: u16be(i + 5) };
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
        i += 2;
        continue;
      }
      i += 2 + u16be(i + 2);
    }
  }
  return null;
}

type FetchOutcome =
  | { ok: true; bytes: Uint8Array; contentType: string }
  | { ok: false; reason: string };

async function fetchImageBytes(imageUrl: string, referer: string): Promise<FetchOutcome> {
  let imgRes: Response;
  try {
    imgRes = await fetchWithTimeout(imageUrl, IMAGE_TIMEOUT_MS, {
      "user-agent": UA,
      referer,
      accept: "image/*",
    });
  } catch {
    return { ok: false, reason: "画像に接続できない" };
  }
  if (!imgRes.ok) return { ok: false, reason: `画像取得失敗（HTTP ${imgRes.status}）` };
  const declared = Number(imgRes.headers.get("content-length") ?? 0);
  if (declared > MAX_IMAGE_BYTES) return { ok: false, reason: "画像が大きすぎる" };
  const buf = new Uint8Array(await imgRes.arrayBuffer());
  if (buf.byteLength === 0) return { ok: false, reason: "画像が空" };
  if (buf.byteLength > MAX_IMAGE_BYTES) return { ok: false, reason: "画像が大きすぎる" };
  const sniffed = sniffImageType(buf);
  if (!sniffed || !IMAGE_TYPES[sniffed]) return { ok: false, reason: "画像形式が対象外" };
  return { ok: true, bytes: buf, contentType: sniffed };
}

// --- hitomi.la / nozomi.la: cover from galleryinfo's first file ---
// The gallery page itself is a JS shell with no og:image; gallery.js
// builds the cover as url_from_url_from_hash(id, files[0], 'webpbigtn',
// 'webp', 'tn'), i.e. https://<a|b>tn.gold-usergeneratedcontent.net/
// webpbigtn/<last>/<prev2>/<hash>.webp (640px long edge; the avifbigtn
// twin is not a format the artifact can store). Smaller variants exist
// as fallbacks for older galleries.
const HITOMI_HOSTS = new Set(["hitomi.la", "nozomi.la"]);

function isHitomiUrl(raw: string): boolean {
  try {
    return HITOMI_HOSTS.has(new URL(raw).hostname.replace(/^www\./, ""));
  } catch {
    return false;
  }
}

function hitomiGalleryId(page: URL): string | null {
  if (!HITOMI_HOSTS.has(page.hostname.replace(/^www\./, ""))) return null;
  const m = page.pathname.match(
    /^\/(?:doujinshi|manga|cg|imageset|gamecg|anime|reader|galleries)\/[^/]*?(\d+)\.html$/,
  );
  return m?.[1] ?? null;
}

async function fetchHitomiCover(page: URL): Promise<FetchOutcome> {
  const galleryId = hitomiGalleryId(page);
  if (!galleryId) {
    // Artist / series / search listing pages have no single cover.
    return { ok: false, reason: "一覧ページのため表紙なし" };
  }
  let hash: string;
  try {
    const res = await fetchWithTimeout(
      `https://ltn.gold-usergeneratedcontent.net/galleries/${galleryId}.js`,
      PAGE_TIMEOUT_MS,
      { "user-agent": UA, referer: "https://hitomi.la/" },
    );
    if (!res.ok) return { ok: false, reason: `hitomiメタデータ取得失敗（HTTP ${res.status}）` };
    const text = await res.text();
    const json = text.match(/galleryinfo\s*=\s*(\{[\s\S]*\})/)?.[1];
    if (!json) return { ok: false, reason: "hitomiメタデータ形式が読めない" };
    const info = JSON.parse(json) as { files?: { hash?: unknown }[] };
    const first = info.files?.[0]?.hash;
    if (typeof first !== "string" || !/^[0-9a-f]{64}$/i.test(first)) {
      return { ok: false, reason: "hitomi表紙情報なし" };
    }
    hash = first.toLowerCase();
  } catch {
    return { ok: false, reason: "hitomiメタデータに接続できない" };
  }
  const tail = `${hash.slice(-1)}/${hash.slice(-3, -1)}/${hash}.webp`;
  let lastReason = "hitomi表紙取得失敗";
  // Largest usable variant first; atn/btn both serve the same bytes.
  for (const kind of ["webpbigtn", "webpsmalltn", "webpsmallsmalltn"]) {
    for (const sub of ["atn", "btn"]) {
      const outcome = await fetchImageBytes(
        `https://${sub}.gold-usergeneratedcontent.net/${kind}/${tail}`,
        page.toString(),
      );
      if (outcome.ok) return outcome;
      lastReason = outcome.reason.replace("画像取得失敗", "hitomi表紙取得失敗");
    }
  }
  return { ok: false, reason: lastReason };
}

// --- kemono.cr / pawchive.pw: preview thumbnail via the pawchive API ---
// kemono.cr pages are a JS shell whose og:image is the site logo, and
// its API 403s. The successor pawchive.pw shares service+user+post IDs
// and serves a preview thumbnail variant of each file at
// img.pawchive.pw/thumbnail/data<path> (800px wide WebP; the full file
// is never fetched). Candidates are the post's file then its
// attachments, image files only; an extreme wide banner first
// candidate (aspect >= 2.4) is skipped for the next candidate.
const KEMONO_HOSTS = new Set(["kemono.cr", "pawchive.pw"]);
const BANNER_ASPECT = 2.4;
const MAX_KEMONO_CANDIDATES = 6;

function isKemonoFamilyUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.replace(/^www\./, "");
    return KEMONO_HOSTS.has(host) || host.endsWith(".kemono.cr") || host.endsWith(".pawchive.pw");
  } catch {
    return false;
  }
}

interface PawchiveFile { path?: unknown }
interface PawchivePost { file?: PawchiveFile | null; attachments?: PawchiveFile[] | null }

function imageCandidatePaths(post: PawchivePost): string[] {
  const paths: string[] = [];
  for (const f of [post.file, ...(post.attachments ?? [])]) {
    const p = f?.path;
    if (typeof p !== "string") continue;
    if (!/^\/[A-Za-z0-9/._-]+\.(jpe?g|png|webp|gif)$/i.test(p)) continue;
    if (!paths.includes(p)) paths.push(p);
  }
  return paths;
}

async function fetchPawchiveJson(path: string): Promise<unknown> {
  const res = await fetchWithTimeout(`https://pawchive.pw/api/v1${path}`, PAGE_TIMEOUT_MS, {
    "user-agent": UA,
    accept: "application/json",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchKemonoCover(page: URL): Promise<FetchOutcome> {
  let candidatePaths: string[] = [];
  const post = page.pathname.match(/^\/([^/]+)\/user\/([^/]+)\/post\/([^/]+)/);
  const userPage = page.pathname.match(/^\/([^/]+)\/user\/([^/]+)\/?$/);
  try {
    if (page.pathname.startsWith("/data/")) {
      // Direct file URL (c*.kemono.cr/data/...): its own thumbnail variant.
      candidatePaths = imageCandidatePaths({ file: { path: page.pathname.slice(5) } });
      if (!candidatePaths.length) {
        return { ok: false, reason: "pawchiveに画像なし（画像ファイルではない）" };
      }
    } else if (post) {
      const [, service, userId, postId] = post;
      const data = (await fetchPawchiveJson(
        `/${service}/user/${userId}/post/${postId}`,
      )) as PawchivePost;
      candidatePaths = imageCandidatePaths(data);
    } else if (userPage) {
      const [, service, userId] = userPage;
      const posts = (await fetchPawchiveJson(
        `/${service}/user/${userId}/posts`,
      )) as PawchivePost[];
      // Author page: the newest post's first image stands in as cover.
      for (const p of Array.isArray(posts) ? posts : []) {
        candidatePaths = imageCandidatePaths(p);
        if (candidatePaths.length) break;
      }
    } else if (page.pathname.startsWith("/file/")) {
      // Single-file pages have no pawchive counterpart (404 there).
      return { ok: false, reason: "ファイル単体ページのため表紙なし" };
    } else {
      return { ok: false, reason: "kemono投稿URLではない" };
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    return {
      ok: false,
      reason: msg.startsWith("HTTP")
        ? `pawchive取得失敗（${msg}）`
        : "pawchiveに接続できない",
    };
  }
  if (!candidatePaths.length) {
    return { ok: false, reason: "pawchiveに画像なし" };
  }
  const fetched: Extract<FetchOutcome, { ok: true }>[] = [];
  let lastReason = "pawchive表紙取得失敗";
  for (const p of candidatePaths.slice(0, MAX_KEMONO_CANDIDATES)) {
    const outcome = await fetchImageBytes(
      `https://img.pawchive.pw/thumbnail/data${p}`,
      "https://pawchive.pw/",
    );
    if (!outcome.ok) {
      lastReason = outcome.reason.replace("画像取得失敗", "pawchive表紙取得失敗");
      continue;
    }
    const size = imageSize(outcome.bytes, outcome.contentType);
    const isBanner = !!size && size.h > 0 && size.w / size.h >= BANNER_ASPECT;
    if (!isBanner) return outcome;
    fetched.push(outcome);
  }
  // Every candidate tried was a wide banner (or failed): prefer the
  // second banner over the first, per the banner-skip rule.
  const fallback = fetched[1] ?? fetched[0];
  return fallback ?? { ok: false, reason: lastReason };
}

async function fetchCoverBytes(pageUrl: string): Promise<FetchOutcome> {
  const page = isFetchableUrl(pageUrl);
  if (!page) return { ok: false, reason: "URLが取得対象外" };
  if (HITOMI_HOSTS.has(page.hostname.replace(/^www\./, ""))) {
    return fetchHitomiCover(page);
  }
  if (isKemonoFamilyUrl(pageUrl)) {
    return fetchKemonoCover(page);
  }

  let imageUrl: string | null = null;
  let res: Response;
  try {
    res = await fetchWithTimeout(page.toString(), PAGE_TIMEOUT_MS, {
      "user-agent": UA,
      "accept-language": "ja,en;q=0.8",
      accept: "text/html,application/xhtml+xml,image/*;q=0.8",
    });
  } catch {
    return { ok: false, reason: "ページに接続できない" };
  }
  if (!res.ok) return { ok: false, reason: `ページ取得失敗（HTTP ${res.status}）` };

  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.startsWith("image/")) {
    // The bookmark itself points at an image file.
    imageUrl = page.toString();
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > MAX_IMAGE_BYTES) return { ok: false, reason: "画像が大きすぎる" };
    const sniffed = sniffImageType(buf);
    if (!sniffed) return { ok: false, reason: "画像形式が対象外" };
    return { ok: true, bytes: buf, contentType: sniffed };
  }
  if (!contentType.includes("html") && !contentType.includes("xml") && contentType !== "") {
    return { ok: false, reason: "HTMLページではない" };
  }
  const htmlBuf = new Uint8Array(await res.arrayBuffer());
  const html = new TextDecoder("utf-8", { fatal: false }).decode(
    htmlBuf.subarray(0, MAX_HTML_BYTES),
  );
  imageUrl = extractPreviewImage(html, new URL(res.url || page.toString()));
  if (!imageUrl) return { ok: false, reason: "表紙メタデータなし" };
  return fetchImageBytes(imageUrl, page.toString());
}

async function resolveOne(
  ctx: Ctx,
  item: { id: number; source: string; url: string | null },
): Promise<ThumbResult> {
  if (item.source !== "bookmark" || !item.url) {
    return { id: item.id, status: "na", url: null, reason: null };
  }
  const outcome = await fetchCoverBytes(item.url);
  const db = ctx.db<typeof schema>();
  const now = Date.now();
  if (!outcome.ok) {
    if (isTransientFailureReason(outcome.reason)) {
      // 429/503: report the failure but leave it uncached so the next
      // view retries instead of showing 取得不可 forever.
      return { id: item.id, status: "failed", url: null, reason: outcome.reason };
    }
    await db
      .insert(schema.thumbnails)
      .values({ itemId: item.id, status: "failed", blobKey: null, reason: outcome.reason, checkedAt: now })
      .onConflictDoUpdate({
        target: schema.thumbnails.itemId,
        set: { status: "failed", blobKey: null, reason: outcome.reason, checkedAt: now },
      });
    return { id: item.id, status: "failed", url: null, reason: outcome.reason };
  }
  const ext = IMAGE_TYPES[outcome.contentType] ?? "jpg";
  const blobKey = `thumb/${item.id}.${ext}`;
  await ctx.blobs.put(blobKey, outcome.bytes, { contentType: outcome.contentType });
  await db
    .insert(schema.thumbnails)
    .values({ itemId: item.id, status: "ok", blobKey, reason: null, checkedAt: now })
    .onConflictDoUpdate({
      target: schema.thumbnails.itemId,
      set: { status: "ok", blobKey, reason: null, checkedAt: now },
    });
  return { id: item.id, status: "ok", url: await ctx.blobs.getUrl(blobKey), reason: null };
}

export async function resolveThumbnails(
  ctx: Ctx,
  ids: number[],
  force: boolean,
): Promise<ThumbResult[]> {
  const db = ctx.db<typeof schema>();
  const uniqueIds = [...new Set(ids)];
  if (!uniqueIds.length) return [];
  const items = await db
    .select({ id: schema.items.id, source: schema.items.source, url: schema.items.url, title: schema.items.title })
    .from(schema.items)
    .where(inArray(schema.items.id, uniqueIds));
  const itemById = new Map(items.map((i) => [i.id, i]));
  const cached = force
    ? []
    : await db.select().from(schema.thumbnails).where(inArray(schema.thumbnails.itemId, uniqueIds));
  const cachedById = new Map(cached.map((c) => [c.itemId, c]));

  const results = new Map<number, ThumbResult>();
  const toFetch: { id: number; source: string; url: string | null }[] = [];
  for (const id of uniqueIds) {
    const item = itemById.get(id);
    if (!item) {
      results.set(id, { id, status: "na", url: null, reason: null });
      continue;
    }
    if (item.source !== "bookmark" || !item.url) {
      results.set(id, { id, status: "na", url: null, reason: null });
      continue;
    }
    // Author / listing / search pages have no cover to identify and
    // are never fetched (they live on their own explore tab).
    if (pageKindOf(item.source, item.url, item.title).kind === "nonwork") {
      results.set(id, {
        id, status: "na", url: null,
        reason: "作者・一覧ページのため表紙対象外",
      });
      continue;
    }
    const hit = cachedById.get(id);
    // Failures cached before hitomi covers were supported (reason
    // 表紙メタデータなし on a hitomi/nozomi URL) are stale: refetch once
    // through the galleryinfo path. New failures carry a different
    // reason, so they stay cached instead of retrying on every view.
    const staleHitomiFailure =
      hit?.status === "failed" &&
      hit.reason === "表紙メタデータなし" &&
      !!item.url &&
      isHitomiUrl(item.url);
    // Failures cached before kemono covers came from pawchive carry a
    // generic reason; new kemono failures are prefixed pawchive /
    // ファイル単体 / kemono投稿, so only the old ones refetch.
    const staleKemonoFailure =
      hit?.status === "failed" &&
      !!item.url &&
      isKemonoFamilyUrl(item.url) &&
      !/^(pawchive|ファイル単体|kemono投稿)/.test(hit.reason ?? "");
    const staleTransientFailure =
      hit?.status === "failed" && isTransientFailureReason(hit.reason);
    if (hit && !staleHitomiFailure && !staleKemonoFailure && !staleTransientFailure) {
      results.set(id, {
        id,
        status: hit.status,
        url: hit.status === "ok" && hit.blobKey ? await ctx.blobs.getUrl(hit.blobKey) : null,
        reason: hit.reason,
      });
    } else {
      toFetch.push(item);
    }
  }

  let cursor = 0;
  async function worker() {
    while (cursor < toFetch.length) {
      const item = toFetch[cursor];
      cursor += 1;
      if (!item) break;
      try {
        results.set(item.id, await resolveOne(ctx, item));
      } catch {
        results.set(item.id, { id: item.id, status: "failed", url: null, reason: "取得エラー" });
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, toFetch.length) }, () => worker()),
  );

  return uniqueIds.map(
    (id) => results.get(id) ?? { id, status: "na" as const, url: null, reason: null },
  );
}

export async function thumbnailStats(
  ctx: Ctx,
  dimension?: "2d" | "3d" | "other",
): Promise<{ ok: number; failed: number; unchecked: number; total: number }> {
  const db = ctx.db<typeof schema>();
  // Author/listing/search pages are excluded from both the total and
  // the cached-status counts: they are not cover targets and must not
  // inflate 取得不可. Classification is URL-shape based, so count in JS.
  const rows = await db
    .select({
      url: schema.items.url, title: schema.items.title,
      status: schema.thumbnails.status,
    })
    .from(schema.items)
    .leftJoin(schema.thumbnails, eq(schema.thumbnails.itemId, schema.items.id))
    .where(dimension
      ? and(eq(schema.items.source, "bookmark"), eq(schema.items.dimension, dimension))
      : eq(schema.items.source, "bookmark"));
  let ok = 0;
  let failed = 0;
  let total = 0;
  for (const r of rows) {
    if (pageKindOf("bookmark", r.url, r.title).kind === "nonwork") continue;
    total += 1;
    if (r.status === "ok") ok += 1;
    else if (r.status === "failed") failed += 1;
  }
  return { ok, failed, unchecked: Math.max(0, total - ok - failed), total };
}
