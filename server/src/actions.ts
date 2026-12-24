import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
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
import { buildDupIndex, dupWeight, extractCreatorName, normAuthorName, type DupDimension, type DupIndex, type DupRow } from "./duplicates";
import { bookshelfThumbStats, importBookshelfThumbs, resolveThumbnails, thumbnailStats } from "./thumbnails";
import { metadataStats, resolveMetadata, topMetaTags } from "./metadata";
import { pageKindOf, type PageKind } from "./pagekind";
import { canonicalTag, canonicalTags, isKnownTag, tagAliases } from "./tags";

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

// Axis taxonomy v4 (2026-12-24): axes redesigned from each dimension's
// actual tag/title distribution with separate 2D/3D axis sets (see
// classify.ts). Classification text is title/path plus fetched page
// metadata tags, so a work/video page's own tags drive its axes and
// the matched tag/keyword is stored as the reason. Existing rows are
// reclassified once under the new taxonomy; manual overrides
// (overridden = 1) are never touched.
// v6 (2026-12-24): Japanese and English tags are one canonical tag
// (tags.ts) — reason hits, metadata tags, counts, filters and search
// all use the Japanese name, deduped per item. Existing rows
// reclassify once under v6; manual overrides keep their axes and
// their stored hits are canonicalized on display. v7 drops the
// 6-hit cap so sub-tag counts cover every matched tag; v8 adds
// plural spellings (collars, bunny girls, …) as the same tag.
const AXIS_TAXONOMY_VERSION = "8";
let reclassifying: Promise<void> | null = null;

function axisText(
  source: string, title: string, folderPath: string | null,
  metaStatus: string | null, metaTagsJson: string | null,
): string {
  const base = source === "bookshelf" ? `${folderPath ?? ""}/${title}` : title;
  if (metaStatus !== "ok" || !metaTagsJson) return base;
  try {
    // Canonical tags join the classification text, so a metadata tag
    // written オナ / jk / 自慰 classifies exactly like オナニー / JK.
    const tags = canonicalTags(JSON.parse(metaTagsJson) as string[]);
    return `${base} ${tags.join(" ")}`;
  } catch {
    return base;
  }
}

// Recompute axes for non-overridden items (all, or only the given ids
// after their metadata was fetched). Returns how many rows changed.
async function refreshAxes(ctx: Ctx, onlyIds?: number[]): Promise<number> {
  const db = ctx.db<typeof schema>();
  const items = await db
    .select({
      id: schema.items.id, source: schema.items.source,
      dimension: schema.items.dimension,
      title: schema.items.title, folderPath: schema.items.folderPath,
      axesJson: schema.items.axesJson, axisHitsJson: schema.items.axisHitsJson,
      metaStatus: schema.itemMetadata.status,
      metaTagsJson: schema.itemMetadata.tagsJson,
    })
    .from(schema.items)
    .leftJoin(schema.itemMetadata, eq(schema.itemMetadata.itemId, schema.items.id))
    .where(onlyIds?.length
      ? and(eq(schema.items.overridden, 0), inArray(schema.items.id, onlyIds))
      : eq(schema.items.overridden, 0));
  const updates: BatchItem<"sqlite">[] = [];
  for (const r of items) {
    const { axes, axisHits } = classifyAxes(
      axisText(r.source, r.title, r.folderPath, r.metaStatus, r.metaTagsJson),
      r.dimension,
    );
    const axesJson = JSON.stringify(axes);
    const axisHitsJson = JSON.stringify(axisHits);
    if (axesJson === r.axesJson && axisHitsJson === r.axisHitsJson) continue;
    updates.push(
      db.update(schema.items)
        .set({ axesJson, axisHitsJson })
        .where(eq(schema.items.id, r.id)),
    );
  }
  for (let i = 0; i < updates.length; i += 100) {
    const chunk = updates.slice(i, i + 100);
    const [first, ...rest] = chunk;
    if (first) await db.batch([first, ...rest]);
  }
  if (updates.length) invalidateDupCache();
  return updates.length;
}

async function ensureAxisTaxonomy(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.settings)
    .where(eq(schema.settings.key, "axis_taxonomy_version"))
    .limit(1);
  if (rows[0]?.value === AXIS_TAXONOMY_VERSION) return;
  if (reclassifying) return reclassifying;
  reclassifying = (async () => {
    await refreshAxes(ctx);
    await db
      .insert(schema.settings)
      .values({ key: "axis_taxonomy_version", value: AXIS_TAXONOMY_VERSION })
      .onConflictDoUpdate({
        target: schema.settings.key,
        set: { value: AXIS_TAXONOMY_VERSION },
      });
  })();
  try {
    await reclassifying;
  } finally {
    reclassifying = null;
  }
}

