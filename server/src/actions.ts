import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, inArray, like, or, sql, type SQL } from "drizzle-orm";
import * as schema from "./schema";
import { SEED_BOOKMARKS, SEED_BOOKSHELF } from "./seed-data";
import {
classifyAxes,
classifyBookmark,
classifyBookshelf,
classifyPixivTag,
judgeAdultBookmark,
type Axis,
type Dimension,
} from "./classify";
import { buildDupIndex, dupWeight, normAuthorName, type DupDimension, type DupIndex, type DupRow } from "./duplicates";
import { resolveThumbnails, thumbnailStats } from "./thumbnails";
import { metadataStats, resolveMetadata, topMetaTags } from "./metadata";

// pixiv bookmark tag frequencies (2026-12-20, top tags; 系計 = combined variants).
const PIXIV_TAGS: [string, number][] = [
  ["R-18", 2536], ["オリジナル", 1637], ["女の子", 655], ["漫画", 576],
  ["崩壊スターレイル系計", 466], ["アークナイツ系計", 385], ["ゼンゼロ系計", 362],
  ["ブルーアーカイブ", 355], ["FGO系計", 348], ["おっぱい", 344], ["VTuber", 338],
  ["原神", 314], ["ウマ娘系計", 275], ["巨乳", 272], ["東方", 259], ["中出し", 246],
  ["にじさんじ", 225], ["ホロライブ系計", 217], ["拘束", 186], ["VOCALOID", 184],
  ["初音ミク", 178], ["ぱんつ", 171], ["触手", 169], ["おへそ", 161], ["百合", 139],
  ["ふともも系計", 136], ["超かぐや姫！", 134], ["ふたなり", 125], ["アグネスタキオン", 125],
  ["アズールレーン", 123], ["陰毛", 113], ["クリ責め", 108], ["腋", 108], ["水着", 107],
  ["裸足", 105], ["胡桃", 102], ["強制絶頂", 98], ["尻神様", 97], ["バニーガール", 91],
  ["VOICEROID", 88], ["乳首責め", 85], ["酒寄彩葉", 85], ["爆乳", 84], ["黒スト", 80],
  ["制服", 73], ["オナニー", 71], ["潮吹き", 67], ["アナル", 65], ["断面図", 62],
  ["結月ゆかり", 62], ["フェラ", 58], ["橘ノゾミ", 55], ["着衣巨乳", 54], ["褐色", 53],
  ["お尻", 52], ["魅惑の谷間", 52], ["艦これ", 51], ["セーラー服", 48], ["NTR", 47],
  ["眼鏡", 47],
];

type ItemRow = typeof schema.items.$inferInsert;

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function authorOf(path: string): string | null {
  const parts = path.split("/");
  if (parts[0] === "作者" && parts[1]) return parts[1];
  return null;
}

let seeding: Promise<void> | null = null;

async function ensureSeeded(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const existing = await db.select({ n: sql<number>`count(*)` }).from(schema.items);
  if ((existing[0]?.n ?? 0) > 0) return;
  if (seeding) return seeding;
  seeding = (async () => {
    const rows: ItemRow[] = [];
    for (const [title, path] of SEED_BOOKSHELF) {
      const c = classifyBookshelf(title, path);
      rows.push({
        source: "bookshelf", title, folderPath: path, author: authorOf(path),
        dimension: c.dimension, dimensionBasis: c.dimensionBasis,
        axesJson: JSON.stringify(c.axes), axisHitsJson: JSON.stringify(c.axisHits),
      });
    }
    for (const [title, url, profile, inBookshelf] of SEED_BOOKMARKS) {
      // Bookmarks: adult-related only; general sites never enter the DB.
      if (!judgeAdultBookmark(title, url).adult) continue;
      const c = classifyBookmark(title, url);
      rows.push({
        source: "bookmark", title, url, domain: domainOf(url), profile, inBookshelf,
        dimension: c.dimension, dimensionBasis: c.dimensionBasis,
        axesJson: JSON.stringify(c.axes), axisHitsJson: JSON.stringify(c.axisHits),
      });
    }
    for (const [tag, count] of PIXIV_TAGS) {
      const c = classifyPixivTag(tag);
      rows.push({
        source: "pixiv", title: tag, count,
        dimension: c.dimension, dimensionBasis: c.dimensionBasis,
        axesJson: JSON.stringify(c.axes), axisHitsJson: JSON.stringify(c.axisHits),
      });
    }
    // Chunked inserts stay under SQLite's bound-variable limit.
    for (let i = 0; i < rows.length; i += 40) {
      await db.insert(schema.items).values(rows.slice(i, i + 40));
    }
  })();
  try {
    await seeding;
  } finally {
    seeding = null;
  }
}

