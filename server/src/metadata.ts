// Page-metadata resolution for bookmark items: author / circle / series /
// tags / language / page count.
//
// Sources are metadata endpoints and page <meta>/JSON-LD only — page-body
// images are never fetched or stored (hitomi's files array is counted for
// the page total, its hashes/names are discarded). Results and failures
// are cached in item_metadata so coverage counts stay honest.

import type { Ctx } from "@hatch/space-sdk";
import { and, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";
import { pageKindOf } from "./pagekind";
import { canonicalTags } from "./tags";
import {
  BROWSER_UA, fetchPixivEmbed, fetchWithTimeout, isFetchableUrl,
  isPixivUrl, isTransientFailureReason, pixivIllustId,
} from "./thumbnails";

export interface MetaResult {
  id: number;
  status: "ok" | "failed" | "na";
  author: string | null;
  circle: string | null;
  series: string | null;
  language: string | null;
  pageCount: number | null;
  tags: string[];
  sourceNote: string | null;
  reason: string | null;
}

interface MetaFields {
  author?: string | null;
  circle?: string | null;
  series?: string | null;
  language?: string | null;
  pageCount?: number | null;
  tags?: string[];
  sourceNote: string;
}

type Outcome = { ok: true; fields: MetaFields } | { ok: false; reason: string };

const TIMEOUT_MS = 8000;
const CONCURRENCY = 6;
const HEADERS = { "user-agent": BROWSER_UA, "accept-language": "ja,en;q=0.8" };

function cleanTags(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of raw) {
    const tag = t.trim().replace(/\s+/g, " ").slice(0, 80);
    // Drop 1-char SEO keyword fragments from generic pages.
    if (tag.length < 2 || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
    if (out.length >= 40) break;
  }
  return out;
}

function joinNames(names: (string | null | undefined)[]): string | null {
  const list = names.map((n) => n?.trim()).filter((n): n is string => !!n);
  return list.length ? [...new Set(list)].join("、") : null;
}

async function fetchJson(url: string, init?: { method: string; body: string }): Promise<unknown> {
  const res = await fetchWithTimeout(url, TIMEOUT_MS, {
    ...HEADERS,
    accept: "application/json",
    ...(init ? { "content-type": "application/json" } : {}),
  }, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// --- hitomi.la / nozomi.la: galleryinfo metadata JS ---
async function hitomiMeta(url: URL): Promise<Outcome> {
  const m = url.pathname.match(/(\d+)\.html$/);
  if (!m || /\/(artist|group|series|tag|character|search)/.test(url.pathname)) {
    return { ok: false, reason: "ギャラリーURLではない" };
  }
  let info: Record<string, unknown>;
  try {
    const res = await fetchWithTimeout(
      `https://ltn.gold-usergeneratedcontent.net/galleries/${m[1]}.js`,
      TIMEOUT_MS,
      { ...HEADERS, referer: "https://hitomi.la/" },
    );
    if (!res.ok) return { ok: false, reason: `メタデータ取得失敗（HTTP ${res.status}）` };
    const text = await res.text();
    const json = text.match(/galleryinfo\s*=\s*(\{[\s\S]*\})/)?.[1];
    if (!json) return { ok: false, reason: "メタデータ形式が読めない" };
    info = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "メタデータに接続できない" };
  }
  const names = (key: string, field: string): string[] =>
    (Array.isArray(info[key]) ? (info[key] as Record<string, unknown>[]) : [])
      .map((e) => (typeof e?.[field] === "string" ? (e[field] as string) : ""))
      .filter(Boolean);
  const files = Array.isArray(info.files) ? info.files.length : null;
  return {
    ok: true,
    fields: {
      author: joinNames(names("artists", "artist")),
      circle: joinNames(names("groups", "group")),
      series: joinNames(names("parodys", "parody")),
      language: (info.language_localname as string) || (info.language as string) || null,
      pageCount: files,
      tags: cleanTags([...names("tags", "tag"), ...names("characters", "character")]),
      sourceNote: "hitomi galleryinfo",
    },
  };
}

// --- kemono family / pawchive: successor API (shared service+user IDs) ---
async function kemonoMeta(url: URL): Promise<Outcome> {
  const post = url.pathname.match(/^\/([^/]+)\/user\/([^/]+)\/post\/([^/]+)/);
  const userPage = url.pathname.match(/^\/([^/]+)\/user\/([^/]+)\/?$/);
  if (!post && !userPage) return { ok: false, reason: "投稿URLではない" };
  const [, service, userId, postId] = (post ?? userPage) as RegExpMatchArray;
  try {
    const profile = (await fetchJson(
      `https://pawchive.pw/api/v1/${service}/user/${userId}/profile`,
    )) as { name?: string };
    if (!post) {
      return {
        ok: true,
        fields: { author: profile.name ?? null, tags: [], sourceNote: "pawchive profile" },
      };
    }
    const data = (await fetchJson(
      `https://pawchive.pw/api/v1/${service}/user/${userId}/post/${postId}`,
    )) as { tags?: string[]; attachments?: unknown[] };
    return {
      ok: true,
      fields: {
        author: profile.name ?? null,
        pageCount: Array.isArray(data.attachments) ? data.attachments.length : null,
        tags: cleanTags(Array.isArray(data.tags) ? data.tags : []),
        sourceNote: "pawchive API",
      },
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    return { ok: false, reason: msg.startsWith("HTTP") ? `メタデータ取得失敗（${msg}）` : "メタデータに接続できない" };
  }
}

// --- e-hentai: official gdata API ---
async function ehentaiMeta(url: URL): Promise<Outcome> {
  const m = url.pathname.match(/\/g\/(\d+)\/([0-9a-f]+)/);
  if (!m) return { ok: false, reason: "ギャラリーURLではない" };
  const request = () =>
    fetchJson("https://api.e-hentai.org/api.php", {
      method: "POST",
      body: JSON.stringify({
        method: "gdata",
        gidlist: [[Number(m[1]), m[2]]],
        namespace: 1,
      }),
    }) as Promise<{ gmetadata?: Record<string, unknown>[] }>;
  try {
    // The API is slow/flaky; one retry before giving up.
    const data = await request().catch(() => request());
    const g = data.gmetadata?.[0];
    if (!g || g.error) return { ok: false, reason: "メタデータが返らなかった" };
    const byNs = new Map<string, string[]>();
    const plain: string[] = [];
    for (const t of (g.tags as string[]) ?? []) {
      const idx = t.indexOf(":");
      if (idx > 0) {
        const ns = t.slice(0, idx);
        byNs.set(ns, [...(byNs.get(ns) ?? []), t.slice(idx + 1)]);
      } else plain.push(t);
    }
    return {
      ok: true,
      fields: {
        author: joinNames(byNs.get("artist") ?? []),
        circle: joinNames(byNs.get("group") ?? []),
        series: joinNames(byNs.get("parody") ?? []),
        language: joinNames(byNs.get("language") ?? []),
        pageCount: g.filecount ? Number(g.filecount) : null,
        tags: cleanTags([
          ...(byNs.get("character") ?? []),
          ...(byNs.get("female") ?? []),
          ...(byNs.get("male") ?? []),
          ...(byNs.get("other") ?? []),
          ...plain,
        ]),
        sourceNote: "e-hentai API",
      },
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    return { ok: false, reason: msg.startsWith("HTTP") ? `メタデータ取得失敗（${msg}）` : "メタデータに接続できない" };
  }
}

// --- generic: page <meta> + JSON-LD ---
function metaContents(html: string, attr: string, value: string): string[] {
  const out: string[] = [];
  const re = new RegExp(
    `<meta[^>]+${attr}=["']${value}["'][^>]*content=["']([^"']*)["']` +
      `|<meta[^>]+content=["']([^"']*)["'][^>]*${attr}=["']${value}["']`,
    "gi",
  );
  for (const m of html.matchAll(re)) {
    const v = (m[1] ?? m[2] ?? "").replace(/&amp;/g, "&").trim();
    if (v) out.push(v);
  }
  return out;
}

async function genericMeta(url: URL): Promise<Outcome> {
  let res: Response;
  try {
    res = await fetchWithTimeout(url.toString(), TIMEOUT_MS, {
      ...HEADERS,
      accept: "text/html,application/xhtml+xml",
    });
  } catch {
    return { ok: false, reason: "ページに接続できない" };
  }
  if (!res.ok) return { ok: false, reason: `ページ取得失敗（HTTP ${res.status}）` };
  const buf = new Uint8Array(await res.arrayBuffer());
  const html = new TextDecoder("utf-8", { fatal: false }).decode(buf.subarray(0, 512 * 1024));

  const tags: string[] = [];
  for (const kw of metaContents(html, "name", "keywords")) {
    tags.push(...kw.split(/[,、]/));
  }
  tags.push(...metaContents(html, "property", "article:tag"));
  let author = metaContents(html, "name", "author")[0] ?? null;
  let language: string | null = null;
  let pageCount: number | null = null;

  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(m[1] ?? "") as Record<string, unknown> | Record<string, unknown>[];
      const nodes = Array.isArray(parsed) ? parsed : [parsed];
      for (const node of nodes) {
        const a = node.author as { name?: string } | { name?: string }[] | string | undefined;
        if (!author) {
          author = typeof a === "string" ? a : Array.isArray(a) ? (a[0]?.name ?? null) : (a?.name ?? null);
        }
        if (typeof node.keywords === "string") tags.push(...node.keywords.split(/[,、]/));
        if (Array.isArray(node.keywords)) tags.push(...(node.keywords as string[]));
        if (!language && typeof node.inLanguage === "string") language = node.inLanguage;
        if (!pageCount && node.numberOfPages) pageCount = Number(node.numberOfPages) || null;
      }
    } catch {
      continue;
    }
  }

  const cleaned = cleanTags(tags);
  if (!author && !cleaned.length && !language && !pageCount) {
    return { ok: false, reason: "ページメタデータなし" };
  }
  return {
    ok: true,
    fields: { author, language, pageCount, tags: cleaned, sourceNote: "ページメタデータ" },
  };
}

// --- pixiv: official embed metadata (author/title) ---
// www.pixiv.net 403s this server (Cloudflare bot check), so the page
// and its ajax endpoint are unreadable; embed.pixiv.net returns the
// author name for works it serves. It refuses R-18 and other
// restricted works ("error30"), which stay 取得不可 with that reason
// instead of a misleading HTTP 403.
async function pixivMeta(url: URL): Promise<Outcome> {
  const illustId = pixivIllustId(url);
  if (!illustId) return { ok: false, reason: "pixiv作品URLではない" };
  const embed = await fetchPixivEmbed(illustId);
  if (!embed) {
    return { ok: false, reason: "pixivメタデータ取得不可（R-18・削除・非公開等）" };
  }
  return {
    ok: true,
    fields: { author: embed.user, tags: [], sourceNote: "pixiv embed" },
  };
}

async function fetchMeta(url: URL): Promise<Outcome> {
  const host = url.hostname.replace(/^www\./, "");
  if (host === "pixiv.net") return pixivMeta(url);
  if (host === "hitomi.la" || host === "nozomi.la") return hitomiMeta(url);
  if (["kemono.cr", "pawchive.pw"].includes(host)) {
    return kemonoMeta(url);
  }
  if (host === "e-hentai.org" || host === "exhentai.org") return ehentaiMeta(url);
  return genericMeta(url);
}

function toResult(
  id: number,
  row: typeof schema.itemMetadata.$inferSelect | undefined,
): MetaResult {
  if (!row) {
    return {
      id, status: "na", author: null, circle: null, series: null, language: null,
      pageCount: null, tags: [], sourceNote: null, reason: null,
    };
  }
  return {
    id,
    status: row.status,
    author: row.author,
    circle: row.circle,
    series: row.series,
    language: row.language,
    pageCount: row.pageCount,
    tags: canonicalTags(JSON.parse(row.tagsJson) as string[]),
    sourceNote: row.sourceNote,
    reason: row.reason,
  };
}

export async function resolveMetadata(
  ctx: Ctx,
  ids: number[],
  force: boolean,
): Promise<MetaResult[]> {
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
    : await db.select().from(schema.itemMetadata)
        .where(inArray(schema.itemMetadata.itemId, uniqueIds));
  const cachedById = new Map(cached.map((c) => [c.itemId, c]));

  const results = new Map<number, MetaResult>();
  const toFetch: { id: number; url: string }[] = [];
  for (const id of uniqueIds) {
    const item = itemById.get(id);
    if (!item || item.source !== "bookmark" || !item.url) {
      results.set(id, toResult(id, undefined));
      continue;
    }
    // Author / listing / search pages carry no work metadata and are
    // never fetched (they live on their own explore tab).
    if (pageKindOf(item.source, item.url, item.title).kind === "nonwork") {
      results.set(id, {
        ...toResult(id, undefined),
        reason: "作者・一覧ページのためメタデータ対象外",
      });
      continue;
    }
    const hit = cachedById.get(id);
    // Cached 429/503 failures are stale by definition: refetch them.
    // So are pixiv failures cached before the embed route existed
    // (generic ページ取得失敗（HTTP 403）); new pixiv reasons are
    // prefixed pixiv and stay cached.
    const stalePixivFailure =
      hit?.status === "failed" && isPixivUrl(item.url) &&
      !(hit.reason ?? "").startsWith("pixiv");
    if (hit && !stalePixivFailure &&
        !(hit.status === "failed" && isTransientFailureReason(hit.reason))) {
      results.set(id, toResult(id, hit));
    } else toFetch.push({ id, url: item.url });
  }

  let cursor = 0;
  async function worker() {
    while (cursor < toFetch.length) {
      const item = toFetch[cursor];
      cursor += 1;
      if (!item) break;
      const parsed = isFetchableUrl(item.url);
      const outcome: Outcome = parsed
        ? await fetchMeta(parsed).catch(() => ({ ok: false as const, reason: "取得エラー" }))
        : { ok: false, reason: "URLが取得対象外" };
      const now = Date.now();
      const values = outcome.ok
        ? {
            itemId: item.id, status: "ok" as const,
            author: outcome.fields.author ?? null,
            circle: outcome.fields.circle ?? null,
            series: outcome.fields.series ?? null,
            language: outcome.fields.language ?? null,
            pageCount: outcome.fields.pageCount ?? null,
            tagsJson: JSON.stringify(cleanTags(outcome.fields.tags ?? [])),
            sourceNote: outcome.fields.sourceNote,
            reason: null, checkedAt: now,
          }
        : {
            itemId: item.id, status: "failed" as const,
            author: null, circle: null, series: null, language: null,
            pageCount: null, tagsJson: "[]", sourceNote: null,
            reason: outcome.reason, checkedAt: now,
          };
      if (!outcome.ok && isTransientFailureReason(outcome.reason)) {
        // 429/503: report without caching, so the next view retries.
        results.set(item.id, {
          id: item.id, status: "failed", author: null, circle: null,
          series: null, language: null, pageCount: null, tags: [],
          sourceNote: null, reason: outcome.reason,
        });
        continue;
      }
      await db.insert(schema.itemMetadata).values(values).onConflictDoUpdate({
        target: schema.itemMetadata.itemId,
        set: values,
      });
      const rows = await db.select().from(schema.itemMetadata)
        .where(eq(schema.itemMetadata.itemId, item.id)).limit(1);
      results.set(item.id, toResult(item.id, rows[0]));
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, toFetch.length) }, () => worker()),
  );
  return uniqueIds.map((id) => results.get(id) ?? toResult(id, undefined));
}