async function ensureSeeded(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const existing = await db.select({ n: sql<number>`count(*)` }).from(schema.items);
  if ((existing[0]?.n ?? 0) > 0) {
    await ensureAxisTaxonomy(ctx);
    return;
  }
  if (seeding) {
    await seeding;
    await ensureAxisTaxonomy(ctx);
    return;
  }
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
  await ensureAxisTaxonomy(ctx);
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
  lightRows: { id: number; source: string; dimension: Dimension; count: number | null; axes: Axis[] }[];
  // Author / listing / search pages excluded from this scope's
  // aggregation so they are never counted as works.
  nonworkExcluded: number;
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
        metaTagsJson: schema.itemMetadata.tagsJson,
      })
      .from(schema.items)
      .leftJoin(schema.itemMetadata, eq(schema.itemMetadata.itemId, schema.items.id));
    // Non-work bookmark pages (author / listing / search) never enter
    // the repetition index or the axis aggregates: they are not works.
    const isNonwork = (r: (typeof rows)[number]) =>
      pageKindOf(r.source, r.url, r.title).kind === "nonwork";
    const workRows = rows.filter((r) => !isNonwork(r));
    const dupRows: DupRow[] = workRows.map((r) => {
      const axes = JSON.parse(r.axesJson) as string[];
      const axisHits: Record<string, string[]> = {};
      if (axes.length) {
        const fresh = classifyAxes(
          axisText(r.source, r.title, r.folderPath, r.metaStatus, r.metaTagsJson),
          r.dimension,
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
      ? workRows
      : workRows.filter((r) => r.dimension === scope);
    const entry: DupCacheEntry = {
      fingerprint,
      index: buildDupIndex(dupRows, scope),
      lightRows: scopedRows.map((r) => ({
        id: r.id, source: r.source, dimension: r.dimension, count: r.count,
        axes: JSON.parse(r.axesJson) as Axis[],
      })),
      nonworkExcluded: rows.filter(
        (r) => isNonwork(r) && (scope === "all" || r.dimension === scope),
      ).length,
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
  axes: z.array(z.enum(["d2-body", "d2-preg", "d2-control", "d2-reaction", "d2-attr", "d3-reaction", "d3-body", "d3-amateur", "d3-voyeur", "d3-attr", "d3-scenario", "d3-control", "body", "preg", "reaction", "voyeur", "control"])),
  axisHits: z.record(z.string(), z.array(z.string())),
  overridden: z.boolean(),
  // work = 作品・投稿・動画ページ, nonwork = 作者・一覧・検索ページ,
  // unknown = URL形式から判定できないブックマーク。
  pageKind: z.enum(["work", "nonwork", "unknown"]),
  pageKindBasis: z.string(),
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
    tags: canonicalTags(JSON.parse(row.tagsJson) as string[]),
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
  const kind = pageKindOf(r.source, r.url, r.title);
  // Author/listing pages are outside the repetition index, but an
  // author page still carries its author's name in the URL/title.
  const pageCreator = !info?.creator && kind.kind === "nonwork"
    ? extractCreatorName(r)
    : null;
  return {
    id: r.id, source: r.source, title: r.title, url: r.url, domain: r.domain,
    folderPath: r.folderPath, author: r.author, profile: r.profile, count: r.count,
    inBookshelf: r.inBookshelf === 1, dimension: r.dimension,
    dimensionBasis: r.dimensionBasis,
    axes: JSON.parse(r.axesJson) as Axis[],
    // Stored hits of manual overrides may predate canonical tags;
    // display always shows the common Japanese tag, deduped.
    axisHits: Object.fromEntries(
      Object.entries(JSON.parse(r.axisHitsJson) as Record<string, string[]>)
        .map(([axis, hits]) => [axis, canonicalTags(hits)]),
    ),
    overridden: r.overridden === 1,
    pageKind: kind.kind,
    pageKindBasis: kind.basis,
    dupScore: info?.score ?? 0,
    dupBasis: info?.basis ?? [],
    creator: info?.creator ?? pageCreator?.name ?? r.author,
    creatorBasis: info?.creatorBasis ?? pageCreator?.basis ?? null,
    creatorUrl: info?.creatorUrl ?? (pageCreator ? r.url : null),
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
const axisCounts = z.record(z.string(), z.number());
const pageKindCounts = z.object({
  work: z.number(), nonwork: z.number(), unknown: z.number(),
});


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
    description: "Returns aggregate counts by source, dimension (2D/3D/other), taste axis and bookmark page kind (work pages vs author/listing/search pages vs unknown), plus top domains and authors; author/listing pages are excluded from axis and duplicate aggregation so they are never counted as works.",
    request: z.object({}),
    response: z.object({
      bySource: z.record(z.string(), dimCounts),
      // Axis counts per dimension x source (2D/3D axis sets differ;
      // never aggregated across dimensions). Keys are axis ids + none.
      axesByDimSource: z.record(z.string(), z.record(z.string(), axisCounts)),
      axesWeightedByDimSource: z.record(z.string(), z.record(z.string(), axisCounts)),
      weightedTotalsByDimSource: z.record(z.string(), z.record(z.string(), z.number())),
      totalsByDimSource: z.record(z.string(), z.record(z.string(), z.number())),
      dupStats: z.object({ scoredItems: z.number(), totalItems: z.number(), nonworkExcluded: z.number() }),
      pageKindCounts,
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
      // Imported bookshelf covers (files live on the user's PC; covers
      // are imported through the UI, never fetched).
      bookshelfThumbStats: z.object({ ok: z.number(), total: z.number() }),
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
        // Bookmark page-kind breakdown inside this dimension, and the
        // domain counts split by page kind (the explore site picker
        // follows the selected work / author-listing / unknown tab).
        pageKindCounts,
        domainsByKind: z.record(z.string(), z.array(z.object({
          domain: z.string(), n: z.number(),
        }))),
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
        dimRows, bookmarkKindRows, pixivRows, domainRows, authorRows, overridden,
        dupEntry, thumbStats, bookshelfThumbs, blurThumbs, metaStats, topTags,
        splitThumbStats, splitMetaStats, splitTopTags,
      ] = await Promise.all([
        db
          .select({ source: schema.items.source, dimension: schema.items.dimension, n: sql<number>`count(*)` })
          .from(schema.items)
          .groupBy(schema.items.source, schema.items.dimension),
        // Bookmark page-kind scan: work vs author/listing/search vs
        // unknown, per dimension and domain.
        db
          .select({
            dimension: schema.items.dimension, url: schema.items.url,
            title: schema.items.title, domain: schema.items.domain,
          })
          .from(schema.items)
          .where(eq(schema.items.source, "bookmark")),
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
        bookshelfThumbStats(ctx),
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
      // Page-kind breakdown of bookmarks (global + per dimension) and
      // domain counts per kind. Author/listing pages are reported
      // separately here and excluded from the axis aggregates below.
      const kindTotals: Record<PageKind, number> = { work: 0, nonwork: 0, unknown: 0 };
      const kindByDim = new Map<string, Record<PageKind, number>>();
      const domainsByDimKind = new Map<string, Map<PageKind, Map<string, number>>>();
      for (const d of dims) {
        kindByDim.set(d, { work: 0, nonwork: 0, unknown: 0 });
        domainsByDimKind.set(d, new Map([
          ["work", new Map()], ["nonwork", new Map()], ["unknown", new Map()],
        ]));
      }
      for (const r of bookmarkKindRows) {
        const kind = pageKindOf("bookmark", r.url, r.title).kind;
        kindTotals[kind] += 1;
        const byDim = kindByDim.get(r.dimension);
        if (byDim) byDim[kind] += 1;
        if (r.domain) {
          const byDomain = domainsByDimKind.get(r.dimension)?.get(kind);
          if (byDomain) byDomain.set(r.domain, (byDomain.get(r.domain) ?? 0) + 1);
        }
      }
      // Axis counts come from the dup entry's light rows, which already
      // exclude non-work bookmark pages. Per dimension x source: the
      // 2D and 3D axis sets are different and never merged.
      const dup = dupEntry.index;
      const axesByDimSource: Record<string, Record<string, Record<string, number>>> = {};
      const axesWeightedByDimSource: Record<string, Record<string, Record<string, number>>> = {};
      const weightedTotalsByDimSource: Record<string, Record<string, number>> = {};
      const totalsByDimSource: Record<string, Record<string, number>> = {};
      for (const dim of dims) {
        axesByDimSource[dim] = {};
        axesWeightedByDimSource[dim] = {};
        weightedTotalsByDimSource[dim] = {};
        totalsByDimSource[dim] = {};
        for (const source of ["bookshelf", "bookmark", "pixiv"] as const) {
          const acc: Record<string, number> = { none: 0 };
          const wacc: Record<string, number> = { none: 0 };
          let weightTotal = 0;
          let rowTotal = 0;
          for (const r of dupEntry.lightRows) {
            if (r.dimension !== dim || r.source !== source) continue;
            // Duplicate-weighted: 1 + score/4 (pixiv tags weigh by
            // tag frequency, since frequency itself is the repetition).
            const w = source === "pixiv"
              ? (r.count ?? 0)
              : dupWeight(dup.byId.get(r.id)?.score ?? 0);
            weightTotal += w;
            rowTotal += 1;
            if (!r.axes.length) { acc.none = (acc.none ?? 0) + 1; wacc.none = (wacc.none ?? 0) + w; }
            for (const axis of r.axes) {
              acc[axis] = (acc[axis] ?? 0) + 1;
              wacc[axis] = (wacc[axis] ?? 0) + w;
            }
          }
          axesByDimSource[dim][source] = acc;
          axesWeightedByDimSource[dim][source] = Object.fromEntries(
            Object.entries(wacc).map(([k, v]) => [k, Math.round(v)]),
          );
          weightedTotalsByDimSource[dim][source] = Math.round(weightTotal);
          totalsByDimSource[dim][source] = rowTotal;
        }
      }
      const domains = domainRows.filter(
        (r): r is typeof r & { domain: string } => !!r.domain);
      return {
        bySource,
        bookmarkFilter: bookmarkFilterStats(),
        axesByDimSource,
        axesWeightedByDimSource,
        weightedTotalsByDimSource,
        totalsByDimSource,
        dupStats: {
          scoredItems: dup.stats.scoredItems,
          totalItems: dup.stats.totalItems,
          nonworkExcluded: dupEntry.nonworkExcluded,
        },
        pageKindCounts: kindTotals,
        pixivTagTotal: pixivRows[0]?.total ?? 0,
        topDomains: domains.slice(0, 30)
          .map((r) => ({ domain: r.domain, n: r.n, d2: r.d2, d3: r.d3, other: r.other })),
        topAuthors: authorRows
          .filter((r): r is typeof r & { author: string } => !!r.author)
          .map((r) => ({ author: r.author, n: r.n })),
        overriddenCount: overridden[0]?.n ?? 0,
        thumbStats,
        bookshelfThumbStats: bookshelfThumbs,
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
            pageKindCounts: kindByDim.get(d) ?? { work: 0, nonwork: 0, unknown: 0 },
            domainsByKind: Object.fromEntries(
              (["work", "nonwork", "unknown"] as PageKind[]).map((kind) => [
                kind,
                [...(domainsByDimKind.get(d)?.get(kind) ?? new Map<string, number>())]
                  .map(([domain, n]) => ({ domain, n }))
                  .sort((a, b) => b.n - a.n),
              ]),
            ),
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
    description: "Searches and filters collection items by text (including fetched metadata author/circle/series/tags; Japanese and English spellings of a tag are one canonical Japanese tag, so searching or filtering by 巨乳 also matches big breasts and vice versa, counted once per item), source, dimension, bookmark page kind (work pages by default; author/listing/search pages and unknown-shape pages are separate tabs with counts, never mixed into the work list), axis and, within a selected axis, the exact reason tag/keyword that classified items into it (axisTag, with per-tag counts returned as axisTags under the other filters), domain, author or metadata tag, paginated; dup sort orders by duplicate/repetition score (for pixiv tag aggregates the score is log2 of tag frequency, so source=pixiv with sort=dup is frequency order); author sort groups items by author entity, most-bookmarked authors first, unknown authors last, and reports unchecked work items whose author metadata can still be fetched.",
    request: z.object({
      query: z.string().max(200).default(""),
      source: z.enum(["all", "bookshelf", "bookmark", "pixiv"]).default("all"),
      // The selected dimension container; items outside it never mix in.
      dimension: z.enum(["2d", "3d", "other"]).default("2d"),
      axis: z.enum(["all", "d2-body", "d2-preg", "d2-control", "d2-reaction", "d2-attr", "d3-reaction", "d3-body", "d3-amateur", "d3-voyeur", "d3-attr", "d3-scenario", "d3-control", "body", "preg", "reaction", "voyeur", "control", "none"]).default("all"),
      // Sub-tag inside the selected axis: only items whose stored
      // reason hits for that axis include this exact term. Ignored
      axisTag: z.string().max(80).default(""),
      // Bookmark page kind tab. Bookshelf archives and pixiv tag
      // aggregates count as the work side.
      pageKind: z.enum(["work", "nonwork", "unknown"]).default("work"),
      domains: z.array(z.string().max(200)).max(40).default([]),
      author: z.string().max(200).default(""),
      tag: z.string().max(80).default(""),
      // "count" (the removed pixiv frequency sort) is accepted only as
      // a legacy alias and migrated to "dup" in the handler.
      sort: z.enum(["source", "title", "count", "dup", "author"]).default("source"),
      dupOnly: z.boolean().default(false),
      page: z.number().int().min(0).default(0),
      pageSize: z.number().int().min(1).max(100).default(50),
    }),
    response: z.object({
      items: z.array(itemOut),
      total: z.number(),
      // Every reason tag/keyword of the selected axis under the
      // other filters (before the axisTag filter itself, so sibling
      // counts stay put), with counts, most frequent first. Empty
      axisTags: z.array(z.object({ tag: z.string(), n: z.number() })),
      // Item counts per axis (plus "all" / "none") on the selected
      // page-kind tab under every other filter (query, source, site,
      // author, tag, dup) but before the axis filter itself, so the
      // axis buttons always show live counts that move with the
      // search box — the AND combination is visible, not assumed.
      axisCounts: z.record(z.string(), z.number()),
      // Counts per page kind under the same filters (before the kind
      // tab itself), so the tab labels always show real numbers.
      pageKindCounts,
      // Thumbnail / metadata fetch coverage of the selected kind's
      // filtered bookmark set (author/listing pages are not fetched).
      fetchStats: z.object({
        thumb: z.object({ ok: z.number(), failed: z.number(), unchecked: z.number(), total: z.number() }),
        meta: z.object({ ok: z.number(), failed: z.number(), unchecked: z.number(), total: z.number() }),
      }),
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
      // Legacy migration: the removed pixiv frequency sort ("count")
      // becomes dup sort, which orders pixiv tags by frequency anyway
      // (score = log2(frequency), frequency breaks score ties below).
      const sort = args.sort === "count" ? "dup" : args.sort;
      const db = ctx.db<typeof schema>();
      const conds: SQL[] = [];
      if (args.source !== "all") conds.push(eq(schema.items.source, args.source));
      conds.push(eq(schema.items.dimension, args.dimension));
      // The axis filter is applied in memory below (not in SQL) so
      // axisCounts can be computed under the other filters before it.
      if (args.domains.length) {
        conds.push(inArray(schema.items.domain, args.domains));
      }
      // Tag and text search run in memory below: both are canonical-
      // tag aware （巨乳 matches big breasts metadata and vice versa),
      // which a SQL LIKE over the raw stored spellings cannot express.
      // author filtering is entity-aware (cross-source merged authors)
      // there too; "__unknown__" = 作者不明 only.
      const q = args.query.trim();
      const tagFilter = args.tag ? canonicalTag(args.tag) : "";
      const queryTag = q && isKnownTag(q) ? canonicalTag(q) : "";
      const queryAliases = queryTag ? tagAliases(q) : [];
      const aliasInText = (alias: string, text: string): boolean => {
        if (/^[\x00-\x7F]+$/.test(alias)) {
          const escaped = alias.toLowerCase()
            .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`)
            .test(text.toLowerCase());
        }
        return text.includes(alias);
      };
      const where = conds.length ? and(...conds) : undefined;
      const dup = await loadDupIndex(ctx, args.dimension);
      {
        // Page-kind classification, score order and the author filter
        // all need the filtered set in memory (~6.8k rows max).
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
        const authorNorm = args.author && args.author !== "__unknown__"
          ? normAuthorName(args.author)
          : "";
        // Sub-tag filter inside the selected axis. An English
        // spelling selects the same canonical Japanese sub-tag.
        const axisTag = args.axis !== "all" && args.axis !== "none"
          && args.axisTag
          ? canonicalTag(args.axisTag)
          : "";
        const filtered = all
          .map(({ item: r, meta }) => {
            const kind = pageKindOf(r.source, r.url, r.title).kind;
            // Author pages are outside the dup index; extract their
            // author directly so author filtering/grouping still works
            // on the author/listing tab.
            const pageCreator = kind === "nonwork" ? extractCreatorName(r) : null;
            // Reason hits for the selected axis (the sub-tag
            // candidates); empty for axis all/none.
            let hits: string[] = [];
            if (args.axis !== "all" && args.axis !== "none") {
              try {
                const parsed = JSON.parse(r.axisHitsJson) as Record<string, string[]>;
                hits = canonicalTags(parsed[args.axis] ?? []);
              } catch {
                hits = [];
              }
            }
            const metaTags = meta?.status === "ok"
              ? canonicalTags(JSON.parse(meta.tagsJson) as string[])
              : [];
            let axes: string[] = [];
            try {
              axes = JSON.parse(r.axesJson) as string[];
            } catch {
              axes = [];
            }
            return {
              r, meta, kind, pageCreator, hits, axes, metaTags,
              score: dup.byId.get(r.id)?.score ?? 0,
            };
          })
          .filter((x) => !args.dupOnly || x.score > 0)
          // Metadata tag filter: canonical equality, so tapping 巨乳
          // also catches items whose page only said big breasts.
          .filter((x) => !tagFilter || x.metaTags.includes(tagFilter))
          .filter((x) => {
            if (!q) return true;
            const fields = [
              x.r.title, x.r.folderPath ?? "", x.r.author ?? "",
              x.r.domain ?? "", x.meta?.author ?? "", x.meta?.circle ?? "",
              x.meta?.series ?? "",
            ];
            if (queryTag) {
              // Exact known tag: every spelling searches the same
              // set — canonical metadata tag, or any alias in the
              // title / path / author fields.
              if (x.metaTags.includes(queryTag)) return true;
              return fields.some((f) =>
                queryAliases.some((alias) => aliasInText(alias, f)));
            }
            const lower = q.toLowerCase();
            // Partial text also reaches a tag through any spelling:
            // "breast" finds items whose page only said big breasts
            // (stored/displayed as 巨乳), "masturb" finds オナニー.
            return fields.some((f) => f.toLowerCase().includes(lower)) ||
              x.metaTags.some((t) =>
                tagAliases(t).some((a) => a.toLowerCase().includes(lower)));
          })
          .filter((x) => {
            if (!args.author) return true;
            if (args.author === "__unknown__") {
              return x.r.source !== "pixiv"
                && !dup.byId.get(x.r.id)?.creator
                && !x.pageCreator;
            }
            if (authorIds?.has(x.r.id)) return true;
            if (!x.pageCreator) return false;
            return [x.pageCreator.name, ...x.pageCreator.aliases]
              .some((n) => normAuthorName(n) === authorNorm);
          });
        // Axis counts on this page-kind tab under every other filter
        // (search query included) and before the axis filter itself:
        // typing in the search box visibly moves these numbers, and
        // the selected axis button shows its live count.
        const axisCounts: Record<string, number> = { all: 0, none: 0 };
        for (const x of filtered) {
          if (x.kind !== args.pageKind) continue;
          axisCounts.all = (axisCounts.all ?? 0) + 1;
          if (x.axes.length === 0) axisCounts.none = (axisCounts.none ?? 0) + 1;
          for (const a of x.axes) axisCounts[a] = (axisCounts[a] ?? 0) + 1;
        }
        // Axis filter (AND with query/source/site/author/tag/dup,
        // which are already applied above).
        const axisBase = args.axis === "all"
          ? filtered
          : args.axis === "none"
            ? filtered.filter((x) => x.axes.length === 0)
            : filtered.filter((x) => x.axes.includes(args.axis));
        // Sub-tag candidates.
        const axisTagCounts = new Map<string, number>();
        if (args.axis !== "all" && args.axis !== "none") {
          for (const x of axisBase) {
            if (x.kind !== args.pageKind) continue;
            for (const term of new Set(x.hits)) {
              axisTagCounts.set(term, (axisTagCounts.get(term) ?? 0) + 1);
            }
          }
        }
        const axisTags = [...axisTagCounts]
          .map(([tag, n]) => ({ tag, n }))
          .sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag, "ja"));
        const axisFiltered = axisTag
          ? axisBase.filter((x) => x.hits.includes(axisTag))
          : axisBase;
        const kindCounts: Record<PageKind, number> = { work: 0, nonwork: 0, unknown: 0 };
        for (const x of axisFiltered) kindCounts[x.kind] += 1;
        const scored = axisFiltered.filter((x) => x.kind === args.pageKind);
        // Author-group sort: group by author entity (metadata authors
        // included via the dup index), groups ordered by how many of
        // the filtered items that author has — most-bookmarked first —
        // then author name; items inside a group by title. Items with
        // no known author collect in one 作者不明 group at the end.
        let authorFetch = { uncheckedIds: [] as number[], uncheckedTotal: 0 };
        const groupById = new Map<number, { label: string; count: number; pos: number }>();
        if (sort === "author") {
          const byId = new Map(scored.map((x) => [x.r.id, x]));
          const groupOf = (id: number) => {
            const info = dup.byId.get(id);
            if (info?.entityKey) {
              return { key: info.entityKey, label: info.creator ?? "作者不明" };
            }
            const pageCreator = byId.get(id)?.pageCreator;
            return pageCreator
              ? { key: `page:${normAuthorName(pageCreator.name)}`, label: pageCreator.name }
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
              // Author still resolvable: work bookmark whose page
              // metadata was never fetched (work pages carry the
              // author). Author/listing pages are never fetched.
              if (args.pageKind === "work" && x.r.source === "bookmark" && !x.meta) {
                unchecked.push(x.r.id);
              }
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
        if (sort === "dup") {
          // Count breaks score ties: pixiv scores are rounded log2
          // (frequency), so this keeps pixiv-only dup order exactly
          // frequency order. Non-pixiv rows have no count.
          scored.sort((a, b) => b.score - a.score
            || (b.r.count ?? 0) - (a.r.count ?? 0)
            || a.r.title.localeCompare(b.r.title, "ja"));
        } else if (sort === "title") {
          scored.sort((a, b) => a.r.title.localeCompare(b.r.title, "ja"));
        } else if (sort === "source") {
          scored.sort((a, b) =>
            a.r.source.localeCompare(b.r.source) || a.r.title.localeCompare(b.r.title, "ja"));
        }
        // sort === "author" was already ordered above.
        const pageRows = scored.slice(
          args.page * args.pageSize, (args.page + 1) * args.pageSize);
        // Fetch coverage of this tab's filtered bookmark set.
        const bookmarkIds = scored
          .filter((x) => x.r.source === "bookmark")
          .map((x) => x.r.id);
        const statusCounts = async (
          table: typeof schema.thumbnails | typeof schema.itemMetadata,
        ) => {
          let ok = 0;
          let failed = 0;
          for (let i = 0; i < bookmarkIds.length; i += 400) {
            const rows = await db
              .select({ status: table.status, n: sql<number>`count(*)` })
              .from(table)
              .where(inArray(table.itemId, bookmarkIds.slice(i, i + 400)))
              .groupBy(table.status);
            for (const row of rows) {
              if (row.status === "ok") ok += row.n;
              else failed += row.n;
            }
          }
          return {
            ok, failed,
            unchecked: Math.max(0, bookmarkIds.length - ok - failed),
            total: bookmarkIds.length,
          };
        };
        const [thumbFetch, metaFetch] = await Promise.all([
          statusCounts(schema.thumbnails),
          statusCounts(schema.itemMetadata),
        ]);
        return {
          items: pageRows.map((x) => toOut(x.r, dup, x.meta, groupById.get(x.r.id) ?? null)),
          total: scored.length,
          axisTags,
          axisCounts,
          pageKindCounts: kindCounts,
          fetchStats: { thumb: thumbFetch, meta: metaFetch },
          authorFetch,
        };
      }
    },
  }),

  updateItem: defineAction({
    description: "Manually overrides an item's dimension and/or taste axes; the override persists.",
    request: z.object({
      id: z.number().int().positive(),
      dimension: z.enum(["2d", "3d", "other"]),
      axes: z.array(z.enum(["d2-body", "d2-preg", "d2-control", "d2-reaction", "d2-attr", "d3-reaction", "d3-body", "d3-amateur", "d3-voyeur", "d3-attr", "d3-scenario", "d3-control", "body", "preg", "reaction", "voyeur", "control"])).max(12),
    }),
    response: z.object({ item: itemOut }),
    async handler(ctx, args) {
      await ensureSeeded(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.items).where(eq(schema.items.id, args.id)).limit(1);
      const cur = rows[0];
      if (!cur) throw new Error("項目が見つかりません");
      const basis = cur.dimensionBasis.replace(/（手動修正）$/, "") + "（手動修正）";
      // Keep the reason chips honest under a manual override: hits are
      // recomputed and kept only for axes the user actually selected.
      const metaRows = await db
        .select()
        .from(schema.itemMetadata)
        .where(eq(schema.itemMetadata.itemId, cur.id))
        .limit(1);
      const fresh = classifyAxes(
        axisText(cur.source, cur.title, cur.folderPath,
          metaRows[0]?.status ?? null, metaRows[0]?.tagsJson ?? null),
        args.dimension,
      ).axisHits;
      const axisHits: Partial<Record<Axis, string[]>> = {};
      for (const axis of args.axes) {
        const hits = fresh[axis];
        if (hits?.length) axisHits[axis] = hits;
      }
      await db
        .update(schema.items)
        .set({
          dimension: args.dimension as Dimension,
          axesJson: JSON.stringify(args.axes),
          axisHitsJson: JSON.stringify(axisHits),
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
    description: "Returns cover thumbnails for work/unknown bookmark items (author/listing/search pages are not fetched and return na) and imported bookshelf covers, fetching and caching each page's preview-image metadata (og:image etc.; hitomi/nozomi covers come from galleryinfo's first file, largest thumbnail variant; kemono covers come from the pawchive preview thumbnail of the post's first image, skipping an extreme wide-banner first candidate for the next; pixiv covers come from the official embed endpoint, with pixiv.cat header-only path resolution for R-18 works the embed refuses, stored as the pximg thumbnail variant) on first request; failures are cached with a reason, and checkedAt versions each cached cover for the client-side image cache.",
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
        checkedAt: z.number().nullable(),
      })),
    }),
    async handler(ctx, args) {
      await ensureSeeded(ctx);
      const thumbs = await resolveThumbnails(ctx, args.ids, args.force);
      return { thumbs };
    },
  }),

  importBookshelfThumbs: defineAction({
    description: "Imports bookshelf cover thumbnails extracted on the user's PC (the archive files themselves are never uploaded): each entry's relative path (folder/archive name) is matched to a bookshelf item and the image is stored as its cover; unmatched or invalid entries are reported per entry.",
    request: z.object({
      entries: z.array(z.object({
        key: z.string().min(1).max(500),
        dataBase64: z.string().min(1).max(2_200_000),
      })).min(1).max(24),
    }),
    response: z.object({
      results: z.array(z.object({
        key: z.string(),
        status: z.enum(["imported", "unmatched", "invalid"]),
        itemIds: z.array(z.number()),
        reason: z.string().nullable(),
      })),
      bookshelfThumbStats: z.object({ ok: z.number(), total: z.number() }),
    }),
    async handler(ctx, args) {
      await ensureSeeded(ctx);
      const results = await importBookshelfThumbs(ctx, args.entries);
      ctx.invalidateQueries();
      return { results, bookshelfThumbStats: await bookshelfThumbStats(ctx) };
    },
  }),

  resolveMetadata: defineAction({
    description: "Returns page metadata (author/circle/series/tags/language/page count) for work/unknown bookmark items (author/listing/search pages are not fetched and return na), fetching and caching it from metadata endpoints or page meta tags on first request; failures are cached with a reason, and fetched authors/circles feed creator display, author filtering and rankings so they are never 作者不明. Page-body images are never fetched.",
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
      const metas = await resolveMetadata(ctx, args.ids, args.force);
      // Newly fetched page tags are classification input: refresh the
      // axes of just-fetched items (manual overrides untouched).
      if (args.ids.length) await refreshAxes(ctx, args.ids);
      return { metas };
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
    description: "Returns repetition rankings within one dimension only (2D, 3D or other): same-title groups, author/series repetition (including fetched metadata authors/circles merged with title/URL extraction), and domain+keyword repetition, with generic-template titles excluded and reported separately; author/listing/search bookmark pages are excluded from aggregation (count reported) so they are never counted as works, and nothing aggregates across dimensions.",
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
        nonworkExcluded: z.number(),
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
      const [dupEntry, dimRows] = await Promise.all([
        loadDupEntry(ctx, args.dimension),
        db
          .select({ dimension: schema.items.dimension, n: sql<number>`count(*)` })
          .from(schema.items)
          .groupBy(schema.items.dimension),
      ]);
      const dup = dupEntry.index;
      const dimensionCounts = { "2d": 0, "3d": 0, other: 0 };
      for (const r of dimRows) dimensionCounts[r.dimension] += r.n;
      return {
        dimension: args.dimension,
        dimensionCounts,
        titleGroups: dup.titleGroups,
        // Author aggregation is a 2D-side item only.
        creatorGroups: args.dimension === "2d" ? dup.creatorGroups : [],
        bookmarkCreatorGroups: args.dimension === "2d" ? dup.bookmarkCreatorGroups : [],
        // aggregation and scores behind them are unchanged.
        domainKeywordGroups: dup.domainKeywordGroups,
        stats: {
          ...dup.stats,
          nonworkExcluded: dupEntry.nonworkExcluded,
          templateKeywordExample: dup.stats.templateKeywordExample,
        },
      };
    },
  }),
} satisfies ActionsModule;