// The repetition index is rebuilt from all ~6.9k rows, which made every
// read action (overview / search / duplicates) heavy enough to hit the
// client's result-confirmation timeout on a slow round trip. Cache it in
// module scope, keyed by a cheap aggregate fingerprint of the items table;
// manual classification edits invalidate it explicitly below.
type DupScope = DupDimension | "all";
interface DupCacheEntry {
  fingerprint: string;
  index: DupIndex;
  lightRows: { id: number; source: string; count: number | null; axes: Axis[] }[];
}
// One index per scope: "all" only feeds the unchanged overview summary;
// explore / duplicates / rankings use the selected dimension's index so
// nothing aggregates across 2D and 3D.
const dupCache = new Map<DupScope, DupCacheEntry>();
const dupLoading = new Map<DupScope, Promise<DupCacheEntry>>();

function invalidateDupCache(): void {
  dupCache.clear();
}

async function loadDupEntry(ctx: Ctx, scope: DupScope = "all"): Promise<DupCacheEntry> {
  const db = ctx.db<typeof schema>();
  // The fingerprint covers item_metadata too: fetched metadata authors
  // feed the author entities, so new metadata must rebuild the index
  // (otherwise 作者不明 / rankings lag behind the metadata display).
  const [fpRows, metaFpRows] = await Promise.all([
    db
      .select({
        n: sql<number>`count(*)`,
        idSum: sql<number>`coalesce(sum(id),0)`,
        overriddenSum: sql<number>`coalesce(sum(overridden),0)`,
        axesLen: sql<number>`coalesce(sum(length(axes_json)),0)`,
        titleHash: sql<number>`coalesce(sum(id * length(title)),0)`,
        dimHash: sql<number>`coalesce(sum(id * (case dimension when '2d' then 1 when '3d' then 2 else 3 end)),0)`,
      })
      .from(schema.items),
    db
      .select({
        n: sql<number>`count(*)`,
        hash: sql<number>`coalesce(sum(item_id * (length(coalesce(author,'')) + length(coalesce(circle,'')) + 1)),0)`,
        checkedSum: sql<number>`coalesce(sum(checked_at),0)`,
      })
      .from(schema.itemMetadata)
      .where(eq(schema.itemMetadata.status, "ok")),
  ]);
  const fp = fpRows[0];
  const mfp = metaFpRows[0];
  const fingerprint = fp
    ? `${fp.n}:${fp.idSum}:${fp.overriddenSum}:${fp.axesLen}:${fp.titleHash}:${fp.dimHash}` +
      `:meta${mfp?.n ?? 0}:${mfp?.hash ?? 0}:${mfp?.checkedSum ?? 0}`
    : "empty";
  const cached = dupCache.get(scope);
  if (cached?.fingerprint === fingerprint) return cached;
  const loading = dupLoading.get(scope);
  if (loading) {
    const entry = await loading;
    if (entry.fingerprint === fingerprint) return entry;
  }
  const promise = (async (): Promise<DupCacheEntry> => {
    // Only the columns the index needs. Axis keyword hits are only used
    // for rows that have an axis, so the keyword scan runs for those
    // (~1.4k rows) instead of all ~6.9k; results are unchanged.
    const rows = await db
      .select({
        id: schema.items.id, source: schema.items.source, dimension: schema.items.dimension,
        title: schema.items.title,
        url: schema.items.url, domain: schema.items.domain, author: schema.items.author,
        folderPath: schema.items.folderPath, count: schema.items.count,
        inBookshelf: schema.items.inBookshelf, axesJson: schema.items.axesJson,
        metaStatus: schema.itemMetadata.status,
        metaAuthor: schema.itemMetadata.author,
        metaCircle: schema.itemMetadata.circle,
        metaSourceNote: schema.itemMetadata.sourceNote,
      })
      .from(schema.items)
      .leftJoin(schema.itemMetadata, eq(schema.itemMetadata.itemId, schema.items.id));
    const dupRows: DupRow[] = rows.map((r) => {
      const axes = JSON.parse(r.axesJson) as string[];
      const axisHits: Record<string, string[]> = {};
      if (axes.length) {
        const fresh = classifyAxes(
          r.source === "bookshelf" ? `${r.folderPath ?? ""}/${r.title}` : r.title,
        ).axisHits;
        for (const axis of axes) {
          const hits = fresh[axis as Axis];
          if (hits?.length) axisHits[axis] = hits;
        }
      }
      const metaOk = r.metaStatus === "ok";
      return {
        id: r.id, source: r.source, dimension: r.dimension,
        title: r.title, url: r.url, domain: r.domain,
        author: r.author, count: r.count, inBookshelf: r.inBookshelf,
        axes, axisHits,
        metaAuthor: metaOk ? r.metaAuthor : null,
        metaCircle: metaOk ? r.metaCircle : null,
        metaSourceNote: metaOk ? r.metaSourceNote : null,
      };
    });
    const scopedRows = scope === "all"
      ? rows
      : rows.filter((r) => r.dimension === scope);
    const entry: DupCacheEntry = {
      fingerprint,
      index: buildDupIndex(dupRows, scope),
      lightRows: scopedRows.map((r) => ({
        id: r.id, source: r.source, count: r.count,
        axes: JSON.parse(r.axesJson) as Axis[],
      })),
    };
    dupCache.set(scope, entry);
    return entry;
  })();
  dupLoading.set(scope, promise);
  try {
    return await promise;
  } finally {
    if (dupLoading.get(scope) === promise) dupLoading.delete(scope);
  }
}