export async function metadataStats(
  ctx: Ctx,
  dimension?: "2d" | "3d" | "other",
): Promise<{ ok: number; failed: number; unchecked: number; total: number }> {
  const db = ctx.db<typeof schema>();
  // Author/listing/search pages are excluded from both the total and
  // the cached-status counts (see thumbnailStats).
  const rows = await db
    .select({
      url: schema.items.url, title: schema.items.title,
      status: schema.itemMetadata.status,
    })
    .from(schema.items)
    .leftJoin(schema.itemMetadata, eq(schema.itemMetadata.itemId, schema.items.id))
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

export async function topMetaTags(
  ctx: Ctx,
  limit = 30,
  dimension?: "2d" | "3d" | "other",
): Promise<{ tag: string; n: number }[]> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select({
      tagsJson: schema.itemMetadata.tagsJson,
      url: schema.items.url, title: schema.items.title,
    })
    .from(schema.itemMetadata)
    .innerJoin(schema.items, eq(schema.items.id, schema.itemMetadata.itemId))
    .where(dimension
      ? and(eq(schema.itemMetadata.status, "ok"), eq(schema.items.dimension, dimension))
      : eq(schema.itemMetadata.status, "ok"));
  const counts = new Map<string, number>();
  for (const r of rows) {
    if (pageKindOf("bookmark", r.url, r.title).kind === "nonwork") continue;
    // Canonical tags, deduped per item: an item tagged both 巨乳 and
    // big breasts counts once under 巨乳.
    for (const tag of canonicalTags(JSON.parse(r.tagsJson) as string[])) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, n]) => ({ tag, n }))
    .sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag, "ja"))
    .slice(0, limit);
}