async function loadDupIndex(ctx: Ctx, scope: DupScope = "all"): Promise<DupIndex> {
  return (await loadDupEntry(ctx, scope)).index;
}

const itemOut = z.object({
  id: z.number(),
  source: z.enum(["bookshelf", "bookmark", "pixiv"]),
  title: z.string(),
  url: z.string().nullable(),
  domain: z.string().nullable(),
  folderPath: z.string().nullable(),
  author: z.string().nullable(),
  profile: z.string().nullable(),
  count: z.number().nullable(),
  inBookshelf: z.boolean(),
  dimension: z.enum(["2d", "3d", "other"]),
  dimensionBasis: z.string(),
  axes: z.array(z.enum(["body", "preg", "control"])),
  axisHits: z.record(z.string(), z.array(z.string())),
  overridden: z.boolean(),
  dupScore: z.number(),
  dupBasis: z.array(z.string()),
  creator: z.string().nullable(),
  creatorBasis: z.string().nullable(),
  creatorUrl: z.string().nullable(),
  // Set only in author-group sort: the author's group within the
  // filtered result set (label, group size, 0-based position in group).
  authorGroup: z.object({
    label: z.string(), count: z.number(), pos: z.number(),
  }).nullable(),
  meta: z.object({
    status: z.enum(["ok", "failed"]),
    author: z.string().nullable(),
    circle: z.string().nullable(),
    series: z.string().nullable(),
    language: z.string().nullable(),
    pageCount: z.number().nullable(),
    tags: z.array(z.string()),
    sourceNote: z.string().nullable(),
    reason: z.string().nullable(),
  }).nullable(),
});

type MetaRow = typeof schema.itemMetadata.$inferSelect;

function metaOut(row: MetaRow | null | undefined): z.infer<typeof itemOut>["meta"] {
  if (!row) return null;
  return {
    status: row.status, author: row.author, circle: row.circle, series: row.series,
    language: row.language, pageCount: row.pageCount,
    tags: JSON.parse(row.tagsJson) as string[],
    sourceNote: row.sourceNote, reason: row.reason,
  };
}

function toOut(
  r: typeof schema.items.$inferSelect,
  dup?: DupIndex,
  meta?: MetaRow | null,
  authorGroup?: { label: string; count: number; pos: number } | null,
): z.infer<typeof itemOut> {
  const info = dup?.byId.get(r.id);
  return {
    id: r.id, source: r.source, title: r.title, url: r.url, domain: r.domain,
    folderPath: r.folderPath, author: r.author, profile: r.profile, count: r.count,
    inBookshelf: r.inBookshelf === 1, dimension: r.dimension,
    dimensionBasis: r.dimensionBasis,
    axes: JSON.parse(r.axesJson) as Axis[],
    axisHits: JSON.parse(r.axisHitsJson) as Record<string, string[]>,
    overridden: r.overridden === 1,
    dupScore: info?.score ?? 0,
    dupBasis: info?.basis ?? [],
    creator: info?.creator ?? r.author,
    creatorBasis: info?.creatorBasis ?? null,
    creatorUrl: info?.creatorUrl ?? null,
    authorGroup: authorGroup ?? null,
    meta: metaOut(meta),
  };
}

// Thumbnail blur setting: default ON, persisted once the user toggles it.
async function getBlurThumbs(ctx: Ctx): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.settings)
    .where(eq(schema.settings.key, "thumb_blur"))
    .limit(1);
  return rows[0]?.value !== "0";
}

const dimCounts = z.object({ "2d": z.number(), "3d": z.number(), other: z.number(), total: z.number() });
const axisCounts = z.object({ body: z.number(), preg: z.number(), control: z.number(), none: z.number() });


// Seed bookmark filter breakdown is static; judging 7,199 seed bookmarks
// on every overview load was pure waste.
let bookmarkFilterCache: {
  total: number; kept: number; adultDomain: number; collectionHost: number;
  keyword: number; excludedGeneral: number; excludedNoSignal: number;
} | null = null;
function bookmarkFilterStats() {
  if (bookmarkFilterCache) return bookmarkFilterCache;
  const stats = {
    total: SEED_BOOKMARKS.length, kept: 0,
    adultDomain: 0, collectionHost: 0, keyword: 0,
    excludedGeneral: 0, excludedNoSignal: 0,
  };
  for (const [title, url] of SEED_BOOKMARKS) {
    const v = judgeAdultBookmark(title, url);
    if (v.adult) {
      stats.kept += 1;
      if (v.reason === "adult-domain") stats.adultDomain += 1;
      else if (v.reason === "collection-host") stats.collectionHost += 1;
      else stats.keyword += 1;
    } else if (v.reason === "general-domain") stats.excludedGeneral += 1;
    else stats.excludedNoSignal += 1;
  }
  bookmarkFilterCache = stats;
  return stats;
}

export const Actions = {
  getOverview: defineAction({
    description: "Returns aggregate counts by source, dimension (2D/3D/other) and taste axis, plus top domains and authors.",
    request: z.object({}),
    response: z.object({
      bySource: z.record(z.string(), dimCounts),
      axesBySource: z.record(z.string(), axisCounts),
      axesWeightedBySource: z.record(z.string(), axisCounts),
      weightedTotalsBySource: z.record(z.string(), z.number()),
      dupStats: z.object({ scoredItems: z.number(), totalItems: z.number() }),
      pixivTagTotal: z.number(),
      topDomains: z.array(z.object({ domain: z.string(), n: z.number(), d2: z.number(), d3: z.number(), other: z.number() })),
      topAuthors: z.array(z.object({ author: z.string(), n: z.number() })),
      overriddenCount: z.number(),
      bookmarkFilter: z.object({
        total: z.number(), kept: z.number(),
        adultDomain: z.number(), collectionHost: z.number(), keyword: z.number(),
        excludedGeneral: z.number(), excludedNoSignal: z.number(),
      }),
      thumbStats: z.object({
        ok: z.number(), failed: z.number(), unchecked: z.number(), total: z.number(),
      }),
      blurThumbs: z.boolean(),
      metaStats: z.object({
        ok: z.number(), failed: z.number(), unchecked: z.number(), total: z.number(),
      }),
      topTags: z.array(z.object({ tag: z.string(), n: z.number() })),
      allDomains: z.array(z.object({ domain: z.string(), n: z.number() })),
      // Per-dimension data for the separated explore / rankings views
      // inside the overview frame. Domains, tags and fetch stats here
      // count only that dimension's items.
      dimensionSplit: z.record(z.string(), z.object({
        total: z.number(),
        bookmarkTotal: z.number(),
        domains: z.array(z.object({ domain: z.string(), n: z.number() })),
        topTags: z.array(z.object({ tag: z.string(), n: z.number() })),
        thumbStats: z.object({
          ok: z.number(), failed: z.number(), unchecked: z.number(), total: z.number(),
        }),
        metaStats: z.object({
          ok: z.number(), failed: z.number(), unchecked: z.number(), total: z.number(),
        }),
      })),
    }),
    async handler(ctx) {
      await ensureSeeded(ctx);
      const db = ctx.db<typeof schema>();
      // All aggregates are independent: run them concurrently instead of
      // stacking ~15 sequential round trips, which is what pushed this
      // action past the client's result-confirmation timeout.
      const dims = ["2d", "3d", "other"] as const;
      const [
        dimRows, axesRows, pixivRows, domainRows, authorRows, overridden,
        dupEntry, thumbStats, blurThumbs, metaStats, topTags,
        splitThumbStats, splitMetaStats, splitTopTags,
      ] = await Promise.all([
        db
          .select({ source: schema.items.source, dimension: schema.items.dimension, n: sql<number>`count(*)` })
          .from(schema.items)
          .groupBy(schema.items.source, schema.items.dimension),
        db
          .select({
            source: schema.items.source,
            body: sql<number>`sum(case when axes_json like '%"body"%' then 1 else 0 end)`,
            preg: sql<number>`sum(case when axes_json like '%"preg"%' then 1 else 0 end)`,
            control: sql<number>`sum(case when axes_json like '%"control"%' then 1 else 0 end)`,
            none: sql<number>`sum(case when axes_json = '[]' then 1 else 0 end)`,
          })
          .from(schema.items)
          .groupBy(schema.items.source),
        db
          .select({ total: sql<number>`coalesce(sum(count),0)` })
          .from(schema.items)
          .where(eq(schema.items.source, "pixiv")),
        // One domain query serves both topDomains (first 30) and allDomains.
        db
          .select({
            domain: schema.items.domain,
            n: sql<number>`count(*)`,
            d2: sql<number>`sum(case when dimension='2d' then 1 else 0 end)`,
            d3: sql<number>`sum(case when dimension='3d' then 1 else 0 end)`,
            other: sql<number>`sum(case when dimension='other' then 1 else 0 end)`,
          })
          .from(schema.items)
          .where(eq(schema.items.source, "bookmark"))
          .groupBy(schema.items.domain)
          .orderBy(desc(sql`count(*)`)),
        db
          .select({ author: schema.items.author, n: sql<number>`count(*)` })
          .from(schema.items)
          .where(eq(schema.items.source, "bookshelf"))
          .groupBy(schema.items.author)
          .orderBy(desc(sql`count(*)`))
          .limit(30),
        db
          .select({ n: sql<number>`count(*)` })
          .from(schema.items)
          .where(eq(schema.items.overridden, 1)),
        loadDupEntry(ctx),
        thumbnailStats(ctx),
        getBlurThumbs(ctx),
        metadataStats(ctx),
        topMetaTags(ctx),
        Promise.all(dims.map((d) => thumbnailStats(ctx, d))),
        Promise.all(dims.map((d) => metadataStats(ctx, d))),
        Promise.all(dims.map((d) => topMetaTags(ctx, 30, d))),
      ]);
      const bySource: Record<string, z.infer<typeof dimCounts>> = {};
      for (const r of dimRows) {
        const cur = bySource[r.source] ?? { "2d": 0, "3d": 0, other: 0, total: 0 };
        cur[r.dimension] += r.n;
        cur.total += r.n;
        bySource[r.source] = cur;
      }
      const axesBySource: Record<string, z.infer<typeof axisCounts>> = {};
      for (const source of ["bookshelf", "bookmark", "pixiv"] as const) {
        const r = axesRows.find((row) => row.source === source);
        axesBySource[source] = {
          body: r?.body ?? 0, preg: r?.preg ?? 0, control: r?.control ?? 0, none: r?.none ?? 0,
        };
      }
      // Duplicate-weighted axes: each item weighs 1 + score/4 (pixiv tags
      // weigh by tag frequency, since frequency itself is the repetition).
      const dup = dupEntry.index;
      const axesWeightedBySource: Record<string, z.infer<typeof axisCounts>> = {};
      const weightedTotalsBySource: Record<string, number> = {};
      for (const source of ["bookshelf", "bookmark", "pixiv"] as const) {
        const acc = { body: 0, preg: 0, control: 0, none: 0 };
        let weightTotal = 0;
        for (const r of dupEntry.lightRows) {
          if (r.source !== source) continue;
          const w = source === "pixiv"
            ? (r.count ?? 0)
            : dupWeight(dup.byId.get(r.id)?.score ?? 0);
          weightTotal += w;
          if (!r.axes.length) acc.none += w;
          for (const axis of r.axes) acc[axis] += w;
        }
        weightedTotalsBySource[source] = Math.round(weightTotal);
        axesWeightedBySource[source] = {
          body: Math.round(acc.body), preg: Math.round(acc.preg),
          control: Math.round(acc.control), none: Math.round(acc.none),
        };
      }
      const domains = domainRows.filter(
        (r): r is typeof r & { domain: string } => !!r.domain);
      return {
        bySource,
        bookmarkFilter: bookmarkFilterStats(),
        axesBySource,
        axesWeightedBySource,
        weightedTotalsBySource,
        dupStats: {
          scoredItems: dup.stats.scoredItems,
          totalItems: dup.stats.totalItems,
        },
        pixivTagTotal: pixivRows[0]?.total ?? 0,
        topDomains: domains.slice(0, 30)
          .map((r) => ({ domain: r.domain, n: r.n, d2: r.d2, d3: r.d3, other: r.other })),
        topAuthors: authorRows
          .filter((r): r is typeof r & { author: string } => !!r.author)
          .map((r) => ({ author: r.author, n: r.n })),
        overriddenCount: overridden[0]?.n ?? 0,
        thumbStats,
        blurThumbs,
        metaStats,
        topTags,
        allDomains: domains.map((r) => ({ domain: r.domain, n: r.n })),
        dimensionSplit: Object.fromEntries(dims.map((d, i) => {
          const key = d === "2d" ? "d2" : d === "3d" ? "d3" : "other";
          const splitDomains = domains
            .map((r) => ({ domain: r.domain, n: r[key] }))
            .filter((r) => r.n > 0)
            .sort((a, b) => b.n - a.n);
          return [d, {
            total: Object.values(bySource).reduce((sum, c) => sum + c[d], 0),
            bookmarkTotal: bySource.bookmark?.[d] ?? 0,
            domains: splitDomains,
            topTags: splitTopTags[i] ?? [],
            thumbStats: splitThumbStats[i] ?? { ok: 0, failed: 0, unchecked: 0, total: 0 },
            metaStats: splitMetaStats[i] ?? { ok: 0, failed: 0, unchecked: 0, total: 0 },
          }];
        })),
      };
    },
  }),

  searchItems: defineAction({
    description: "Searches and filters collection items by text (including fetched metadata author/circle/series/tags), source, dimension, axis, domain, author or metadata tag, paginated; author sort groups items by author entity, most-bookmarked authors first, unknown authors last, and reports unchecked items whose author metadata can still be fetched.",
    request: z.object({
      query: z.string().max(200).default(""),
      source: z.enum(["all", "bookshelf", "bookmark", "pixiv"]).default("all"),
      // The selected dimension container; items outside it never mix in.
      dimension: z.enum(["2d", "3d", "other"]).default("2d"),
      axis: z.enum(["all", "body", "preg", "control", "none"]).default("all"),
      domains: z.array(z.string().max(200)).max(40).default([]),
      author: z.string().max(200).default(""),
      tag: z.string().max(80).default(""),
      sort: z.enum(["source", "title", "count", "dup", "author"]).default("source"),
      dupOnly: z.boolean().default(false),
      page: z.number().int().min(0).default(0),
      pageSize: z.number().int().min(1).max(100).default(50),
    }),
    response: z.object({
      items: z.array(itemOut),
      total: z.number(),
      // Author sort only: bookmark items in the filtered set whose
      // author is still unknown and whose metadata was never fetched.
      // The client fetches these (resolveMetadata) and re-sorts, so
      // grouping improves as authors are resolved. Empty otherwise.
      authorFetch: z.object({
        uncheckedIds: z.array(z.number()),
        uncheckedTotal: z.number(),
      }),
    }),
    async handler(ctx, args) {
      await ensureSeeded(ctx);
      const db = ctx.db<typeof schema>();
      const conds: SQL[] = [];
      if (args.source !== "all") conds.push(eq(schema.items.source, args.source));
      conds.push(eq(schema.items.dimension, args.dimension));
      if (args.axis === "none") conds.push(eq(schema.items.axesJson, "[]"));
      else if (args.axis !== "all") conds.push(like(schema.items.axesJson, `%"${args.axis}"%`));
      if (args.domains.length) {
        conds.push(inArray(schema.items.domain, args.domains));
      }
      if (args.tag) {
        // Exact tag match inside the JSON array (quotes delimit entries).
        conds.push(like(schema.itemMetadata.tagsJson, `%"${args.tag.replace(/[%_"]/g, "")}"%`));
      }
      // author filtering is entity-aware (cross-source merged authors) and
      // handled in the in-memory path below; "__unknown__" = 作者不明 only.
      const q = args.query.trim();
      if (q) {
        const pat = `%${q.replace(/[%_]/g, "")}%`;
        const textCond = or(
          like(schema.items.title, pat),
          like(schema.items.folderPath, pat),
          like(schema.items.author, pat),
          like(schema.items.domain, pat),
          like(schema.itemMetadata.author, pat),
          like(schema.itemMetadata.circle, pat),
          like(schema.itemMetadata.series, pat),
          like(schema.itemMetadata.tagsJson, pat),
        );
        if (textCond) conds.push(textCond);
      }
      const where = conds.length ? and(...conds) : undefined;
      const dup = await loadDupIndex(ctx, args.dimension);
      if (args.sort === "dup" || args.sort === "author" || args.dupOnly || args.author) {
        // Score order / duplicate filter need the repetition index, so the
        // filtered set is scored and sliced in memory (~6.8k rows max).
        const all = await db
          .select({ item: schema.items, meta: schema.itemMetadata })
          .from(schema.items)
          .leftJoin(schema.itemMetadata, eq(schema.itemMetadata.itemId, schema.items.id))
          .where(where);
        let authorIds: Set<number> | null = null;
        if (args.author && args.author !== "__unknown__") {
          const key = dup.entityByNorm.get(normAuthorName(args.author))
            ?? dup.entityByNorm.get(args.author);
          authorIds = key ? (dup.entityItemIds.get(key) ?? new Set()) : new Set();
        }
        const scored = all
          .map(({ item: r, meta }) => ({ r, meta, score: dup.byId.get(r.id)?.score ?? 0 }))
          .filter((x) => !args.dupOnly || x.score > 0)
          .filter((x) => {
            if (!args.author) return true;
            if (args.author === "__unknown__") {
              return x.r.source !== "pixiv" && !dup.byId.get(x.r.id)?.creator;
            }
            return authorIds?.has(x.r.id) ?? false;
          });
        // Author-group sort: group by author entity (metadata authors
        // included via the dup index), groups ordered by how many of
        // the filtered items that author has — most-bookmarked first —
        // then author name; items inside a group by title. Items with
        // no known author collect in one 作者不明 group at the end.
        let authorFetch = { uncheckedIds: [] as number[], uncheckedTotal: 0 };
        const groupById = new Map<number, { label: string; count: number; pos: number }>();
        if (args.sort === "author") {
          const groupOf = (id: number) => {
            const info = dup.byId.get(id);
            return info?.entityKey
              ? { key: info.entityKey, label: info.creator ?? "作者不明" }
              : null;
          };
          const counts = new Map<string, { label: string; n: number }>();
          let unknownN = 0;
          const unchecked: number[] = [];
          for (const x of scored) {
            const g = groupOf(x.r.id);
            if (g) {
              const cur = counts.get(g.key) ?? { label: g.label, n: 0 };
              cur.n += 1;
              counts.set(g.key, cur);
            } else {
              unknownN += 1;
              // Author still resolvable: bookmark whose page metadata
              // was never fetched (work pages carry the author).
              if (x.r.source === "bookmark" && !x.meta) unchecked.push(x.r.id);
            }
          }
          authorFetch = {
            uncheckedIds: unchecked.slice(0, 60),
            uncheckedTotal: unchecked.length,
          };
          scored.sort((a, b) => {
            const ga = groupOf(a.r.id);
            const gb = groupOf(b.r.id);
            if (!ga && !gb) return a.r.title.localeCompare(b.r.title, "ja");
            if (!ga) return 1;
            if (!gb) return -1;
            if (ga.key !== gb.key) {
              const byCount = (counts.get(gb.key)?.n ?? 0) - (counts.get(ga.key)?.n ?? 0);
              if (byCount) return byCount;
              const byLabel = ga.label.localeCompare(gb.label, "ja");
              if (byLabel) return byLabel;
              return ga.key.localeCompare(gb.key);
            }
            return a.r.title.localeCompare(b.r.title, "ja");
          });
          const posByKey = new Map<string, number>();
          for (const x of scored) {
            const g = groupOf(x.r.id);
            const key = g?.key ?? "__unknown__";
            const pos = posByKey.get(key) ?? 0;
            posByKey.set(key, pos + 1);
            groupById.set(x.r.id, {
              label: g?.label ?? "作者不明",
              count: g ? (counts.get(g.key)?.n ?? 1) : unknownN,
              pos,
            });
          }
        }
        if (args.sort === "dup") {
          scored.sort((a, b) => b.score - a.score || a.r.title.localeCompare(b.r.title, "ja"));
        } else if (args.sort === "title") {
          scored.sort((a, b) => a.r.title.localeCompare(b.r.title, "ja"));
        } else if (args.sort === "count") {
          scored.sort((a, b) => (b.r.count ?? 0) - (a.r.count ?? 0)
            || a.r.title.localeCompare(b.r.title, "ja"));
        } else if (args.sort === "source") {
          scored.sort((a, b) =>
            a.r.source.localeCompare(b.r.source) || a.r.title.localeCompare(b.r.title, "ja"));
        }
        // sort === "author" was already ordered above.
        const pageRows = scored.slice(
          args.page * args.pageSize, (args.page + 1) * args.pageSize);
        return {
          items: pageRows.map((x) => toOut(x.r, dup, x.meta, groupById.get(x.r.id) ?? null)),
          total: scored.length,
          authorFetch,
        };
      }
      const totalRows = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.items)
        .leftJoin(schema.itemMetadata, eq(schema.itemMetadata.itemId, schema.items.id))
        .where(where);
      const order =
        args.sort === "title"
          ? [asc(schema.items.title)]
          : args.sort === "count"
            ? [desc(schema.items.count), asc(schema.items.title)]
            : [asc(schema.items.source), desc(schema.items.count), asc(schema.items.title)];
      const rows = await db
        .select({ item: schema.items, meta: schema.itemMetadata })
        .from(schema.items)
        .leftJoin(schema.itemMetadata, eq(schema.itemMetadata.itemId, schema.items.id))
        .where(where)
        .orderBy(...order)
        .limit(args.pageSize)
        .offset(args.page * args.pageSize);
      return {
        items: rows.map(({ item, meta }) => toOut(item, dup, meta)),
        total: totalRows[0]?.n ?? 0,
        authorFetch: { uncheckedIds: [], uncheckedTotal: 0 },
      };
    },
  }),

  updateItem: defineAction({
    description: "Manually overrides an item's dimension and/or taste axes; the override persists.",
    request: z.object({
      id: z.number().int().positive(),
      dimension: z.enum(["2d", "3d", "other"]),
      axes: z.array(z.enum(["body", "preg", "control"])).max(3),
    }),
    response: z.object({ item: itemOut }),
    async handler(ctx, args) {
      await ensureSeeded(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.items).where(eq(schema.items.id, args.id)).limit(1);
      const cur = rows[0];
      if (!cur) throw new Error("項目が見つかりません");
      const basis = cur.dimensionBasis.replace(/（手動修正）$/, "") + "（手動修正）";
      await db
        .update(schema.items)
        .set({
          dimension: args.dimension as Dimension,
          axesJson: JSON.stringify(args.axes),
          dimensionBasis: basis,
          overridden: 1,
        })
        .where(eq(schema.items.id, args.id));
      invalidateDupCache();
      ctx.invalidateQueries();
      const after = await db.select().from(schema.items).where(eq(schema.items.id, args.id)).limit(1);
      const row = after[0];
      if (!row) throw new Error("項目が見つかりません");
      return { item: toOut(row, await loadDupIndex(ctx, row.dimension)) };
    },
  }),

  resetItem: defineAction({
    description: "Clears a manual override and re-runs the automatic classification for one item.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ item: itemOut }),
    async handler(ctx, args) {
      await ensureSeeded(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.items).where(eq(schema.items.id, args.id)).limit(1);
      const cur = rows[0];
      if (!cur) throw new Error("項目が見つかりません");
      const c =
        cur.source === "bookmark"
          ? classifyBookmark(cur.title, cur.url ?? "")
          : cur.source === "bookshelf"
            ? classifyBookshelf(cur.title, cur.folderPath ?? "")
            : classifyPixivTag(cur.title);
      await db
        .update(schema.items)
        .set({
          dimension: c.dimension,
          dimensionBasis: c.dimensionBasis,
          axesJson: JSON.stringify(c.axes),
          axisHitsJson: JSON.stringify(c.axisHits),
          overridden: 0,
        })
        .where(eq(schema.items.id, args.id));
      invalidateDupCache();
      ctx.invalidateQueries();
      const after = await db.select().from(schema.items).where(eq(schema.items.id, args.id)).limit(1);
      const row = after[0];
      if (!row) throw new Error("項目が見つかりません");
      return { item: toOut(row, await loadDupIndex(ctx, row.dimension)) };
    },
  }),
  resolveThumbnails: defineAction({
    description: "Returns cover thumbnails for bookmark items, fetching and caching each page's preview-image metadata (og:image etc.; hitomi/nozomi covers come from galleryinfo's first file, largest thumbnail variant; kemono covers come from the pawchive preview thumbnail of the post's first image, skipping an extreme wide-banner first candidate for the next) on first request; failures are cached with a reason.",
    request: z.object({
      ids: z.array(z.number().int().positive()).max(60),
      force: z.boolean().default(false),
    }),
    response: z.object({
      thumbs: z.array(z.object({
        id: z.number(),
        status: z.enum(["ok", "failed", "na"]),
        url: z.string().nullable(),
        reason: z.string().nullable(),
      })),
    }),
    async handler(ctx, args) {
      await ensureSeeded(ctx);
      const thumbs = await resolveThumbnails(ctx, args.ids, args.force);
      return { thumbs };
    },
  }),

  resolveMetadata: defineAction({
    description: "Returns page metadata (author/circle/series/tags/language/page count) for bookmark items, fetching and caching it from metadata endpoints or page meta tags on first request; failures are cached with a reason, and fetched authors/circles feed creator display, author filtering and rankings so they are never 作者不明. Page-body images are never fetched.",
    request: z.object({
      ids: z.array(z.number().int().positive()).max(60),
      force: z.boolean().default(false),
    }),
    response: z.object({
      metas: z.array(z.object({
        id: z.number(),
        status: z.enum(["ok", "failed", "na"]),
        author: z.string().nullable(),
        circle: z.string().nullable(),
        series: z.string().nullable(),
        language: z.string().nullable(),
        pageCount: z.number().nullable(),
        tags: z.array(z.string()),
        sourceNote: z.string().nullable(),
        reason: z.string().nullable(),
      })),
    }),
    async handler(ctx, args) {
      await ensureSeeded(ctx);
      return { metas: await resolveMetadata(ctx, args.ids, args.force) };
    },
  }),

  setBlurThumbs: defineAction({
    description: "Persists the thumbnail blur setting (default on) so the user's choice survives reloads and devices.",
    request: z.object({ blur: z.boolean() }),
    response: z.object({ blurThumbs: z.boolean() }),
    async handler(ctx, args) {
      await ensureSeeded(ctx);
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.settings)
        .values({ key: "thumb_blur", value: args.blur ? "1" : "0" })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: args.blur ? "1" : "0" },
        });
      ctx.invalidateQueries();
      return { blurThumbs: args.blur };
    },
  }),

  getDuplicates: defineAction({
    description: "Returns repetition rankings within one dimension only (2D, 3D or other): same-title groups, author/series repetition (including fetched metadata authors/circles merged with title/URL extraction), and domain+keyword repetition, with generic-template titles excluded and reported separately; nothing aggregates across dimensions.",
    request: z.object({
      dimension: z.enum(["2d", "3d", "other"]).default("2d"),
    }),
    response: z.object({
      dimension: z.enum(["2d", "3d", "other"]),
      dimensionCounts: z.object({ "2d": z.number(), "3d": z.number(), other: z.number() }),
      titleGroups: z.array(z.object({
        label: z.string(), query: z.string(), n: z.number(),
        bookshelfN: z.number(), bookmarkN: z.number(),
      })),
      creatorGroups: z.array(z.object({
        label: z.string(), aliases: z.array(z.string()),
        n: z.number(), bookshelfN: z.number(), bookmarkN: z.number(),
        domains: z.array(z.object({ domain: z.string(), n: z.number() })),
      })),
      bookmarkCreatorGroups: z.array(z.object({
        label: z.string(), aliases: z.array(z.string()),
        n: z.number(), bookshelfN: z.number(), bookmarkN: z.number(),
        domains: z.array(z.object({ domain: z.string(), n: z.number() })),
      })),
      domainKeywordGroups: z.array(z.object({
        domain: z.string(), keyword: z.string(), n: z.number(), domainTotal: z.number(),
      })),
      stats: z.object({
        totalItems: z.number(),
        scoredItems: z.number(),
        genericTitleItems: z.number(),
        genericExamples: z.array(z.object({ title: z.string(), n: z.number() })),
        templateKeywordExample: z.object({
          domain: z.string(), keyword: z.string(), n: z.number(), domainTotal: z.number(),
        }).nullable(),
        authorKnownBookmark: z.number(),
        authorUnknownBookmark: z.number(),
        authorKnownBookshelf: z.number(),
        authorUnknownBookshelf: z.number(),
        unknownByDomain: z.array(z.object({
          domain: z.string(), n: z.number(), total: z.number(),
        })),
      }),
    }),
    async handler(ctx, args) {
      await ensureSeeded(ctx);
      const db = ctx.db<typeof schema>();
      const [dup, dimRows] = await Promise.all([
        loadDupIndex(ctx, args.dimension),
        db
          .select({ dimension: schema.items.dimension, n: sql<number>`count(*)` })
          .from(schema.items)
          .groupBy(schema.items.dimension),
      ]);
      const dimensionCounts = { "2d": 0, "3d": 0, other: 0 };
      for (const r of dimRows) dimensionCounts[r.dimension] += r.n;
      return {
        dimension: args.dimension,
        dimensionCounts,
        titleGroups: dup.titleGroups,
        // Author aggregation is a 2D-side item only.
        creatorGroups: args.dimension === "2d" ? dup.creatorGroups : [],
        bookmarkCreatorGroups: args.dimension === "2d" ? dup.bookmarkCreatorGroups : [],
        domainKeywordGroups: dup.domainKeywordGroups,
        stats: dup.stats,
      };
    },
  }),
} satisfies ActionsModule;
