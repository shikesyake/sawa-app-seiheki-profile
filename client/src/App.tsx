import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { bytesToBase64, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type Overview = ApiResponse<typeof api, "getOverview">;
type Item = ApiResponse<typeof api, "searchItems">["items"][number];
type Dimension = "2d" | "3d" | "other";
type Axis =
  | "d2-body" | "d2-preg" | "d2-control" | "d2-reaction" | "d2-attr"
  | "d3-reaction" | "d3-body" | "d3-amateur" | "d3-voyeur" | "d3-attr"
  | "d3-scenario" | "d3-control"
  | "body" | "preg" | "reaction" | "voyeur" | "control";
// Bookmark page kind: work pages vs author/listing/search pages vs
// unknown URL shape. Explore defaults to work pages only.
type PageKind = "work" | "nonwork" | "unknown";
const PAGE_KIND_LABEL: Record<PageKind, string> = {
  work: "作品ページ",
  nonwork: "作者・一覧ページ",
  unknown: "判定不明",
};
// Structure: 全体像 and メモ are top-level siblings. Inside 全体像, a
// 2D/3D dimension switch selects the container; 探索 / 重複 / 作者(2D) /
// ドメイン(3D) live inside the selected dimension and never mix across.
type TopTab = "overview" | "notes";
type View = "summary" | "explore" | "dup" | "rankings";
type JumpPatch = Partial<Filters> & { dimension?: Dimension };
type Duplicates = ApiResponse<typeof api, "getDuplicates">;
type Thumb = ApiResponse<typeof api, "resolveThumbnails">["thumbs"][number];
type Meta = ApiResponse<typeof api, "resolveMetadata">["metas"][number];
type CreatorGroup = Duplicates["creatorGroups"][number];
type Split = Overview["dimensionSplit"][string];

const DIM_LABEL: Record<Dimension, string> = { "2d": "2次元", "3d": "3次元", other: "その他" };
const DIM_COLOR: Record<Dimension, string> = {
  "2d": "var(--d2)",
  "3d": "var(--d3)",
  other: "var(--dother)",
};
const AXIS_LABEL: Record<Axis, string> = {
  "d2-body": "胸・部位・衣装",
  "d2-preg": "孕み・排卵・体内",
  "d2-control": "拘束・催眠・強制",
  "d2-reaction": "部位責め・反応",
  "d2-attr": "属性・関係",
  "d3-reaction": "自慰・反応",
  "d3-body": "身体・衣装",
  "d3-amateur": "素人・個人撮影・配信",
  "d3-voyeur": "盗撮・覗き・流出",
  "d3-attr": "属性",
  "d3-scenario": "診察・羞恥",
  "d3-control": "拘束・強制・催眠",
  body: "部位・衣装（旧）",
  preg: "孕み・排卵（旧）",
  reaction: "部位責め・自慰・反応（旧）",
  voyeur: "盗撮・覗き（旧）",
  control: "拘束・強制・催眠（旧）",
};
const AXIS_COLOR: Record<Axis, string> = {
  "d2-body": "var(--axis-body)",
  "d2-preg": "var(--axis-preg)",
  "d2-control": "var(--axis-control)",
  "d2-reaction": "var(--axis-reaction)",
  "d2-attr": "var(--axis-voyeur)",
  "d3-reaction": "var(--axis-reaction)",
  "d3-body": "var(--axis-body)",
  "d3-amateur": "var(--axis-preg)",
  "d3-voyeur": "var(--axis-voyeur)",
  "d3-attr": "var(--d3)",
  "d3-scenario": "var(--accent)",
  "d3-control": "var(--axis-control)",
  body: "var(--axis-body)",
  preg: "var(--axis-preg)",
  reaction: "var(--axis-reaction)",
  voyeur: "var(--axis-voyeur)",
  control: "var(--axis-control)",
};
// Axis sets are per dimension, derived from each side's tag/title
// distribution; "other" has none (dimension unknown = axis unknown).
const AXES_BY_DIM: Record<Dimension, Axis[]> = {
  "2d": ["d2-body", "d2-preg", "d2-control", "d2-reaction", "d2-attr"],
  "3d": ["d3-reaction", "d3-body", "d3-amateur", "d3-voyeur", "d3-attr", "d3-scenario", "d3-control"],
  other: [],
};
// Display filter terms.
const MINOR_FILTER_TERMS = new Set([
  "ロリ", "ロリータ", "loli", "メスガキ", "mesugaki", "セーラー服",
  "schoolgirl uniform", "schoolgirl", "schoolboy", "jk", "js", "jc",
  "未成年", "女子高生", "高校生", "中学生", "小学生", "幼女", "幼児",
  "児童", "ショタ", "shota", "underage", "teen", "teenager",
]);
const isMinorFilterTerm = (term: string): boolean =>
  MINOR_FILTER_TERMS.has(term.normalize("NFKC").trim().toLowerCase());

const SOURCE_LABEL: Record<string, string> = {
  bookshelf: "本棚",
  bookmark: "ブックマーク",
  pixiv: "pixivタグ",
};
const fmt = (n: number) => n.toLocaleString("ja-JP");
// Read actions are idempotent; a result-confirmation timeout (the
// "could not confirm the result" error) is usually transient, so retry
// with backoff before surfacing an error.
const READ_RETRY = {
  retry: 4,
  retryDelay: (attempt: number) => Math.min(1000 * 2 ** attempt, 8000),
} as const;

// Metadata author/circle strings join several names with 、.
const splitNames = (value: string | null | undefined): string[] =>
  (value ?? "").split("、").map((n) => n.trim()).filter(Boolean);

// --- persistent thumbnail cache ---
// Server side, a fetched/imported cover is stored once as an owned
// blob and never re-fetched from the source site. Client side, the
// blob endpoint's HTTP caching is not under the app's control, so
// covers used to visibly reload on every visit. Two local layers fix
// that: thumb results (status/url/version) in localStorage so rows
// render instantly without waiting for the action, and the image
// bytes themselves in IndexedDB keyed by item id + checkedAt, so a
// re-fetch/re-import (new checkedAt) naturally replaces the copy.
// Both layers are best-effort: any storage failure falls back to the
// plain blob URL.
const THUMB_RESULTS_KEY = "thumb-results-v1";
const THUMB_RESULTS_MAX = 900;

function loadThumbResults(): Record<string, Thumb> {
  try {
    const raw = localStorage.getItem(THUMB_RESULTS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, Thumb>) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveThumbResults(thumbs: Thumb[]): void {
  try {
    const store = loadThumbResults();
    for (const t of thumbs) {
      if (t.status === "na") delete store[String(t.id)];
      else store[String(t.id)] = t;
    }
    const keys = Object.keys(store);
    for (const k of keys.slice(0, Math.max(0, keys.length - THUMB_RESULTS_MAX))) {
      delete store[k];
    }
    localStorage.setItem(THUMB_RESULTS_KEY, JSON.stringify(store));
  } catch {
    // Storage unavailable (private mode, quota): display still works.
  }
}

let thumbDbPromise: Promise<IDBDatabase | null> | null = null;
function thumbDb(): Promise<IDBDatabase | null> {
  thumbDbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open("thumb-image-cache", 1);
      req.onupgradeneeded = () => { req.result.createObjectStore("blobs"); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return thumbDbPromise;
}

async function idbThumbGet(key: string): Promise<Blob | null> {
  const db = await thumbDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction("blobs", "readonly").objectStore("blobs").get(key);
      req.onsuccess = () => resolve(req.result instanceof Blob ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbThumbPut(key: string, blob: Blob): Promise<void> {
  const db = await thumbDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const store = db.transaction("blobs", "readwrite").objectStore("blobs");
      store.put(blob, key);
      // Keep the cache bounded: past ~1200 covers, drop the oldest
      // keys (key order is item id, close enough for eviction).
      const countReq = store.count();
      countReq.onsuccess = () => {
        if (countReq.result > 1200) {
          const keysReq = store.getAllKeys();
          keysReq.onsuccess = () => {
            for (const k of keysReq.result.slice(0, 200)) store.delete(k);
          };
        }
      };
      store.transaction.oncomplete = () => resolve();
      store.transaction.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// Display URL for an ok thumbnail: the IndexedDB copy when present
// (no network at all), otherwise the blob URL while a copy is stored
// in the background for next time.
function useCachedThumbUrl(thumb: Thumb | undefined): string | null {
  const url = thumb?.status === "ok" ? thumb.url : null;
  const key = thumb?.status === "ok" && thumb.checkedAt != null
    ? `${thumb.id}:${thumb.checkedAt}`
    : null;
  const [cachedUrl, setCachedUrl] = useState<string | null>(null);
  useEffect(() => {
    setCachedUrl(null);
    if (!url || !key) return;
    let alive = true;
    let objectUrl: string | null = null;
    void (async () => {
      const hit = await idbThumbGet(key);
      if (hit) {
        objectUrl = URL.createObjectURL(hit);
        if (alive) setCachedUrl(objectUrl);
        return;
      }
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        const blob = await res.blob();
        if (blob.size > 0) await idbThumbPut(key, blob);
      } catch {
        // Offline or storage blocked: the direct URL still displays.
      }
    })();
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, key]);
  return cachedUrl ?? url;
}

// Author name as a link: to the author's page on the source site when
// the server could construct one (hitomi artist/group, pawchive user,
// pixiv user, fantia fanclub, X profile), otherwise to the in-app
// author-filtered list.
function AuthorLink({ name, url, onAuthor }: {
  name: string; url: string | null; onAuthor?: (name: string) => void;
}) {
  const className = "font-medium text-[var(--accent)] underline decoration-[var(--border)] underline-offset-2";
  if (url) {
    return (
      <a href={url} target="_blank" rel="noreferrer" className={className}
        aria-label={`作者 ${name} の作者ページを開く`}>
        {name}
      </a>
    );
  }
  if (!onAuthor) return <span className="font-medium">{name}</span>;
  return (
    <button type="button" onClick={() => onAuthor(name)}
      className={`min-h-0 ${className}`}
      aria-label={`作者 ${name} で絞り込む`}>
      {name}
    </button>
  );
}

// Just-fetched metadata may arrive after the item list, before the next
// search reflects it in item.creator. Derive the creator display from
// the metadata itself so 作者不明 never sits above a shown author.
// (Server-side, the same metadata feeds filtering and rankings.)
function metaCreatorFallback(item: Item, meta: Meta | undefined):
  { name: string; basis: string; url: string | null } | null {
  const effective = meta ?? (item.meta ? { ...item.meta, id: item.id } : undefined);
  if (!effective || effective.status !== "ok") return null;
  const author = splitNames(effective.author)[0];
  const circle = splitNames(effective.circle)[0];
  const name = author ?? circle;
  if (!name) return null;
  let url = item.creatorUrl;
  if (!url && (item.domain === "hitomi.la" || item.domain === "nozomi.la")
    && /^[a-z0-9][a-z0-9 ._-]*$/i.test(name)) {
    const kind = author ? "artist" : "group";
    url = `https://${item.domain}/${kind}/${encodeURIComponent(name.toLowerCase())}-japanese.html`;
  }
  return {
    name,
    basis: `メタデータ${effective.sourceNote ? `（${effective.sourceNote}）` : ""}`,
    url,
  };
}

function LoadError({ message, error, onRetry, retrying }: {
  message: string;
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <div role="alert" className="py-16 text-center">
      <p className="text-sm">{message}</p>
      <p className="mono mt-2 px-2 text-xs break-all text-[var(--dim)]">{String(error)}</p>
      <button type="button" disabled={retrying} onClick={onRetry}
        className="mt-4 rounded-full bg-[var(--accent)] px-5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50">
        {retrying ? "再読み込み中…" : "再読み込み"}
      </button>
    </div>
  );
}

interface Filters {
  query: string;
  // No "all": the bookshelf is local-only and can't be fetched on the
  // spot, so explore defaults to bookmarks and bookshelf rows appear
  // only when 本棚 is explicitly picked in the source filter.
  source: "bookshelf" | "bookmark" | "pixiv";
  pageKind: PageKind;
  axis: "all" | Axis | "none";
  // Exact reason tag/keyword inside the selected axis ("" = whole axis).
  axisTag: string;
  domains: string[];
  author: string;
  tag: string;
  // No pixiv-only frequency sort: pixiv tag score is log2(frequency),
  // so pixivタグ filter + 刺さり度順 gives the same order.
  sort: "source" | "title" | "dup" | "author";
  dupOnly: boolean;
  page: number;
}
const DEFAULT_FILTERS: Filters = {
  query: "", source: "bookmark", pageKind: "work", axis: "all", axisTag: "",
  domains: [], author: "", tag: "", sort: "source", dupOnly: false, page: 0,
};

export function App() {
  const [topTab, setTopTab] = useState<TopTab>("overview");
  const [view, setView] = useState<View>("summary");
  const [mode, setMode] = useState<Dimension>("2d");
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const overview = useQuery({ queryKey: ["overview"], queryFn: () => api.getOverview({}), ...READ_RETRY });
  // Thumbnail blur: default ON, persisted server-side once toggled.
  const [blurOverride, setBlurOverride] = useState<boolean | null>(null);
  const blurThumbs = blurOverride ?? overview.data?.blurThumbs ?? true;
  const saveBlur = useMutation({
    mutationFn: (blur: boolean) => api.setBlurThumbs({ blur }),
    onError: () => setBlurOverride(null),
  });
  const toggleBlur = (blur: boolean) => {
    setBlurOverride(blur);
    saveBlur.mutate(blur);
  };

  const switchMode = (next: Dimension) => {
    setMode(next);
    // Author/tag/domain selections belong to the previous dimension's
    // aggregation, so they do not carry across the switch. Bookshelf
    // and pixiv tags are 2D-side sources.
    setFilters((f) => ({
      ...f,
      // Axis sets differ per dimension, so the axis and its sub-tag
      // selection do not carry across either.
      author: "", tag: "", domains: [], axis: "all", axisTag: "", page: 0,
      source: next === "2d" ? f.source : "bookmark",
      sort: next === "2d" || f.sort !== "author" ? f.sort : "source",
    }));
    if (next === "other" && view === "rankings") setView("explore");
  };

  const jumpTo = (patch: JumpPatch) => {
    const { dimension, ...rest } = patch;
    if (dimension) setMode(dimension);
    setFilters({ ...DEFAULT_FILTERS, ...rest });
    setTopTab("overview");
    setView("explore");
  };

  const data = overview.data;
  const dimCount = (d: Dimension) =>
    (data?.bySource.bookshelf?.[d] ?? 0) + (data?.bySource.bookmark?.[d] ?? 0);
  const split = data?.dimensionSplit[mode];

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-10">
        <header className="flex flex-wrap items-baseline justify-between gap-x-3 pt-4 pb-2">
          <p className="mono text-xs text-[var(--dim)]">2026-12-20/21 調査時点</p>
          {data && (
            <p className="mono text-xs text-[var(--dim)]">
              収録 {fmt((data.bySource.bookshelf?.total ?? 0) + (data.bySource.bookmark?.total ?? 0))} 件
              ＋ pixivタグ {fmt(data.bySource.pixiv?.total ?? 0)} 種
              {data.overriddenCount > 0 && ` ・ 手動修正 ${fmt(data.overriddenCount)} 件`}
            </p>
          )}
        </header>

        <nav aria-label="表示切替" className="sticky top-0 z-10 -mx-4 bg-[var(--bg)] px-4 py-2">
          <div className="flex gap-2">
            <div className="flex flex-1 gap-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-1"
              role="group" aria-label="全体像とメモの切替">
              {(
                [
                  ["overview", "全体像"],
                  ["notes", "メモ"],
                ] as [TopTab, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={topTab === key}
                  onClick={() => setTopTab(key)}
                  className={`flex-1 rounded-lg px-1 text-sm font-semibold whitespace-nowrap ${
                    topTab === key
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "text-[var(--dim)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {topTab === "overview" && (
              <div className="flex flex-[1.4] gap-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-1"
                role="group" aria-label="2次元と3次元の切替">
                {(["2d", "3d", "other"] as Dimension[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={mode === d}
                    aria-label={d === "other"
                      ? `その他（未分離）${fmt(dimCount(d))}件を確認する`
                      : `${DIM_LABEL[d]}に切り替え`}
                    onClick={() => switchMode(d)}
                    className={`flex-1 rounded-lg px-1 text-sm font-bold whitespace-nowrap ${
                      mode === d ? "text-black/75" : "text-[var(--dim)]"
                    }`}
                    style={mode === d ? { background: DIM_COLOR[d] } : undefined}
                  >
                    {mode === d ? "✓ " : ""}{DIM_LABEL[d]}
                  </button>
                ))}
              </div>
            )}
          </div>

          {topTab === "overview" && (
            <div className="mt-2 flex gap-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-1"
              role="group" aria-label="全体像の中の表示切替">
              {(
                [
                  ["summary", "概要"],
                  ["explore", "探索"],
                  ["dup", "重複"],
                  ...(mode === "2d"
                    ? [["rankings", "作者"] as [View, string]]
                    : mode === "3d"
                      ? [["rankings", "ドメイン"] as [View, string]]
                      : []),
                ] as [View, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={view === key}
                  onClick={() => setView(key)}
                  className={`flex-1 rounded-lg px-1 text-[13px] font-medium whitespace-nowrap sm:text-sm ${
                    view === key
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "text-[var(--dim)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </nav>

        {overview.isPending && <p className="py-16 text-center text-sm text-[var(--dim)]">読み込み中…（初回は分類して取り込みます）</p>}
        {overview.error && (
          <LoadError message="読み込めませんでした。" error={overview.error}
            onRetry={() => void overview.refetch()} retrying={overview.isFetching} />
        )}
        {data && topTab === "overview" && view === "summary" && (
          <OverviewTab data={data} mode={mode} jumpTo={jumpTo} goDup={() => setView("dup")}
            blurThumbs={blurThumbs} onToggleBlur={toggleBlur} />
        )}
        {data && topTab === "overview" && view === "dup" && (
          <DupTab mode={mode} jumpTo={jumpTo} />
        )}
        {data && split && topTab === "overview" && view === "explore" && (
          <ExploreTab mode={mode} filters={filters} setFilters={setFilters}
            split={split} bookshelfThumbStats={data.bookshelfThumbStats}
            blurAll={blurThumbs} onToggleBlur={toggleBlur} />
        )}
        {data && split && topTab === "overview" && view === "rankings" && mode === "2d" && (
          <AuthorTab data={data} split={split} jumpTo={jumpTo} />
        )}
        {data && split && topTab === "overview" && view === "rankings" && mode === "3d" && (
          <DomainTab split={split} otherCount={dimCount("other")} jumpTo={jumpTo} />
        )}
        {topTab === "notes" && <NotesTab />}
      </main>
    </div>
  );
}

// ---------- shared bits ----------

function RatioBand({ counts, height = "h-9" }: { counts: Record<Dimension, number>; height?: string }) {
  const total = counts["2d"] + counts["3d"] + counts.other;
  if (!total) return null;
  return (
    <div className={`flex w-full overflow-hidden rounded-md ${height}`} role="img"
      aria-label={`2次元 ${counts["2d"]}件、3次元 ${counts["3d"]}件、その他 ${counts.other}件`}>
      {(["2d", "3d", "other"] as Dimension[]).map((d) =>
        counts[d] > 0 ? (
          <div key={d} style={{ width: `${(counts[d] / total) * 100}%`, background: DIM_COLOR[d] }}
            className="flex min-w-0 items-center justify-center">
            {counts[d] / total > 0.19 && (
              <span className="mono truncate px-1 text-xs font-semibold text-black/70">
                {DIM_LABEL[d]} {Math.round((counts[d] / total) * 100)}%
              </span>
            )}
          </div>
        ) : null,
      )}
    </div>
  );
}

function DimLegend({ counts }: { counts: Record<Dimension, number> }) {
  return (
    <div className="mono mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--dim)]">
      {(["2d", "3d", "other"] as Dimension[]).map((d) => (
        <span key={d} className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: DIM_COLOR[d] }} />
          {DIM_LABEL[d]} {fmt(counts[d])}
        </span>
      ))}
    </div>
  );
}

function AxisBars({ axes, counts, total }: {
  axes: Axis[]; counts: Record<string, number>; total: number;
}) {
  const max = Math.max(...axes.map((a) => counts[a] ?? 0), 1);
  return (
    <div className="space-y-1.5">
      {axes.map((axis) => (
        <div key={axis} className="flex items-center gap-2 text-xs">
          <span className="w-[7.5rem] shrink-0 text-[var(--dim)]">{AXIS_LABEL[axis]}</span>
          <div className="h-3.5 flex-1 overflow-hidden rounded bg-[var(--surface2)]">
            <div className="h-full rounded" style={{ width: `${((counts[axis] ?? 0) / max) * 100}%`, background: AXIS_COLOR[axis] }} />
          </div>
          <span className="mono w-20 shrink-0 text-right whitespace-nowrap">
            {fmt(counts[axis] ?? 0)}
            <span className="text-[var(--dim)]"> ({total ? Math.round(((counts[axis] ?? 0) / total) * 100) : 0}%)</span>
          </span>
        </div>
      ))}
      <p className="mono text-right text-xs text-[var(--dim)]">軸なし {fmt(counts.none ?? 0)}</p>
    </div>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <h2 className="mt-6 mb-2 text-base font-bold tracking-wide">{children}</h2>;
}

// Long explanations live here, folded, below the main display —
// labels and values stay visible, prose does not scatter the eye.
function Fold({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="mt-6 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-[var(--dim)]">
        {label}
      </summary>
      <div className="border-t border-[var(--border)] px-4 py-3">{children}</div>
    </details>
  );
}

// ---------- overview ----------

function OverviewTab({ data, mode, jumpTo, goDup, blurThumbs, onToggleBlur }: {
  data: Overview; mode: Dimension; jumpTo: (p: JumpPatch) => void; goDup: () => void;
  blurThumbs: boolean; onToggleBlur: (blur: boolean) => void;
}) {
  const [weighted, setWeighted] = useState(false);
  const shelf = data.bySource.bookshelf ?? { "2d": 0, "3d": 0, other: 0, total: 0 };
  const bm = data.bySource.bookmark ?? { "2d": 0, "3d": 0, other: 0, total: 0 };
  const combined: Record<Dimension, number> = {
    "2d": shelf["2d"] + bm["2d"],
    "3d": shelf["3d"] + bm["3d"],
    other: shelf.other + bm.other,
  };
  const combinedTotal = shelf.total + bm.total;
  const axisSources = mode === "2d"
    ? [["bookshelf", "本棚"], ["bookmark", "ブックマーク"], ["pixiv", "pixivタグ"]] as const
    : [["bookmark", "ブックマーク"]] as const;

  return (
    <div>
      <section aria-label="全体の2次元3次元比率" className="mt-2">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-bold">2次元 vs 3次元</h2>
          <span className="mono text-xs text-[var(--dim)]">本棚＋ブックマーク {fmt(combinedTotal)} 件</span>
        </div>
        <div className="mt-3">
          <RatioBand counts={combined} height="h-11" />
          <DimLegend counts={combined} />
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {(["2d", "3d", "other"] as Dimension[]).map((d) => (
            <button key={d} type="button" onClick={() => jumpTo({ dimension: d })}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-sm">
              {DIM_LABEL[d]}を見る
            </button>
          ))}
        </div>
      </section>

      <div className="mt-6 flex items-center justify-between gap-2">
        <h2 className="text-base font-bold tracking-wide">軸（{DIM_LABEL[mode]}）</h2>
        <div className="flex gap-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-1"
          role="group" aria-label="軸集計の重み付け切替">
          {([[false, "件数"], [true, "重複重み付け"]] as [boolean, string][]).map(([v, label]) => (
            <button key={label} type="button" aria-pressed={weighted === v}
              onClick={() => setWeighted(v)}
              className={`rounded-lg px-2.5 text-[13px] font-medium whitespace-nowrap ${
                weighted === v ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"
              }`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-2 divide-y divide-[var(--border)] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4">
        {axisSources.map(([source, label]) => (
          <div key={source} className="py-3">
            <h3 className="mb-2 text-sm font-semibold">
              {label}
              {source === "pixiv" && (
                <span className="ml-1 text-xs font-medium text-[var(--dim)]">
                  {weighted ? "（頻度）" : "（種数）"}
                </span>
              )}
            </h3>
            <AxisBars
              axes={AXES_BY_DIM[mode]}
              counts={(weighted
                ? data.axesWeightedByDimSource[mode]?.[source]
                : data.axesByDimSource[mode]?.[source]) ?? { none: 0 }}
              total={(weighted
                ? data.weightedTotalsByDimSource[mode]?.[source]
                : data.totalsByDimSource[mode]?.[source]) ?? 0}
            />
          </div>
        ))}
      </div>

      <SectionTitle>ソース</SectionTitle>
      <div className="divide-y divide-[var(--border)] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4">
        {[
          { key: "bookshelf" as const, label: "本棚", counts: shelf },
          { key: "bookmark" as const, label: "ブックマーク", counts: bm },
        ].map((s) => (
          <div key={s.key} className="py-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold">{s.label}</h3>
              <span className="flex items-baseline gap-3">
                <span className="mono text-sm">{fmt(s.counts.total)} 件</span>
                <button type="button"
                  onClick={() => jumpTo(s.key === "bookshelf"
                    ? { source: s.key, dimension: "2d" }
                    : { source: s.key })}
                  className="min-h-0 text-sm font-medium text-[var(--accent)]">
                  探索 →
                </button>
              </span>
            </div>
            <div className="mt-2">
              <RatioBand counts={s.counts} height="h-5" />
              <DimLegend counts={s.counts} />
            </div>
          </div>
        ))}
        <div className="flex items-baseline justify-between gap-2 py-3">
          <h3 className="text-sm font-semibold">
            pixivタグ
            <span className="mono ml-2 text-xs font-medium text-[var(--dim)]">
              {fmt(data.bySource.pixiv?.total ?? 0)} 種 ・ 延べ{fmt(data.pixivTagTotal)}
            </span>
          </h3>
          <button type="button" onClick={() => jumpTo({ source: "pixiv", sort: "dup", dimension: "2d" })}
            className="min-h-0 text-sm font-medium text-[var(--accent)]">
            刺さり度順 →
          </button>
        </div>
        <div className="py-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold">重複＝刺さり度</h3>
            <span className="mono text-sm">
              反復信号あり {fmt(data.dupStats.scoredItems)} / {fmt(data.dupStats.totalItems)} 件
            </span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4">
            <button type="button" onClick={goDup}
              className="min-h-0 text-sm font-medium text-[var(--accent)]">
              ランキング →
            </button>
            <button type="button" onClick={() => jumpTo({ sort: "dup", dupOnly: true })}
              className="min-h-0 text-sm font-medium text-[var(--accent)]">
              刺さり度順に探索 →
            </button>
          </div>
        </div>
      </div>

      <Fold label="内訳・収録基準・取得状況">
        <div className="space-y-4 text-sm leading-relaxed">
          <div>
            <h3 className="font-semibold">軸の定義（タグ・タイトル分布から再設計）</h3>
            <p className="mt-1 text-[var(--dim)]">
              2次元と3次元で軸セットが違う。各項目のチップに当たったタグ／語が出る。
              判定材料はタイトル・フォルダ名・取得済みページメタデータのタグ。
              フェラ・アナル・乱交などの一般的な行為や人数構成は、どこにでもあるので軸にしない。
            </p>
            <ul className="mt-2 space-y-1.5 text-[var(--dim)]">
              <li><b className="text-[var(--text)]">2次元・胸・部位・衣装</b>: おっぱい/巨乳/ぱんつ/おへそ/腋/水着/バニー/big breasts/stockings 等。属性（ギャル等）は含めない。</li>
              <li><b className="text-[var(--text)]">2次元・孕み・排卵・体内</b>: 排卵/妊娠/子宮/中出し/断面図/nakadashi/impregnation/x-ray 等。精液・射精だけでは含めない。</li>
              <li><b className="text-[var(--text)]">2次元・拘束・催眠・強制</b>: 拘束/催眠/触手/強制/調教/常識改変/bondage/collar 等、意志を縛る・奪う要素だけ。クリ責め・絶頂・堕ちだけでは含めない。</li>
              <li><b className="text-[var(--text)]">2次元・部位責め・反応</b>: クリ責め/乳首責め/潮吹き/絶頂/アヘ顔/ahegao 等。強制が付く場合（強制絶頂）だけ拘束側にも入る。</li>
              <li><b className="text-[var(--text)]">2次元・属性・関係</b>: メスガキ/ギャル/エルフ/サキュバス/姉/妹/メイド/mesugaki/loli 等。</li>
              <li><b className="text-[var(--text)]">3次元・自慰・反応</b>: オナニー/クリオナ/自慰/オホ声/潮吹き/絶頂/本気汁/ひくつき 等。拘束・強制とは無関係。</li>
              <li><b className="text-[var(--text)]">3次元・身体・衣装</b>: 巨乳/乳首/パイパン/ピンク/全裸/制服/コスプレ 等。</li>
              <li><b className="text-[var(--text)]">3次元・素人・個人撮影・配信</b>: 素人/個人撮影/自撮り/裏垢/ハメ撮り/配信/ライブチャット。</li>
              <li><b className="text-[var(--text)]">3次元・盗撮・覗き・流出</b>: 盗撮/隠し撮り/覗き/流出/voyeur/upskirt。無断撮影・覗きで、拘束・催眠・強制ではない（jpvyの定型表記を含むため件数は多めに出る）。</li>
              <li><b className="text-[var(--text)]">3次元・属性</b>: 妹/JK/女子大生/OL/姉/ギャル/人妻 等の売り文句属性。</li>
              <li><b className="text-[var(--text)]">3次元・診察・羞恥</b>: 診察/検診/羞恥/マッサージ（動画タグ分布で独立した塊）。</li>
              <li><b className="text-[var(--text)]">3次元・拘束・強制・催眠</b>: 拘束/強制/調教/痴漢/レイプ等、実際に縛る・意志を奪う・強制する要素だけ。盗撮・自慰・反応は含めない。</li>
            </ul>
            <p className="mt-2 text-[var(--dim)]">
              ブックマークの軸集計からは作者・一覧・検索ページ{fmt(data.pageKindCounts.nonwork)}件を外してある。
              {weighted && "重み＝1＋刺さり度スコア÷4（pixivはタグ頻度）。"}
              「その他」は次元不明のため軸なし。手動修正した軸は再分類でも保持する。
            </p>
          </div>
          <div>
            <h3 className="font-semibold">ブックマークの収録基準</h3>
            <p className="mono mt-1">
              全{fmt(data.bookmarkFilter.total)}件 → 収録{fmt(data.bookmarkFilter.kept)}件 ／
              除外{fmt(data.bookmarkFilter.excludedGeneral + data.bookmarkFilter.excludedNoSignal)}件
            </p>
            <ul className="mt-2 space-y-1 text-[var(--dim)]">
              <li>収録: 成人向け・同人系ドメイン … {fmt(data.bookmarkFilter.adultDomain)}件</li>
              <li>収録: ファイルホスト（Bunkr / PikPak 等）… {fmt(data.bookmarkFilter.collectionHost)}件</li>
              <li>収録: タイトルに成人向けキーワード … {fmt(data.bookmarkFilter.keyword)}件</li>
              <li>除外: 一般サイト … {fmt(data.bookmarkFilter.excludedGeneral)}件</li>
              <li>除外: X・YouTube等で判定できないもの … {fmt(data.bookmarkFilter.excludedNoSignal)}件</li>
            </ul>
            <p className="mono mt-2 text-[var(--dim)]">
              ページ種別: 作品{fmt(data.pageKindCounts.work)} ／
              作者・一覧{fmt(data.pageKindCounts.nonwork)} ／
              判定不明{fmt(data.pageKindCounts.unknown)}
            </p>
          </div>
          <div>
            <h3 className="font-semibold">表紙・メタデータ</h3>
            <p className="mono mt-1">
              表紙: 取得済み{fmt(data.thumbStats.ok)} ／ 取得不可{fmt(data.thumbStats.failed)} ／
              未取得{fmt(data.thumbStats.unchecked)}
              <span className="text-[var(--dim)]">（作品・判定不明{fmt(data.thumbStats.total)}件中）</span>
            </p>
            <p className="mono mt-1">
              本棚表紙: 取り込み済み{fmt(data.bookshelfThumbStats.ok)} ／ {fmt(data.bookshelfThumbStats.total)}件
            </p>
            <p className="mono mt-1">
              メタデータ: 取得済み{fmt(data.metaStats.ok)} ／ 取得不可{fmt(data.metaStats.failed)} ／
              未取得{fmt(data.metaStats.unchecked)}
            </p>
            <p className="mt-2 text-[var(--dim)]">
              探索で表示した分から順に取得して保存し、再訪時はキャッシュから出す。
              作者・一覧ページは取得対象外。hitomiはタップで1ページ目を開く。
              kemonoは既定でpawchive.pw版を開く。
            </p>
            <div className="mt-3 flex items-center justify-between gap-3">
              <span>
                サムネイルのぼかし
                <span className="block text-xs text-[var(--dim)]">
                  {blurThumbs ? "ON（タップで拡大＋解除）" : "OFF"}
                </span>
              </span>
              <button type="button" role="switch" aria-checked={blurThumbs}
                aria-label="サムネイルのぼかしを一括で切り替え"
                onClick={() => onToggleBlur(!blurThumbs)}
                className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${
                  blurThumbs ? "bg-[var(--accent)]" : "bg-[var(--surface2)]"
                }`}>
                <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${
                  blurThumbs ? "left-7" : "left-1"
                }`} />
              </button>
            </div>
          </div>
          <div>
            <h3 className="font-semibold">ソースの内訳</h3>
            <p className="mt-1 text-[var(--dim)]">
              本棚は同人誌アーカイブ（BEASTARS本編と単体画像は除外）。
              pixivは公開6,097＋非公開4のブックマークから上位タグ頻度を収録
              （R-18 2,536・オリジナル1,637、フォロー中1,168人）。
              重複スコアは定型タイトルと作者・一覧ページを除外して数える。
            </p>
          </div>
        </div>
      </Fold>
    </div>
  );
}

// ---------- explore ----------

function Chip({ active, onClick, children, label }: {
  active: boolean; onClick: () => void; children: string; label?: string;
}) {
  return (
    <button type="button" aria-pressed={active} aria-label={label ?? children} onClick={onClick}
      className={`shrink-0 rounded-full border px-3 text-sm ${
        active
          ? "border-transparent bg-[var(--accent)] font-semibold text-[var(--on-accent)]"
          : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
      }`}>
      {children}
    </button>
  );
}

// Smaller chip for the axis sub-tag row: every reason tag of the
// selected axis shows with its count, so the row can be long.
function SubChip({ active, onClick, children, label }: {
  active: boolean; onClick: () => void; children: string; label?: string;
}) {
  return (
    <button type="button" aria-pressed={active} aria-label={label ?? children} onClick={onClick}
      className={`shrink-0 rounded-full border px-2.5 text-[13px] ${
        active
          ? "border-transparent bg-[var(--accent)] font-semibold text-[var(--on-accent)]"
          : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
      }`}>
      {children}
    </button>
  );
}

// Named sites (grouped across mirror/successor domains) shown first in
// the site picker; remaining bookmark domains follow by count.
const SITE_GROUPS: { label: string; domains: string[] }[] = [
  { label: "hitomi", domains: ["hitomi.la", "nozomi.la"] },
  { label: "kemono", domains: ["kemono.cr"] },
  { label: "pawchive", domains: ["pawchive.pw"] },
  { label: "rule34", domains: ["rule34.xxx"] },
  { label: "danbooru", domains: ["danbooru.donmai.us"] },
  { label: "pixiv", domains: ["pixiv.net"] },
  { label: "e-hentai", domains: ["e-hentai.org"] },
  { label: "fantia", domains: ["fantia.jp"] },
  { label: "Bunkr", domains: ["bunkr.cr"] },
  { label: "85po", domains: ["85po.net"] },
  { label: "javclip", domains: ["javclip.com"] },
  { label: "pornhub", domains: ["jp.pornhub.com", "pornhub.com"] },
  { label: "tokyomotion", domains: ["tokyomotion.net"] },
  { label: "jpvy", domains: ["jpvy.org"] },
  { label: "avple", domains: ["avple.tv"] },
  { label: "twihub", domains: ["twihub.net"] },
  { label: "monsnode", domains: ["monsnode.com"] },
  { label: "X", domains: ["x.com", "twitter.com"] },
];

function ExploreTab({ mode, filters, setFilters, split, blurAll, onToggleBlur, bookshelfThumbStats }: {
  mode: Dimension;
  filters: Filters;
  setFilters: (f: Filters) => void;
  split: Split;
  blurAll: boolean;
  onToggleBlur: (blur: boolean) => void;
  bookshelfThumbStats: { ok: number; total: number };
}) {
  const [queryDraft, setQueryDraft] = useState(filters.query);
  const [sitesOpen, setSitesOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const pageSize = 50;
  const result = useQuery({
    queryKey: ["items", mode, filters],
    queryFn: () => api.searchItems({ ...filters, dimension: mode, pageSize }),
    // Keep the previous list (and its counts) on screen while the new
    // filter combination loads, instead of blanking to 検索中….
    placeholderData: keepPreviousData,
    ...READ_RETRY,
  });
  // The search box applies live (debounced) and ANDs with axis /
  // sub-tag / site / source: typing, editing or clearing the query
  // never resets those selections, and changing them never clears
  // the query. External query changes (jumps from 重複 etc.) sync
  // into the box; the user's own typing is not overwritten.
  const prevQueryRef = useRef(filters.query);
  useEffect(() => {
    if (filters.query !== prevQueryRef.current) {
      if (queryDraft === prevQueryRef.current) setQueryDraft(filters.query);
      prevQueryRef.current = filters.query;
    }
  }, [filters.query, queryDraft]);
  useEffect(() => {
    if (queryDraft === filters.query) return;
    const t = setTimeout(() => {
      setFilters({ ...filters, query: queryDraft, page: 0 });
    }, 400);
    return () => clearTimeout(t);
    // filters is a dependency on purpose: tapping an axis/site chip
    // while a debounce is pending must not let the timer fire with
    // the stale filter set and undo that tap.
  }, [queryDraft, filters, setFilters]);
  // Author/listing/search pages get no cover or metadata fetch.
  // Bookshelf covers are imported, not fetched, but resolve through
  // the same query so imported covers display (and cache) alike.
  const bookmarkIds = (result.data?.items ?? [])
    .filter((i) => i.source === "bookmark" && i.pageKind !== "nonwork")
    .map((i) => i.id);
  const thumbIds = (result.data?.items ?? [])
    .filter((i) => i.source === "bookshelf" ||
      (i.source === "bookmark" && i.pageKind !== "nonwork"))
    .map((i) => i.id);
  const thumbs = useQuery({
    queryKey: ["thumbs", thumbIds.join(",")],
    queryFn: () => api.resolveThumbnails({ ids: thumbIds, force: false }),
    enabled: thumbIds.length > 0,
    staleTime: Infinity,
    retry: false,
    // Render last visit's covers instantly from localStorage while
    // the server confirms (and fetches anything new) in background.
    placeholderData: () => {
      const stored = loadThumbResults();
      const hit = thumbIds
        .map((id) => stored[String(id)])
        .filter((t): t is Thumb => !!t);
      return hit.length ? { thumbs: hit } : undefined;
    },
  });
  const thumbsData = thumbs.data;
  useEffect(() => {
    if (thumbsData && !thumbs.isPlaceholderData) saveThumbResults(thumbsData.thumbs);
  }, [thumbsData, thumbs.isPlaceholderData]);
  const metas = useQuery({
    queryKey: ["metas", bookmarkIds.join(",")],
    queryFn: () => api.resolveMetadata({ ids: bookmarkIds, force: false }),
    enabled: bookmarkIds.length > 0,
    staleTime: Infinity,
    retry: false,
  });
  const queryClient = useQueryClient();
  const thumbsDone = thumbs.isSuccess;
  const metasDone = metas.isSuccess;
  useEffect(() => {
    if (thumbsDone || metasDone) {
      void queryClient.invalidateQueries({ queryKey: ["overview"] });
    }
    if (metasDone) {
      // Fetched metadata authors join the author entities server-side;
      // rankings / 作者不明 counts must not lag behind.
      void queryClient.invalidateQueries({ queryKey: ["duplicates"] });
    }
  }, [thumbsDone, metasDone, queryClient]);
  // Author-group sort: items whose author is unknown only because their
  // page metadata was never fetched get resolved in batches (work pages
  // carry the author), then the list re-sorts with the new authors.
  // Each batch is attempted once per mount, so transient failures
  // (429 etc., not cached server-side) can't loop forever.
  const authorUncheckedIds = result.data?.authorFetch.uncheckedIds ?? [];
  const authorUncheckedTotal = result.data?.authorFetch.uncheckedTotal ?? 0;
  const authorBatchKey = authorUncheckedIds.join(",");
  const attemptedAuthorBatches = useRef<Set<string>>(new Set());
  const [fetchingAuthors, setFetchingAuthors] = useState(false);
  const [authorFetchStopped, setAuthorFetchStopped] = useState(false);
  useEffect(() => {
    if (filters.sort !== "author" || filters.pageKind !== "work" || !authorBatchKey) return;
    if (attemptedAuthorBatches.current.has(authorBatchKey)) return;
    // Cap per mount (10 batches × 60): unfiltered, thousands of items
    // are unchecked, and auto-fetching all of them would hammer the
    // bookmarked sites. Reloading or narrowing the filter continues.
    if (attemptedAuthorBatches.current.size >= 10) {
      setAuthorFetchStopped(true);
      return;
    }
    attemptedAuthorBatches.current.add(authorBatchKey);
    const ids = authorBatchKey.split(",").map(Number);
    setFetchingAuthors(true);
    api.resolveMetadata({ ids, force: false })
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: ["items"] });
        void queryClient.invalidateQueries({ queryKey: ["overview"] });
        void queryClient.invalidateQueries({ queryKey: ["duplicates"] });
      })
      .catch(() => { /* next manual reload retries */ })
      .finally(() => setFetchingAuthors(false));
  }, [filters.sort, filters.pageKind, authorBatchKey, queryClient]);
  const thumbById = new Map((thumbs.data?.thumbs ?? []).map((t) => [t.id, t]));
  const metaById = new Map((metas.data?.metas ?? []).map((m) => [m.id, m]));
  const set = (patch: Partial<Filters>) => setFilters({ ...filters, ...patch, page: patch.page ?? 0 });
  // Site picker counts follow the selected page-kind tab, so picking
  // hitomi on the work tab shows work counts, not author pages too.
  const kindDomains = split.domainsByKind[filters.pageKind] ?? [];
  const domainCount = new Map(kindDomains.map((d) => [d.domain, d.n]));
  const groupedDomains = new Set(SITE_GROUPS.flatMap((g) => g.domains));
  const otherDomains = kindDomains.filter((d) => !groupedDomains.has(d.domain)).slice(0, 40);
  const kindCounts = result.data?.pageKindCounts ?? split.pageKindCounts;
  const toggleDomains = (domains: string[]) => {
    const selected = new Set(filters.domains);
    const allOn = domains.every((d) => selected.has(d));
    for (const d of domains) {
      if (allOn) selected.delete(d);
      else selected.add(d);
    }
    const next = [...selected];
    // Sites only exist among bookmarks; selecting one implies that source.
    set(next.length ? { domains: next, source: "bookmark" } : { domains: next });
  };
  const total = result.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  // Live per-axis counts under the other filters (search included).
  const axisCounts = result.data?.axisCounts ?? {};
  const axisCountLabel = (key: string) =>
    result.data ? ` ${fmt(axisCounts[key] ?? 0)}` : "";
  const selectedAxisTagCount = filters.axisTag
    ? result.data?.axisTags.find((t) => t.tag === filters.axisTag)?.n
    : undefined;
  // Selected sites by their picker names, for the site button and
  // the selection summary (domain list alone reads as raw hosts).
  const siteNames = [...new Set(filters.domains.map((d) =>
    SITE_GROUPS.find((g) => g.domains.includes(d))?.label ?? d))];
  const sortLabel = filters.sort === "source" ? "ソース順"
    : filters.sort === "title" ? "タイトル順"
    : filters.sort === "dup" ? "刺さり度順" : "作者グループ順";
  const axisLabel = filters.axis === "all" ? "軸すべて"
    : filters.axis === "none" ? "軸なし" : AXIS_LABEL[filters.axis];
  const hasNarrowing = filters.axis !== "all" || !!filters.axisTag ||
    !!filters.query || filters.domains.length > 0 || !!filters.author ||
    !!filters.tag || filters.dupOnly;

  return (
    <div>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => { e.preventDefault(); set({ query: queryDraft }); }}
      >
        <input
          aria-label="タイトル・作者・サークル・シリーズ・タグ・ドメインで検索"
          value={queryDraft}
          onChange={(e) => setQueryDraft(e.target.value)}
          placeholder="タイトル・作者・タグ・ドメインで検索"
          className="min-w-0 flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 text-base"
        />
        {(queryDraft || filters.query) && (
          <button type="button" aria-label="検索語を消す"
            onClick={() => { setQueryDraft(""); set({ query: "" }); }}
            className="shrink-0 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 font-bold text-[var(--dim)]">
            ×
          </button>
        )}
        <button type="submit" className="shrink-0 rounded-[var(--radius)] bg-[var(--accent)] px-4 font-semibold text-[var(--on-accent)]">
          検索
        </button>
      </form>

      <div ref={panelRef} style={{ scrollMarginTop: 128 }}
        className="mt-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-2">
      {/* Selection summary: everything currently narrowing the list,
          in one line at the top of the panel, with the combined
          count. Tapping a work card's chip updates this too. */}
      <div className="flex flex-wrap items-center gap-1.5 pb-2" role="status"
        aria-label="現在の選択">
        <span className="text-xs font-bold text-[var(--dim)]">選択中</span>
        <span className="mono rounded-full px-2.5 py-1 text-xs font-bold text-black/75"
          style={{ background: DIM_COLOR[mode] }}>{DIM_LABEL[mode]}</span>
        <span className="rounded-full bg-[var(--surface2)] px-2.5 py-1 text-xs font-semibold">
          {siteNames.length > 0
            ? siteNames.slice(0, 3).join("・") + (siteNames.length > 3 ? ` 他${siteNames.length - 3}` : "")
            : SOURCE_LABEL[filters.source]}
        </span>
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
          filters.axis !== "all"
            ? "bg-[var(--accent)] text-[var(--on-accent)]"
            : "bg-[var(--surface2)] text-[var(--dim)]"}`}>
          {axisLabel}
          {filters.axisTag && ` › ${filters.axisTag}`}
          {filters.axis !== "all" && result.data &&
            ` ${fmt(filters.axisTag ? (selectedAxisTagCount ?? total) : (axisCounts[filters.axis] ?? total))}件`}
          {(filters.axis !== "all" || filters.axisTag) && (
            <button type="button" aria-label="軸の絞り込みを解除"
              onClick={() => set({ axis: "all", axisTag: "" })}
              className="ml-1.5 font-bold">×</button>
          )}
        </span>
        {filters.query && (
          <span className="rounded-full bg-[var(--accent)] px-2.5 py-1 text-xs font-semibold text-[var(--on-accent)]">
            検索「{filters.query}」
            <button type="button" aria-label="検索語の絞り込みを解除"
              onClick={() => { setQueryDraft(""); set({ query: "" }); }}
              className="ml-1.5 font-bold">×</button>
          </span>
        )}
        {filters.author && (
          <span className="rounded-full bg-[var(--surface2)] px-2.5 py-1 text-xs font-semibold">
            作者: {filters.author === "__unknown__" ? "作者不明" : filters.author}
            <button type="button" aria-label="作者絞り込みを解除"
              onClick={() => set({ author: "" })} className="ml-1.5 font-bold">×</button>
          </span>
        )}
        {filters.tag && (
          <span className="rounded-full bg-[var(--surface2)] px-2.5 py-1 text-xs font-semibold">
            タグ: {filters.tag}
            <button type="button" aria-label="タグ絞り込みを解除"
              onClick={() => set({ tag: "" })} className="ml-1.5 font-bold">×</button>
          </span>
        )}
        {filters.dupOnly && (
          <span className="rounded-full bg-[var(--surface2)] px-2.5 py-1 text-xs font-semibold">
            重複・反復ありのみ
            <button type="button" aria-label="重複・反復ありのみを解除"
              onClick={() => set({ dupOnly: false })} className="ml-1.5 font-bold">×</button>
          </span>
        )}
        <span className="rounded-full bg-[var(--surface2)] px-2.5 py-1 text-xs text-[var(--dim)]">
          {sortLabel}
        </span>
        <span className="mono ml-auto text-sm font-bold">
          {result.isPending ? "検索中…" : `${fmt(total)}件`}
          {result.isFetching && !result.isPending &&
            <span className="ml-1 text-xs font-medium text-[var(--dim)]">更新中…</span>}
        </span>
        {hasNarrowing && (
          <button type="button"
            aria-label="絞り込みを全部解除"
            onClick={() => {
              setQueryDraft("");
              set({ query: "", axis: "all", axisTag: "", domains: [],
                author: "", tag: "", dupOnly: false });
            }}
            className="text-xs font-medium text-[var(--accent)]">
            全部解除
          </button>
        )}
      </div>
      <div className="flex gap-1 rounded-lg bg-[var(--surface2)] p-1"
        role="group" aria-label="ページ種別の切替（作品ページと作者・一覧ページを分ける）">
        {(["work", "nonwork", "unknown"] as PageKind[]).map((kind) => (
          <button key={kind} type="button" aria-pressed={filters.pageKind === kind}
            aria-label={`${PAGE_KIND_LABEL[kind]}だけを表示（${fmt(kindCounts[kind])}件）`}
            onClick={() => set({ pageKind: kind, source: "bookmark" })}
            className={`flex-1 rounded-lg px-1 text-[13px] font-semibold whitespace-nowrap sm:text-sm ${
              filters.pageKind === kind
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "text-[var(--dim)]"
            }`}>
            {kind === "work" ? "作品" : kind === "nonwork" ? "作者・一覧" : "判定不明"}
            <span className="mono ml-1 text-xs font-medium opacity-80">
              {fmt(kindCounts[kind])}
            </span>
          </button>
        ))}
      </div>

      <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="ソースで絞り込み">
        {(mode === "2d"
          ? [["bookmark", "ブックマーク"], ["bookshelf", "本棚"], ["pixiv", "pixivタグ"]] as const
          : [["bookmark", "ブックマーク"]] as const).map(([k, label]) => (
          <Chip key={k} active={filters.source === k && !(k === "bookmark" && filters.domains.length > 0)}
            onClick={() => set(k === "bookmark"
              ? { source: k, domains: [] }
              : { source: k, pageKind: "work" })}>
            {label}
          </Chip>
        ))}
        {mode === "3d" && (() => {
          // Tokyomotion sits in the source row like pixivタグ does on
          // the 2D side: one tap narrows to its work pages (the full
          // site picker below still multi-selects every site).
          const n = (split.domainsByKind.work ?? [])
            .find((d) => d.domain === "tokyomotion.net")?.n ?? 0;
          if (n === 0) return null;
          const active = filters.domains.length === 1 &&
            filters.domains[0] === "tokyomotion.net";
          return (
            <Chip active={active}
              onClick={() => set(active
                ? { domains: [] }
                : { source: "bookmark", domains: ["tokyomotion.net"], pageKind: "work" })}
              label={`tokyomotion（${fmt(n)}件）だけを表示`}>
              {`tokyomotion ${fmt(n)}`}
            </Chip>
          );
        })()}
        <button type="button" aria-expanded={sitesOpen} aria-pressed={filters.domains.length > 0}
          aria-label={sitesOpen ? "サイト別絞り込みを閉じる"
            : filters.domains.length > 0
              ? `サイト ${siteNames.join("、")} を選択中。サイト別絞り込みを開く`
              : "サイト別絞り込みを開く"}
          onClick={() => setSitesOpen(!sitesOpen)}
          className={`shrink-0 rounded-full border px-3 text-sm ${
            filters.domains.length > 0
              ? "border-transparent bg-[var(--accent)] font-semibold text-[var(--on-accent)]"
              : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
          }`}>
          {siteNames.length > 0
            ? `サイト: ${siteNames.slice(0, 2).join("・")}${siteNames.length > 2 ? ` 他${siteNames.length - 2}` : ""}`
            : "サイト"} {sitesOpen ? "▴" : "▾"}
        </button>
      </div>
      {sitesOpen && (
        <div className="mt-2 rounded-lg bg-[var(--surface2)] p-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-[var(--dim)]">サイト（複数選択可）</p>
            {filters.domains.length > 0 && (
              <button type="button" onClick={() => set({ domains: [] })}
                className="shrink-0 text-xs font-medium text-[var(--accent)]">
                解除
              </button>
            )}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="サイトで絞り込み">
            {SITE_GROUPS.map((g) => {
              const n = g.domains.reduce((sum, d) => sum + (domainCount.get(d) ?? 0), 0);
              if (n === 0) return null;
              const active = g.domains.every((d) => filters.domains.includes(d));
              const partial = !active && g.domains.some((d) => filters.domains.includes(d));
              return (
                <Chip key={g.label} active={active} onClick={() => toggleDomains(g.domains)}
                  label={`サイト ${g.label}（${fmt(n)}件）で絞り込み`}>
                  {`${g.label} ${fmt(n)}${partial ? "（一部）" : ""}`}
                </Chip>
              );
            })}
          </div>
          <p className="mt-3 text-xs text-[var(--dim)]">その他のドメイン（件数順）</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="ドメインで絞り込み">
            {otherDomains.map((d) => (
              <Chip key={d.domain} active={filters.domains.includes(d.domain)}
                onClick={() => toggleDomains([d.domain])}
                label={`ドメイン ${d.domain}（${fmt(d.n)}件）で絞り込み`}>
                {`${d.domain} ${fmt(d.n)}`}
              </Chip>
            ))}
          </div>
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[var(--border)] pt-2" role="group" aria-label="軸で絞り込み">
        <Chip active={filters.axis === "all"} onClick={() => set({ axis: "all", axisTag: "" })}
          label={`軸すべて${axisCountLabel("all")}件${filters.axis === "all" ? "（選択中）" : ""}`}>
          {`${filters.axis === "all" ? "✓ " : ""}軸すべて${axisCountLabel("all")}`}
        </Chip>
        {AXES_BY_DIM[mode].map((axis) => (
          <Chip key={axis} active={filters.axis === axis}
            onClick={() => set({ axis, axisTag: "" })}
            label={`${AXIS_LABEL[axis]}${axisCountLabel(axis)}件${filters.axis === axis ? "（選択中）" : ""}で絞り込み`}>
            {`${filters.axis === axis ? "✓ " : ""}${AXIS_LABEL[axis]}${axisCountLabel(axis)}`}
          </Chip>
        ))}
        <Chip active={filters.axis === "none"} onClick={() => set({ axis: "none", axisTag: "" })}
          label={`軸なし${axisCountLabel("none")}件${filters.axis === "none" ? "（選択中）" : ""}`}>
          {`${filters.axis === "none" ? "✓ " : ""}軸なし${axisCountLabel("none")}`}
        </Chip>
      </div>
      {filters.axis !== "all" && filters.axis !== "none" && (
        <div className="mt-1.5 flex flex-wrap gap-1.5" role="group"
          aria-label={`${AXIS_LABEL[filters.axis]}の具体タグで絞り込み`}>
          <SubChip active={filters.axisTag === ""}
            onClick={() => set({ axisTag: "" })}
            label={`${AXIS_LABEL[filters.axis]}すべて${axisCountLabel(filters.axis)}件を表示${filters.axisTag === "" ? "（選択中）" : ""}`}>
            {`${filters.axisTag === "" ? "✓ " : ""}すべて${axisCountLabel(filters.axis)}`}
          </SubChip>
          {/* The selected sub-tag stays visible even when the search
              query narrows its count to 0 and it drops out of the
              candidate list — the selection never just vanishes. */}
          {filters.axisTag && selectedAxisTagCount === undefined && (
            <SubChip active
              onClick={() => set({ axisTag: "" })}
              label={`${AXIS_LABEL[filters.axis]}の${filters.axisTag}（選択中、現在の条件では0件）。タップで解除`}>
              {`✓ ${filters.axisTag} 0`}
            </SubChip>
          )}
          {result.data?.axisTags.map(({ tag, n }) => (
            <SubChip key={tag} active={filters.axisTag === tag}
              onClick={() => set({ axisTag: filters.axisTag === tag ? "" : tag })}
              label={`${AXIS_LABEL[filters.axis as Axis]}の${tag}（${fmt(n)}件）だけを表示${filters.axisTag === tag ? "（選択中）" : ""}`}>
              {`${filters.axisTag === tag ? "✓ " : ""}${tag} ${fmt(n)}`}
            </SubChip>
          ))}
        </div>
      )}
      <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="重複・作者で絞り込み">
        {filters.pageKind !== "nonwork" && (
          <Chip active={filters.dupOnly} onClick={() => set({ dupOnly: !filters.dupOnly })}>
            重複・反復ありのみ
          </Chip>
        )}
        {mode === "2d" && (
          <Chip active={filters.author === "__unknown__"}
            onClick={() => set({ author: filters.author === "__unknown__" ? "" : "__unknown__" })}>
            作者不明のみ
          </Chip>
        )}
        <Chip active={blurAll} onClick={() => onToggleBlur(!blurAll)}
          label={blurAll ? "サムネイルのぼかしを全部解除" : "サムネイルを全部ぼかす"}>
          {blurAll ? "サムネぼかし中" : "サムネ表示中"}
        </Chip>
      </div>

      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        <p className="mono text-sm text-[var(--dim)]" role="status">
          {result.isPending ? "検索中…"
            : `${DIM_LABEL[mode]}・${axisLabel}${filters.axisTag ? ` › ${filters.axisTag}` : ""}${filters.query ? `・検索「${filters.query}」` : ""}：${fmt(total)} 件${result.isFetching ? "（更新中…）" : ""}`}
        </p>
        <label className="flex shrink-0 items-center gap-2 text-sm whitespace-nowrap text-[var(--dim)]">
          並び順
          <select aria-label="並び順" value={filters.sort}
            onChange={(e) => set({ sort: e.target.value as Filters["sort"] })}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[var(--text)]">
            <option value="source">ソース順</option>
            <option value="title">タイトル順</option>
            <option value="dup">刺さり度順（重複・反復）</option>
            {mode === "2d" && <option value="author">作者グループ順</option>}
          </select>
        </label>
      </div>

      {filters.source === "bookmark" && filters.pageKind !== "nonwork" && result.data && (
        <p className="mono mt-1 truncate text-xs text-[var(--dim)]">
          表紙 {fmt(result.data.fetchStats.thumb.ok)}/{fmt(result.data.fetchStats.thumb.total)}
          ・メタ {fmt(result.data.fetchStats.meta.ok)}/{fmt(result.data.fetchStats.meta.total)}
          （取得済み／対象）
        </p>
      )}

      {filters.sort === "author" && (fetchingAuthors || authorUncheckedTotal > 0) && (
        <p className="mono mt-1 text-xs text-[var(--dim)]" role="status">
          {fetchingAuthors
            ? `作者取得中…（残り約${fmt(authorUncheckedTotal)}件）`
            : `作者未取得 約${fmt(authorUncheckedTotal)}件${authorFetchStopped ? "（再読み込みで続き）" : ""}`}
        </p>
      )}

      {result.error && (
        <LoadError message="検索に失敗しました。" error={result.error}
          onRetry={() => void result.refetch()} retrying={result.isFetching} />
      )}
      {result.data && result.data.items.length === 0 && (
        <p className="py-12 text-center text-sm text-[var(--dim)]">
          {DIM_LABEL[mode]}側の{PAGE_KIND_LABEL[filters.pageKind]}に、条件に合う項目がありません。
        </p>
      )}
      <ul className="mt-2 divide-y divide-[var(--border)]">
        {result.data?.items.map((item, index) => (
          <Fragment key={item.id}>
            {item.authorGroup && (item.authorGroup.pos === 0 || index === 0) && (
              <li className="flex items-baseline gap-2 bg-[var(--surface2)] px-2 py-1.5">
                <span className="min-w-0 truncate text-sm font-semibold">
                  {item.authorGroup.label}
                </span>
                <span className="mono shrink-0 text-xs text-[var(--dim)]">
                  {fmt(item.authorGroup.count)} 件
                  {item.authorGroup.pos > 0 && "（続き）"}
                </span>
              </li>
            )}
            <ItemRow item={item}
              thumb={thumbById.get(item.id)} blurAll={blurAll}
              meta={metaById.get(item.id)}
              onTag={(tag) => set({ tag })}
              activeAxis={filters.axis}
              activeAxisTag={filters.axisTag}
              onAxisTag={(axis, term) => {
                set(
                  filters.axis === axis && filters.axisTag === term
                    ? { axisTag: "" }
                    : { axis, axisTag: term },
                );
                // Bring the selection panel back into view so the
                // updated axis + sub-tag selection is actually seen.
                panelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              onAuthor={mode === "2d"
                ? (name) => setFilters({
                    ...DEFAULT_FILTERS, author: name, sort: "dup",
                    pageKind: filters.pageKind,
                  })
                : undefined} />
          </Fragment>
        ))}
      </ul>

      {filters.source === "bookshelf" && (
        <BookshelfImportPanel stats={bookshelfThumbStats} />
      )}

      {total > pageSize && (
        <div className="mt-4 flex items-center justify-between">
          <button type="button" disabled={filters.page === 0}
            onClick={() => set({ page: filters.page - 1 })}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 disabled:opacity-40">
            前へ
          </button>
          <span className="mono text-sm text-[var(--dim)]">{filters.page + 1} / {pages}</span>
          <button type="button" disabled={filters.page + 1 >= pages}
            onClick={() => set({ page: filters.page + 1 })}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 disabled:opacity-40">
            次へ
          </button>
        </div>
      )}
    </div>
  );
}

// Bookshelf cover import. The archives live on the user's PC
// (D:\ech\mng); this server cannot read them, so covers are extracted
// on the PC (one thumbnail per archive, folder structure mirrored)
// and picked here. The panel hands out the extraction script, then
// downscales each picked image in the browser and uploads it in
// batches; the server matches by relative path and stores the cover.
const BOOKSHELF_PS_SCRIPT = [
  "# 本棚サムネ抽出: D:\\ech\\mng のアーカイブごとに先頭画像1枚を表紙サムネとして",
  "# スクリプトと同じ場所の thumbs フォルダへ、フォルダ構造を保って書き出す。",
  "# 使い方: powershell -ExecutionPolicy Bypass -File .\\bookshelf-thumbs.ps1",
  "# 任意: -Root <本棚フォルダ> -Out <出力フォルダ> -SevenZip <7z.exeのパス>",
  "# zip/cbz は標準機能で読める。rar/7z は 7-Zip が必要（無ければスキップして数える）。",
  "# PDF は対象外（スキップして数える）。既に書き出し済みのものは飛ばすので再実行可。",
  "param(",
  "  [string]$Root = 'D:\\ech\\mng',",
  "  [string]$Out = (Join-Path $PSScriptRoot 'thumbs'),",
  "  [string]$SevenZip = ''",
  ")",
  "$ErrorActionPreference = 'Continue'",
  "Add-Type -AssemblyName System.Drawing",
  "Add-Type -AssemblyName System.IO.Compression.FileSystem",
  "if (-not $SevenZip) {",
  "  $cmd = Get-Command 7z -ErrorAction SilentlyContinue",
  "  if ($cmd) { $SevenZip = $cmd.Source }",
  "  elseif (Test-Path 'C:\\Program Files\\7-Zip\\7z.exe') { $SevenZip = 'C:\\Program Files\\7-Zip\\7z.exe' }",
  "}",
  "$imgExt = @('.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp')",
  "$tmpDir = Join-Path $env:TEMP 'bookshelf-thumbs-tmp'",
  "New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null",
  "$done = 0; $skipped = 0; $failed = 0; $noSevenZip = 0; $pdf = 0",
  "",
  "function Save-Thumb([string]$Src, [string]$Dest) {",
  "  $img = [System.Drawing.Image]::FromFile($Src)",
  "  try {",
  "    $scale = [Math]::Min(1.0, 640.0 / [Math]::Max($img.Width, $img.Height))",
  "    $w = [Math]::Max(1, [int]($img.Width * $scale))",
  "    $h = [Math]::Max(1, [int]($img.Height * $scale))",
  "    $bmp = New-Object System.Drawing.Bitmap($w, $h)",
  "    $g = [System.Drawing.Graphics]::FromImage($bmp)",
  "    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic",
  "    $g.DrawImage($img, 0, 0, $w, $h)",
  "    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |",
  "      Where-Object { $_.MimeType -eq 'image/jpeg' }",
  "    $params = New-Object System.Drawing.Imaging.EncoderParameters(1)",
  "    $params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter(",
  "      [System.Drawing.Imaging.Encoder]::Quality, [long]82)",
  "    New-Item -ItemType Directory -Force -Path (Split-Path $Dest) | Out-Null",
  "    $bmp.Save($Dest, $codec, $params)",
  "    $g.Dispose(); $bmp.Dispose()",
  "  } finally { $img.Dispose() }",
  "}",
  "",
  "function Get-FirstImageFromZip([string]$Archive, [string]$Dest) {",
  "  $zip = [System.IO.Compression.ZipFile]::OpenRead($Archive)",
  "  try {",
  "    $entry = $zip.Entries |",
  "      Where-Object { $imgExt -contains [IO.Path]::GetExtension($_.FullName).ToLower() } |",
  "      Sort-Object FullName | Select-Object -First 1",
  "    if (-not $entry) { return $false }",
  "    $tmpFile = Join-Path $tmpDir ('cover' + [IO.Path]::GetExtension($entry.FullName))",
  "    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $tmpFile, $true)",
  "    Save-Thumb $tmpFile $Dest",
  "    return $true",
  "  } finally { $zip.Dispose() }",
  "}",
  "",
  "function Get-FirstImageWith7z([string]$Archive, [string]$Dest) {",
  "  $listing = & $SevenZip l -ba -slt -- $Archive 2>$null",
  "  $paths = @($listing | Where-Object { $_ -like 'Path = *' } |",
  "    ForEach-Object { $_.Substring(7) } |",
  "    Where-Object { $imgExt -contains [IO.Path]::GetExtension($_).ToLower() } |",
  "    Sort-Object)",
  "  if ($paths.Count -eq 0) { return $false }",
  "  Get-ChildItem $tmpDir -File | Remove-Item -Force -ErrorAction SilentlyContinue",
  "  & $SevenZip e -y \"-o$tmpDir\" -- $Archive $paths[0] | Out-Null",
  "  $extracted = Get-ChildItem $tmpDir -File | Select-Object -First 1",
  "  if (-not $extracted) { return $false }",
  "  Save-Thumb $extracted.FullName $Dest",
  "  return $true",
  "}",
  "",
  "$archives = Get-ChildItem -LiteralPath $Root -Recurse -File |",
  "  Where-Object { $_.Extension -in '.zip', '.rar', '.7z', '.cbz', '.pdf' -and",
  "                 $_.FullName -notlike '*\\BEASTARS\\*' }",
  "foreach ($file in $archives) {",
  "  if ($file.Extension -eq '.pdf') { $pdf++; continue }",
  "  $rel = $file.FullName.Substring($Root.Length).TrimStart('\\')",
  "  $dest = Join-Path $Out ([IO.Path]::ChangeExtension($rel, '.jpg'))",
  "  if (Test-Path -LiteralPath $dest) { $skipped++; continue }",
  "  try {",
  "    $ok = $false",
  "    if ($SevenZip) { $ok = Get-FirstImageWith7z $file.FullName $dest }",
  "    elseif ($file.Extension -in '.zip', '.cbz') { $ok = Get-FirstImageFromZip $file.FullName $dest }",
  "    else { $noSevenZip++; continue }",
  "    if ($ok) { $done++ } else { $failed++ }",
  "  } catch { $failed++ }",
  "}",
  "Write-Host \"抽出 $done 件 / 済みスキップ $skipped 件 / 失敗 $failed 件 / 7-Zip無しで未処理 $noSevenZip 件 / PDF対象外 $pdf 件\"",
  "Write-Host \"出力先: $Out （このフォルダをアプリの本棚タブで選んで取り込む）\"",
].join("\r\n");

async function fileToThumbBase64(file: File): Promise<string | null> {
  // Downscale in the browser (max 640px, JPEG) so uploads stay small
  // and stored covers display fast; fall back to the original bytes
  // when decoding is unavailable and the file is already small.
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const g = canvas.getContext("2d");
    if (!g) return null;
    g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.82));
    if (!blob) return null;
    return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
  } catch {
    if (file.size > 1024 * 1024) return null;
    return bytesToBase64(new Uint8Array(await file.arrayBuffer()));
  }
}

function BookshelfImportPanel({ stats }: { stats: { ok: number; total: number } }) {
  const queryClient = useQueryClient();
  const folderInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [summary, setSummary] = useState<string | null>(null);
  const [unmatched, setUnmatched] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const downloadScript = () => {
    const blob = new Blob(["\uFEFF" + BOOKSHELF_PS_SCRIPT], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "bookshelf-thumbs.ps1";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const importFiles = async (files: File[]) => {
    const images = files.filter((f) =>
      /\.(jpe?g|png|webp|gif)$/i.test(f.name) || f.type.startsWith("image/"));
    if (!images.length) {
      setError("画像ファイルが選ばれていない。抽出した thumbs フォルダを選んで。");
      return;
    }
    setBusy(true);
    setError(null);
    setSummary(null);
    setUnmatched([]);
    let imported = 0;
    let missed = 0;
    const missedNames: string[] = [];
    try {
      for (let i = 0; i < images.length; i += 12) {
        const batch = images.slice(i, i + 12);
        setProgress(`取り込み中… ${fmt(Math.min(i + batch.length, images.length))} / ${fmt(images.length)}`);
        const entries: { key: string; dataBase64: string }[] = [];
        for (const file of batch) {
          const dataBase64 = await fileToThumbBase64(file);
          const key = (file as File & { webkitRelativePath?: string })
            .webkitRelativePath || file.name;
          if (dataBase64) entries.push({ key, dataBase64 });
          else { missed += 1; missedNames.push(key); }
        }
        if (!entries.length) continue;
        const res = await api.importBookshelfThumbs({ entries });
        for (const r of res.results) {
          if (r.status === "imported") imported += 1;
          else { missed += 1; missedNames.push(r.key); }
        }
      }
      setSummary(`取り込み ${fmt(imported)} 件 ／ 不一致・読めない ${fmt(missed)} 件`);
      setUnmatched(missedNames.slice(0, 10));
      void queryClient.invalidateQueries({ queryKey: ["thumbs"] });
      void queryClient.invalidateQueries({ queryKey: ["overview"] });
    } catch (e) {
      setError(`取り込みに失敗した。${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
      setProgress("");
    }
  };

  return (
    <section aria-label="本棚サムネイルの取り込み"
      className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <h3 className="text-sm font-semibold">
        本棚サムネイルの取り込み
        <span className="mono ml-2 text-xs font-medium text-[var(--dim)]">
          取り込み済み {fmt(stats.ok)} / {fmt(stats.total)} 件
        </span>
      </h3>
      <details className="mt-2">
        <summary className="cursor-pointer text-xs font-medium text-[var(--dim)]">手順</summary>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs leading-relaxed text-[var(--dim)]">
        <li>
          PCで抽出スクリプトを実行する（
          <button type="button" onClick={downloadScript}
            className="min-h-0 font-medium text-[var(--accent)] underline underline-offset-2"
            aria-label="本棚サムネ抽出スクリプト bookshelf-thumbs.ps1 をダウンロード">
            bookshelf-thumbs.ps1 をダウンロード
          </button>
          して <span className="mono">powershell -ExecutionPolicy Bypass -File .\bookshelf-thumbs.ps1</span>。
          D:\ech\mng のアーカイブごとに先頭画像を thumbs フォルダへ書き出す。rar/7z は 7-Zip が必要）
        </li>
        <li>このアプリ（PCのブラウザでも可）で thumbs フォルダを選ぶ。フォルダ構造で本棚の項目と照合する</li>
        <li>表紙はアプリ側に保存される。以後はPCなしで表示され、再取り込みで上書きできる</li>
      </ol>
      </details>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={busy}
          onClick={() => folderInput.current?.click()}
          className="rounded-lg bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50">
          {busy ? progress || "取り込み中…" : "thumbs フォルダを選んで取り込む"}
        </button>
        <button type="button" disabled={busy}
          onClick={() => filesInput.current?.click()}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 text-sm disabled:opacity-50">
          画像ファイルを選ぶ
        </button>
      </div>
      <input ref={folderInput} type="file" accept="image/*" multiple hidden
        aria-label="抽出した表紙画像のフォルダを選択"
        {...({ webkitdirectory: "" } as Record<string, string>)}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          void importFiles(files);
        }} />
      <input ref={filesInput} type="file" accept="image/*" multiple hidden
        aria-label="抽出した表紙画像ファイルを選択"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          void importFiles(files);
        }} />
      {summary && <p className="mt-2 text-xs leading-relaxed" role="status">{summary}</p>}
      {unmatched.length > 0 && (
        <p className="mono mt-1 text-xs leading-relaxed break-all text-[var(--dim)]">
          一致しなかった例: {unmatched.join("、")}
        </p>
      )}
      {error && <p className="mt-2 text-xs" role="alert">{error}</p>}
    </section>
  );
}

function ThumbBox({ item, thumb, blurAll }: {
  item: Item; thumb: Thumb | undefined; blurAll: boolean;
}) {
  const [revealed, setRevealed] = useState(false);
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const retry = useMutation({
    mutationFn: () => api.resolveThumbnails({ ids: [item.id], force: true }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["thumbs"] });
      void queryClient.invalidateQueries({ queryKey: ["overview"] });
    },
  });
  const boxClass =
    "relative block h-[72px] w-14 shrink-0 overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface2)] sm:h-20 sm:w-16";
  const cachedUrl = useCachedThumbUrl(thumb);

  if (item.source === "pixiv") {
    return (
      <span className={boxClass} role="img" aria-label="pixivタグのため表紙対象外">
        <span className="flex h-full flex-col items-center justify-center gap-1 text-[var(--dim)]">
          <span className="text-base font-bold">タグ</span>
          <span className="text-[10px]">表紙対象外</span>
        </span>
      </span>
    );
  }
  if (item.source === "bookshelf" && thumb?.status !== "ok") {
    return (
      <span className={boxClass} role="img" aria-label="本棚サムネイル未取り込み">
        <span className="flex h-full flex-col items-center justify-center gap-1 text-[var(--dim)]">
          <span className="text-base font-bold">本棚</span>
          <span className="text-[10px]">{thumb ? "未取り込み" : "確認中…"}</span>
        </span>
      </span>
    );
  }
  if (item.pageKind === "nonwork") {
    return (
      <span className={boxClass} role="img" aria-label="作者・一覧ページのため表紙対象外">
        <span className="flex h-full flex-col items-center justify-center gap-1 px-1 text-center text-[var(--dim)]">
          <span className="text-sm font-bold">一覧</span>
          <span className="text-[10px] leading-tight">作者・一覧ページ</span>
        </span>
      </span>
    );
  }
  if (!thumb) {
    return (
      <span className={`${boxClass} animate-pulse`} role="img" aria-label="表紙サムネイル取得中">
        <span className="flex h-full items-center justify-center text-[10px] text-[var(--dim)]">
          取得中…
        </span>
      </span>
    );
  }
  if (thumb.status === "ok" && thumb.url) {
    const blurred = blurAll && !revealed;
    const url = cachedUrl ?? thumb.url;
    return (
      <>
        <button type="button" className={boxClass} aria-haspopup="dialog"
          aria-label={blurred
            ? `${item.title} の表紙を拡大表示（ぼかしも解除）`
            : `${item.title} の表紙を拡大表示`}
          onClick={() => { setRevealed(true); setOpen(true); }}>
          <img src={url} alt="" aria-hidden="true" loading="lazy" decoding="async"
            className={`h-full w-full object-cover transition-[filter] ${
              blurred ? "scale-110 blur-md" : ""
            }`} />
          {blurred && (
            <span className="absolute inset-x-0 bottom-0 bg-black/55 py-0.5 text-center text-[10px] font-medium text-white">
              ぼかし中
            </span>
          )}
        </button>
        {open && (
          <ThumbLightbox item={item} url={url} blurAll={blurAll} blurred={blurred}
            onToggleBlur={() => setRevealed(!revealed)}
            onClose={() => setOpen(false)} />
        )}
      </>
    );
  }
  const initial = (item.domain ?? "?").charAt(0).toUpperCase();
  return (
    <button type="button" className={boxClass} disabled={retry.isPending}
      aria-label={`${item.title} の表紙サムネイルは取得不可（${thumb.reason ?? "理由不明"}）。タップで再取得`}
      onClick={() => retry.mutate()}>
      <span className="flex h-full flex-col items-center justify-center gap-0.5 px-1 text-[var(--dim)]">
        <span className="mono text-lg font-bold">{initial}</span>
        <span className="text-[10px] leading-tight">
          {retry.isPending ? "再取得中…" : "取得不可"}
        </span>
      </span>
    </button>
  );
}

// Enlarged cover view: tap anywhere around the image (or Esc / ×) to return.
// Tapping the image itself toggles its blur when bulk blur is on.
function ThumbLightbox({ item, url, blurAll, blurred, onToggleBlur, onClose }: {
  item: Item; url: string; blurAll: boolean; blurred: boolean;
  onToggleBlur: () => void; onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.documentElement.style.overflow = prevOverflow;
    };
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label={`${item.title} の表紙拡大表示`}
      className="thumb-backdrop fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/85 px-4 pt-safe-offset-4 pb-safe-offset-4"
      onClick={onClose}>
      <button type="button" autoFocus aria-label="拡大表示を閉じる" onClick={onClose}
        className="absolute top-4 right-4 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-xl leading-none text-white">
        ×
      </button>
      <figure className="thumb-pop flex max-h-full flex-col items-center">
        <button type="button"
          aria-label={blurred
            ? `${item.title} の表紙のぼかしを解除`
            : blurAll
              ? `${item.title} の表紙をぼかす`
              : `${item.title} の表紙`}
          onClick={(e) => { e.stopPropagation(); if (blurAll) onToggleBlur(); }}
          className="relative block min-h-0 overflow-hidden rounded-lg shadow-2xl">
          <img src={url} alt={`${item.title} の表紙`} draggable={false}
            className={`max-h-[78dvh] w-auto max-w-[92vw] object-contain transition-[filter] ${
              blurred ? "scale-105 blur-xl" : ""
            }`} />
          {blurred && (
            <span className="absolute inset-x-0 bottom-0 bg-black/55 py-1.5 text-center text-xs font-medium text-white">
              ぼかし中（画像タップで解除）
            </span>
          )}
        </button>
        <figcaption className="mt-3 max-w-[92vw] text-center">
          <span className="block break-words text-sm font-medium text-white">
            {item.title}
          </span>
          <span className="mono mt-0.5 block text-xs text-white/60">
            {[item.domain, "周りをタップで戻る"].filter(Boolean).join(" ・ ")}
          </span>
        </figcaption>
      </figure>
    </div>
  );
}

function MetaBlock({ item, meta, onTag, onAuthor, creatorUrl }: {
  item: Item; meta: Meta | undefined; onTag: (tag: string) => void;
  onAuthor?: (name: string) => void; creatorUrl: string | null;
}) {
  const queryClient = useQueryClient();
  const retry = useMutation({
    mutationFn: () => api.resolveMetadata({ ids: [item.id], force: true }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["metas"] });
      void queryClient.invalidateQueries({ queryKey: ["overview"] });
      void queryClient.invalidateQueries({ queryKey: ["items"] });
      void queryClient.invalidateQueries({ queryKey: ["duplicates"] });
    },
  });
  if (item.source !== "bookmark") return null;
  if (item.pageKind === "nonwork") return null;
  const effective = meta ?? (item.meta ? { ...item.meta, id: item.id } : undefined);
  if (!effective) {
    return <p className="mt-1 text-xs text-[var(--dim)]">メタデータ取得中…</p>;
  }
  if (effective.status !== "ok") {
    return (
      <p className="mt-1 text-xs text-[var(--dim)]">
        メタデータ取得不可
        <button type="button" disabled={retry.isPending} onClick={() => retry.mutate()}
          aria-label={`${item.title} のメタデータを再取得`}
          className="ml-2 font-medium text-[var(--accent)] disabled:opacity-50">
          {retry.isPending ? "再取得中…" : "再取得"}
        </button>
      </p>
    );
  }
  const authors = splitNames(effective.author);
  const circles = splitNames(effective.circle);
  const nameLinks = (names: string[], externalFirst: boolean): ReactNode =>
    names.map((name, i) => (
      <span key={name}>
        {i > 0 && "、"}
        <AuthorLink name={name} url={externalFirst && i === 0 ? creatorUrl : null}
          onAuthor={onAuthor} />
      </span>
    ));
  const fields: ReactNode[] = [
    authors.length ? <>作者 {nameLinks(authors, true)}</> : null,
    // Circle links externally only when it is the creator (no author);
    // otherwise it filters in-app via the merged entity alias.
    circles.length ? <>サークル {nameLinks(circles, !authors.length)}</> : null,
    effective.series ? `シリーズ ${effective.series}` : null,
    effective.language ? `言語 ${effective.language}` : null,
    effective.pageCount != null ? `${fmt(effective.pageCount)}ページ` : null,
  ].filter(Boolean);
  return (
    <div className="mt-1">
      {fields.length > 0 && (
        <p className="text-xs leading-relaxed">
          {fields.map((field, i) => (
            <span key={i}>{i > 0 && " ・ "}{field}</span>
          ))}
        </p>
      )}
      {effective.tags.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {effective.tags.slice(0, 8).map((tag) => (
              <span key={tag}
                className="rounded-full bg-[var(--surface2)] px-2 py-0.5 text-[11px] leading-5">
                {tag}
              </span>
            ) : (
              <button key={tag} type="button" onClick={() => onTag(tag)}
                aria-label={`タグ ${tag} で絞り込み`}
                className="min-h-0 rounded-full bg-[var(--surface2)] px-2 py-0.5 text-[11px] leading-5">
                {tag}
              </button>
            )
          ))}
          {effective.tags.length > 8 && (
            <span className="px-1 py-0.5 text-[11px] text-[var(--dim)]">
              他{effective.tags.length - 8}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

// kemono項目の開き先。既定は後釜pawchive.pw版URL（タイトルもボタンも）。
// pawchiveに対応が無いと分かったものだけkemono.cr側に切り替え、ボタンの
// 表示も変える。対応の有無はURLの形（ファイル単体・直接ファイルは対応なし）
// と、サムネイル／メタデータの取得結果（取得できていれば対応あり、
// pawchive側404なら対応なし）で判定し、未判定の間はpawchiveを既定にする。
function kemonoLink(item: Item, thumb: Thumb | undefined, meta: Meta | undefined):
  { href: string; label: string; aria: string; destination: string; missing: boolean } | null {
  if (!item.url) return null;
  let url: URL;
  try {
    url = new URL(item.url);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, "");
  if (host === "pawchive.pw") {
    return {
      href: item.url, missing: false, destination: "pawchive.pw",
      label: "pawchive.pwで開く ↗",
      aria: `${item.title} をpawchive.pwで開く`,
    };
  }
  if (host !== "kemono.cr" && !host.endsWith(".kemono.cr")) return null;
  const filePage = url.pathname.startsWith("/file/");
  const directFile = url.pathname.startsWith("/data/");
  const effectiveMeta = meta ?? item.meta ?? undefined;
  // サムネイルの「画像なし／表紙取得失敗」はpawchiveの投稿取得自体は
  // 成功している証拠なので、対応ありとして扱う。
  const exists =
    thumb?.status === "ok" ||
    effectiveMeta?.status === "ok" ||
    thumb?.reason?.startsWith("pawchiveに画像なし") === true ||
    thumb?.reason?.startsWith("pawchive表紙取得失敗") === true;
  const notFound = !exists &&
    [thumb?.reason, effectiveMeta?.reason].some((r) => r?.includes("HTTP 404"));
  if (filePage || directFile || notFound) {
    return {
      href: item.url, missing: true,
      destination: directFile ? "元リンク" : "kemono.cr",
      label: directFile
        ? "pawchiveなし・元リンクで開く ↗"
        : "pawchiveなし・kemono.crで開く ↗",
      aria: `${item.title} はpawchiveに対応がないため${directFile ? "元リンク" : "kemono.cr"}で開く`,
    };
  }
  return {
    href: `https://pawchive.pw${url.pathname}${url.search}${url.hash}`,
    missing: false, destination: "pawchive.pw",
    label: "pawchive.pwで開く ↗",
    aria: `${item.title} をpawchive.pwで開く`,
  };
}

// hitomi/nozomi reader bookmarks often point mid-work
// (reader/<id>.html#37, doujinshi/...-<id>.html#13). Tapping one
// opens page 1 of the same work instead; the stored URL is unchanged
// and the row says which page the bookmark pointed at. Listing /
// artist / search pages are untouched.
function hitomiFirstPage(item: Item): { href: string; fromPage: number } | null {
  if (!item.url) return null;
  let url: URL;
  try {
    url = new URL(item.url);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, "");
  if (host !== "hitomi.la" && host !== "nozomi.la") return null;
  if (!/^\/(reader|doujinshi|manga|cg|imageset|gamecg|anime)\//.test(url.pathname)) {
    return null;
  }
  const m = url.hash.match(/^#(\d+)$/);
  const page = m ? Number(m[1]) : 0;
  if (!page || page <= 1) return null;
  url.hash = "1";
  return { href: url.toString(), fromPage: page };
}

function ItemRow({ item, thumb, blurAll, meta: metaProp, onTag, onAuthor, activeAxis, activeAxisTag, onAxisTag }: {
  item: Item; thumb: Thumb | undefined; blurAll: boolean;
  meta: Meta | undefined; onTag: (tag: string) => void;
  onAuthor?: (name: string) => void;
  activeAxis: "all" | Axis | "none";
  activeAxisTag: string;
  onAxisTag: (axis: Axis, term: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["items"] });
    void queryClient.invalidateQueries({ queryKey: ["overview"] });
    void queryClient.invalidateQueries({ queryKey: ["duplicates"] });
  };
  const update = useMutation({
    mutationFn: (args: { dimension: Dimension; axes: Axis[] }) =>
      api.updateItem({ id: item.id, ...args }),
    onSuccess: () => { setEditing(false); invalidate(); },
  });
  const reset = useMutation({
    mutationFn: () => api.resetItem({ id: item.id }),
    onSuccess: () => { setEditing(false); invalidate(); },
  });
  const [draftDim, setDraftDim] = useState<Dimension>(item.dimension);
  const [draftAxes, setDraftAxes] = useState<Axis[]>(item.axes);

  const meta = [
    DIM_LABEL[item.dimension],
    item.source === "bookmark"
      ? (item.pageKind === "work" ? "作品" : item.pageKind === "nonwork" ? "作者・一覧" : "判定不明")
      : SOURCE_LABEL[item.source],
    item.domain,
    item.folderPath,
    item.count != null ? `${fmt(item.count)} 件` : null,
    item.inBookshelf ? "本棚にもあり" : null,
  ].filter(Boolean).join(" ・ ");
  const link = kemonoLink(item, thumb, metaProp);
  const hitomi = link ? null : hitomiFirstPage(item);
  const titleHref = link?.href ?? hitomi?.href ?? item.url;
  const metaCreator = item.creator ? null : metaCreatorFallback(item, metaProp);
  const creator = item.creator ?? metaCreator?.name ?? null;
  const creatorUrl = item.creatorUrl ?? metaCreator?.url ?? null;

  return (
    <li className="py-3">
      <div className="flex items-start gap-2.5">
        <ThumbBox item={item} thumb={thumb} blurAll={blurAll} />
        <div className="min-w-0 flex-1">
          {titleHref ? (
            <a href={titleHref} target="_blank" rel="noreferrer"
              aria-label={link
                ? `${item.title}（${link.missing ? "pawchiveなし・" : ""}${link.destination}で開く）`
                : hitomi
                  ? `${item.title}（hitomiの1ページ目を開く。ブックマークは${hitomi.fromPage}ページ目）`
                  : undefined}
              className="break-words text-sm font-medium underline decoration-[var(--border)] underline-offset-2">
              {item.title || titleHref}
            </a>
          ) : (
            <span className="break-words text-sm font-medium">{item.title}</span>
          )}
          <p className="mono mt-0.5 break-words text-xs text-[var(--dim)]">{meta}</p>
          {hitomi && (
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              ブクマは{hitomi.fromPage}ページ目 → 1ページ目を開く
            </p>
          )}
          {link && (
            <p className="mt-1.5 flex flex-wrap gap-1.5">
              <a href={link.href} target="_blank" rel="noreferrer"
                aria-label={link.aria}
                className={link.missing
                  ? "inline-flex min-h-0 items-center rounded-full border border-dashed border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-xs leading-4 font-medium text-[var(--dim)]"
                  : "inline-flex min-h-0 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-xs leading-4 font-medium"}>
                {link.label}
              </a>
            </p>
          )}
          {item.source !== "pixiv" && (
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              {creator
                ? <>作者: <AuthorLink name={creator} url={creatorUrl} onAuthor={onAuthor} />
</>
                : "作者不明"}
            </p>
          )}
          {item.dupScore > 0 && (
            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
              <span className="mono rounded bg-[var(--accent)] px-1.5 py-0.5 font-bold text-[var(--on-accent)]">
                刺さり度 {item.dupScore.toFixed(1)}
              </span>
              <span className="min-w-0 truncate text-[var(--dim)]">{item.dupBasis.join(" ・ ")}</span>
            </p>
          )}
          {item.axes.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {item.axes.map((axis) => {
                const hits = item.axisHits[axis] ?? [];
                // Each reason term is its own tap target: it selects
                // that axis + that exact sub-tag (tap again clears).
                const tappable = AXES_BY_DIM[item.dimension].includes(axis);
                return (
                  <span key={axis} className="rounded-full border px-2 py-0.5 text-[11px] leading-4"
                    style={{ borderColor: AXIS_COLOR[axis], color: AXIS_COLOR[axis] }}>
                    {AXIS_LABEL[axis]}
                    {hits.length > 0 && "："}
                    {hits.map((term, i) => {
                      const selected = activeAxis === axis && activeAxisTag === term;
                      return (
                        <Fragment key={term}>
                          {i > 0 && "・"}
                            <button type="button" aria-pressed={selected}
                              aria-label={selected
                                ? `${AXIS_LABEL[axis]}の${term}の絞り込みを解除`
                                : `${AXIS_LABEL[axis]}の${term}だけに絞り込み`}
                              onClick={() => onAxisTag(axis, term)}
                              className={`min-h-0 px-0.5 underline decoration-dotted underline-offset-2 ${
                                selected ? "font-bold decoration-solid" : ""
                              }`}>
                              {term}
                            </button>
                          ) : (
                            <span>{term}</span>
                          )}
                        </Fragment>
                      );
                    })}
                    {hits.length === 0 && item.overridden && "：手動"}
                  </span>
                );
              })}
            </div>
          )}
          <MetaBlock item={item} meta={metaProp} onTag={onTag}
            onAuthor={onAuthor} creatorUrl={creatorUrl} />
        </div>
        <button type="button" aria-label={`${item.title} の分類を修正`}
          onClick={() => { setDraftDim(item.dimension); setDraftAxes(item.axes); setEditing(!editing); }}
          className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs">
          修正
        </button>
      </div>

      {editing && (
        <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
          <p className="mb-2 text-xs text-[var(--dim)]">
            判定: {item.dimensionBasis}
            {item.source === "bookmark" &&
              ` ・ ${PAGE_KIND_LABEL[item.pageKind]}（${item.pageKindBasis}）`}
          </p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="次元を選択">
            {(["2d", "3d", "other"] as Dimension[]).map((d) => (
              <Chip key={d} active={draftDim === d} onClick={() => setDraftDim(d)}>{DIM_LABEL[d]}</Chip>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="軸を選択">
            {[...AXES_BY_DIM[draftDim],
              ...draftAxes.filter((a) => !AXES_BY_DIM[draftDim].includes(a))].map((axis) => (
              <Chip key={axis} active={draftAxes.includes(axis)}
                onClick={() => setDraftAxes(draftAxes.includes(axis)
                  ? draftAxes.filter((a) => a !== axis)
                  : [...draftAxes, axis])}>
                {AXIS_LABEL[axis]}
              </Chip>
            ))}
          </div>
          {(update.error || reset.error) && (
            <p role="alert" className="mt-2 text-sm">保存に失敗しました。{String(update.error ?? reset.error)}</p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={update.isPending}
              onClick={() => update.mutate({ dimension: draftDim, axes: draftAxes })}
              className="rounded-lg bg-[var(--accent)] px-4 font-semibold text-[var(--on-accent)] disabled:opacity-50">
              {update.isPending ? "保存中…" : "保存"}
            </button>
            {item.overridden && (
              <button type="button" disabled={reset.isPending} onClick={() => reset.mutate()}
                className="rounded-lg border border-[var(--border)] px-4 disabled:opacity-50">
                自動判定に戻す
              </button>
            )}
            <button type="button" onClick={() => setEditing(false)}
              className="rounded-lg px-3 text-[var(--dim)]">
              閉じる
            </button>
          </div>
        </div>
      )}
    </li>
  );
}


// ---------- duplicates ----------

function CreatorRow({ g, max, jumpTo, note }: {
  g: CreatorGroup; max: number; jumpTo: (p: JumpPatch) => void; note?: string;
}) {
  return (
    <li>
      <button type="button" onClick={() => jumpTo({ author: g.label, sort: "dup" })}
        aria-label={`作者 ${g.label} の項目を見る`}
        className="flex w-full items-center gap-3 py-2.5 text-left">
        <span className="w-32 shrink-0 truncate text-sm font-medium">{g.label}</span>
        <span className="flex h-3.5 flex-1 overflow-hidden rounded bg-[var(--surface2)]"
          style={{ maxWidth: `${(g.n / max) * 100}%`, minWidth: "2rem" }}>
          {g.bookshelfN > 0 && (
            <span style={{ width: `${(g.bookshelfN / g.n) * 100}%`, background: "var(--d2)" }} />
          )}
          {g.bookmarkN > 0 && (
            <span style={{ width: `${(g.bookmarkN / g.n) * 100}%`, background: "var(--d3)" }} />
          )}
        </span>
        <span className="mono w-14 shrink-0 text-right text-sm">{fmt(g.n)} 件</span>
      </button>
      <p className="mono pb-2 text-xs text-[var(--dim)]">
        本棚 {fmt(g.bookshelfN)} ・ ブクマ {fmt(g.bookmarkN)}
        {g.domains.length > 0 && ` ・ ${g.domains.map((d) => `${d.domain} ${d.n}`).join(" / ")}`}
        {g.aliases.length > 0 && ` ・ 別名: ${g.aliases.join("、")}`}
      </p>
      {note && <p className="pb-2 text-xs text-[var(--dim)]">{note}</p>}
    </li>
  );
}

function DupTab({ mode, jumpTo }: { mode: Dimension; jumpTo: (p: JumpPatch) => void }) {
  const dup = useQuery({
    queryKey: ["duplicates", mode],
    queryFn: () => api.getDuplicates({ dimension: mode }),
    ...READ_RETRY,
  });
  if (dup.isPending) return <p className="py-16 text-center text-sm text-[var(--dim)]">重複を集計中…</p>;
  if (dup.error || !dup.data) {
    return (
      <LoadError message="読み込めませんでした。" error={dup.error}
        onRetry={() => void dup.refetch()} retrying={dup.isFetching} />
    );
  }
  const d = dup.data;
  const maxCreator = d.creatorGroups[0]?.n ?? 1;
  const maxBookmarkCreator = d.bookmarkCreatorGroups[0]?.bookmarkN ?? 1;
  const maxTitle = d.titleGroups[0]?.n ?? 1;
  const maxDk = d.domainKeywordGroups[0]?.n ?? 1;
  return (
    <div>
      <section aria-label="重複の読み方">
        <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-bold">重複＝刺さり度（{DIM_LABEL[mode]}）</h2>
          <span className="mono text-xs text-[var(--dim)]">
            反復信号あり {fmt(d.stats.scoredItems)} / {fmt(d.stats.totalItems)} 件
            {mode !== "other" && ` ・ その他${fmt(d.dimensionCounts.other)}件は含めない`}
          </span>
        </div>
      </section>

      {mode === "2d" && (
        <>
      <SectionTitle>作者の反復（2次元内・ソース横断）</SectionTitle>
      <p className="mono mb-3 text-xs text-[var(--dim)]">
        作者抽出: ブクマ {fmt(d.stats.authorKnownBookmark)} 件 ／ 作者不明 {fmt(d.stats.authorUnknownBookmark)} 件、
        本棚 {fmt(d.stats.authorKnownBookshelf)} 件 ／ 作者フォルダなし {fmt(d.stats.authorUnknownBookshelf)} 件
      </p>
      <ul className="divide-y divide-[var(--border)]">
        {d.creatorGroups.slice(0, 20).map((g) => (
          <CreatorRow key={g.label} g={g} max={maxCreator} jumpTo={jumpTo} />
        ))}
      </ul>

      <SectionTitle>ブックマーク側で繰り返し保存してる作者</SectionTitle>
      <ul className="divide-y divide-[var(--border)]">
        {d.bookmarkCreatorGroups.map((g) => (
          <CreatorRow key={g.label} g={g} max={maxBookmarkCreator} jumpTo={jumpTo} />
        ))}
      </ul>

        </>
      )}

      <SectionTitle>同名タイトルの重複</SectionTitle>
      <ul className="divide-y divide-[var(--border)]">
        {d.titleGroups.map((g) => (
          <li key={g.label}>
            <button type="button" onClick={() => jumpTo({ query: g.query, sort: "dup" })}
              aria-label={`同名タイトル ${g.label} を見る`}
              className="flex w-full items-center gap-3 py-2.5 text-left">
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{g.label}</span>
              <span className="h-3.5 w-24 shrink-0 overflow-hidden rounded bg-[var(--surface2)]">
                <span className="block h-full rounded"
                  style={{ width: `${(g.n / maxTitle) * 100}%`, background: "var(--accent)" }} />
              </span>
              <span className="mono w-20 shrink-0 text-right text-sm">
                ×{g.n}
                <span className="text-[var(--dim)]"> 本{g.bookshelfN}/ブ{g.bookmarkN}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>

      <SectionTitle>ドメイン×キーワードの反復</SectionTitle>
      <ul className="divide-y divide-[var(--border)]">
        {d.domainKeywordGroups.map((g) => {
          const inner = (
            <>
              <span className="mono min-w-0 flex-1 truncate text-sm">
                {g.domain} × {g.keyword}
              </span>
              <span className="h-3.5 w-24 shrink-0 overflow-hidden rounded bg-[var(--surface2)]">
                <span className="block h-full rounded"
                  style={{ width: `${(g.n / maxDk) * 100}%`, background: "var(--axis-body)" }} />
              </span>
              <span className="mono w-20 shrink-0 text-right text-sm">
                {fmt(g.n)}<span className="text-[var(--dim)]"> / {fmt(g.domainTotal)}</span>
              </span>
            </>
          );
          return (
            <li key={`${g.domain}-${g.keyword}`}>
                <div className="flex w-full items-center gap-3 py-2.5">{inner}</div>
              ) : (
                <button type="button"
                  onClick={() => jumpTo({ source: "bookmark", domains: [g.domain], query: g.keyword, sort: "dup" })}
                  aria-label={`${g.domain} の ${g.keyword} を見る`}
                  className="flex w-full items-center gap-3 py-2.5 text-left">
                  {inner}
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {mode === "2d" && (
        <>
      <SectionTitle>作者不明の内訳</SectionTitle>
      <ul className="divide-y divide-[var(--border)]">
        {d.stats.unknownByDomain.map((u) => (
          <li key={u.domain}>
            <button type="button"
              onClick={() => jumpTo({ source: "bookmark", domains: [u.domain], author: "__unknown__" })}
              aria-label={`${u.domain} の作者不明ブックマークを見る`}
              className="flex w-full items-center justify-between gap-3 py-2.5 text-left">
              <span className="mono truncate text-sm">{u.domain}</span>
              <span className="mono shrink-0 text-sm">
                作者不明 {fmt(u.n)}<span className="text-[var(--dim)]"> / {fmt(u.total)} 件</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
        </>
      )}
      <Fold label="集計の読み方">
        <div className="space-y-2 text-sm leading-relaxed text-[var(--dim)]">
          <p>
            少しでも刺さったら開く・一気にブクマする収集だから、重なってるものほど
            刺さってる、という読み。集計は{DIM_LABEL[mode]}の項目だけで行い、次元をまたいで合算しない。
            {mode === "2d"
              ? "スコアは2×log2(同名タイトル数)＋log2(同作者の件数)＋0.5×log2(同ドメイン×キーワード件数)＋本棚にもあれば2。"
              : "スコアは2×log2(同名タイトル数)＋0.5×log2(同ドメイン×キーワード件数)。作者の反復は2次元側で集計する。"}
          </p>
          <p className="mono text-xs">
            定型タイトル{d.stats.genericExamples.map((e) => `「${e.title}」${e.n}件`).join("・")}
            {d.stats.templateKeywordExample &&
          </p>
          {mode === "2d" && (
            <p>
              作者は本棚フォルダとブックマーク抽出（hitomi・pixiv・kemono／pawchive・
              [サークル (作者)]・メタデータ作者／サークル、表記ゆれ正規化済み）を
              同一人物で束ねる。作者不明は推測で埋めていない。
            </p>
          )}
        </div>
      </Fold>
    </div>
  );
}

// ---------- rankings ----------

const AUTHOR_NOTES: Record<string, string> = {
  "隠れエリア": "FANBOX投稿アーカイブ。冊数=作品数ではない",
  "拝一樹": "シリーズ＋NoText差分まで揃える完全収集型。タイトルに要素が出ない",
  "Ie": "サキュバス・メイド・姉・催眠。短編を大量に",
  "とらいし666": "バニー26・水着13・ギャル7。身体・衣装軸が最も明確",
  "橘由宇": "堕ち・敗北の密度が高い落差軸",
  "MM": "ギャル＋催眠の組み合わせ",
};

// Author aggregation is a 2D-side item: creators are bundled from 2D
// items only (bookshelf folders + 2D bookmarks + fetched metadata).
function AuthorTab({ data, split, jumpTo }: {
  data: Overview; split: Split; jumpTo: (p: JumpPatch) => void;
}) {
  const dup = useQuery({
    queryKey: ["duplicates", "2d"],
    queryFn: () => api.getDuplicates({ dimension: "2d" }),
    ...READ_RETRY,
  });
  const creators = dup.data?.creatorGroups ?? [];
  const maxCreator = creators[0]?.n ?? 1;
  return (
    <div>
      <SectionTitle>作者ランキング（2次元）</SectionTitle>
      {dup.isPending && <p className="py-8 text-center text-sm text-[var(--dim)]">作者を集計中…</p>}
      {dup.error && (
        <LoadError message="作者ランキングを読み込めませんでした。" error={dup.error}
          onRetry={() => void dup.refetch()} retrying={dup.isFetching} />
      )}
      {dup.data && (
        <>
          <p className="mono mb-2 text-xs text-[var(--dim)]">
            ブクマ作者あり {fmt(dup.data.stats.authorKnownBookmark)} ／ 不明 {fmt(dup.data.stats.authorUnknownBookmark)} ・
            本棚 {fmt(dup.data.stats.authorKnownBookshelf)} ／ フォルダなし {fmt(dup.data.stats.authorUnknownBookshelf)}
          </p>
          <ul className="divide-y divide-[var(--border)]">
            {creators.map((g) => (
              <CreatorRow key={g.label} g={g} max={maxCreator} jumpTo={jumpTo}
                note={AUTHOR_NOTES[g.label]} />
            ))}
          </ul>
        </>
      )}

      <SectionTitle>タグランキング（2次元・メタデータ取得分）</SectionTitle>
      {split.topTags.length === 0 ? (
        <p className="mono mb-3 text-xs text-[var(--dim)]">
          メタデータ取得済み {fmt(split.metaStats.ok)} ／ 取得不可 {fmt(split.metaStats.failed)} ／ 未取得 {fmt(split.metaStats.unchecked)}
        </p>
      ) : (
        <>
          <p className="mono mb-2 text-xs text-[var(--dim)]">
            取得済み{fmt(split.metaStats.ok)}件中の頻度 ・ 未取得{fmt(split.metaStats.unchecked)} ・ 取得不可{fmt(split.metaStats.failed)}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {split.topTags.map((t) => (
                <span key={t.tag}
                  className="inline-flex min-h-9 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-sm">
                  {t.tag} <span className="mono ml-1 text-[var(--dim)]">{fmt(t.n)}</span>
                </span>
              ) : (
                <button key={t.tag} type="button"
                  onClick={() => jumpTo({ source: "bookmark", tag: t.tag, dimension: "2d" })}
                  aria-label={`タグ ${t.tag}（${t.n}件）で絞り込み`}
                  className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-sm">
                  {t.tag} <span className="mono text-[var(--dim)]">{fmt(t.n)}</span>
                </button>
              )
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// Domain aggregation is a 3D-side item: counts are 3D bookmarks only,
// even for domains that also hold 2D items.
function DomainTab({ split, otherCount, jumpTo }: {
  split: Split; otherCount: number; jumpTo: (p: JumpPatch) => void;
}) {
  const domains = (split.domainsByKind.work ?? []).slice(0, 40);
  const maxDomain = domains[0]?.n ?? 1;
  return (
    <div>
      <SectionTitle>ブックマークの保存先ドメイン（3次元）</SectionTitle>
      <p className="mono mb-2 text-xs text-[var(--dim)]">
        作品{fmt(split.pageKindCounts.work)} ／ 作者・一覧{fmt(split.pageKindCounts.nonwork)} ／
        判定不明{fmt(split.pageKindCounts.unknown)} ・ その他{fmt(otherCount)}件は含めない
      </p>
      {domains.length === 0 ? (
        <p className="py-12 text-center text-sm text-[var(--dim)]">3次元のブックマークがありません。</p>
      ) : (
        <ul className="divide-y divide-[var(--border)]">
          {domains.map((d) => (
            <li key={d.domain}>
              <button type="button"
                onClick={() => jumpTo({ source: "bookmark", domains: [d.domain], dimension: "3d" })}
                aria-label={`ドメイン ${d.domain} の3次元ブックマークを見る`}
                className="flex w-full items-center gap-3 py-2.5 text-left">
                <span className="mono w-40 shrink-0 truncate text-sm">{d.domain}</span>
                <span className="flex h-3.5 flex-1 overflow-hidden rounded bg-[var(--surface2)]"
                  style={{ maxWidth: `${(d.n / maxDomain) * 100}%`, minWidth: "2rem" }}>
                  <span className="block h-full" style={{ width: "100%", background: DIM_COLOR["3d"] }} />
                </span>
                <span className="mono w-14 shrink-0 text-right text-sm">{fmt(d.n)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- notes ----------

function NotesTab() {
  const sections: {
    id: string;
    scope: string;
    scopeColor: string;
    title: string;
    confidence: string;
    notes: { title: string; body: string[] }[];
  }[] = [
    {
      id: "notes-common",
      scope: "共通",
      scopeColor: "var(--accent)",
      title: "共通の核",
      confidence: "確からしさ：高〜中（本人申告と複数ソースの一致が根拠）",
      notes: [
        {
          title: "意志を迂回して、身体が先に決める構造",
          body: [
            "2次元でも3次元でも核は同じで、本人の意志や抵抗を迂回して、身体・周期・催眠・触手などが先に反応を決めてしまう構図が刺さる。2次元では催眠・拘束・強制絶頂・排卵周期として、3次元では本気で自慰して身体が勝手に反応している様子として現れる。表面のジャンルが違っても、見ているのは「意志より先に身体が決める」一点。",
          ],
        },
        {
          title: "強い／高位の女性が落ちる落差",
          body: [
            "もともと強い、立場が高い、余裕がある女性が落ちる落差も共通軸。本棚では橘由宇の堕ち・敗北の密度、催眠・調教系の作者分担に現れ、強い側の格が高いほど落ちたときの差が効く。",
          ],
        },
        {
          title: "作者・人物単位の完全収集",
          body: [
            "集め方は作品単位ではなく作者・人物単位で、気に入ると差分やシリーズまで揃える完全収集型。拝一樹はNoText差分まで、隠れエリアはFANBOX投稿アーカイブ単位（198件は冊数として割り引いて読む）。pixivフォロー1,168人、本棚の作者フォルダ約80人という形にも出ている。「全部入りを1冊で」より、軸ごとに強い作者を深掘りする。",
          ],
        },
        {
          title: "重複ブックマーク自体が刺さり度の信号",
          body: [
            "集計は次元をまたがない。作者の反復は2次元項目だけで集計し、ドメインの反復は3次元側を中心に読む。同じ作者名が両側にあっても合算しない。",
          ],
        },
        {
          title: "収集の仕方（根拠の置き場）",
          body: [
            "pixivは6,101件を幅広く拾う発見の場、本棚は作者別に深掘りして保存する場、ブックマークは保存先サイトを溜める場。ブックマークと本棚のタイトル一致は17件だけで、ほぼ別々の収集になっている。だから同じ軸が複数ソースで上位に来たときは、偶然ではなく核として読める。",
          ],
        },
      ],
    },
    {
      id: "notes-2d",
      scope: "2次元",
      scopeColor: "var(--d2)",
      title: "2次元側のプロファイル",
      confidence: "確からしさ：中〜高（本棚・pixiv・ブックマーク由来。タイトル／タグ判定のため数字は控えめ）",
      notes: [
        {
          title: "排卵・妊娠・生殖活性化",
          body: [
            "2次元で最も特徴的な軸。根拠は本棚の「排卵」フォルダ41件とsyuttei/排卵の収集、それに本人の申告で、フォルダ名にまでなっているのは強い信号。pixivの中出し246件は補助的な裏付けにすぎず、タグ頻度だけで排卵軸の強さを過大に断定しない。断面図62件の体内可視化も、医学・生理要素と同根としてここに繋がる。",
          ],
        },
        {
          title: "催眠・拘束・強制",
          body: [
            "pixivで拘束186・触手169・強制絶頂98、本棚で催眠47・調教13。意志や抵抗を迂回させる構図が、独立した2データで上位に来る。IeとMMのように属性＋催眠の組み合わせを担う作者もいる。なお軸判定では、クリ責め・オホ声・絶頂といった反応の語や、盗撮・覗きだけではこの分類に入れない（反応軸・盗撮軸と分ける）。",
          ],
        },
        {
          title: "部位責め・自慰・反応",
          body: [
            "pixivでクリ責め108・乳首責め85・オナニー71・潮吹き67。部位を責める／自慰する／声や身体が反応する、という刺激と反応そのものの軸で、拘束や強制とは別物。強制絶頂98のように強制が付くものだけ両方に入る。",
          ],
        },
        {
          title: "胸と、細分化された身体部位",
          body: [
            "pixivでおっぱい344・巨乳272・ぱんつ171・おへそ161・腋108・水着107・裸足105・バニー91。巨乳が主軸で、部位ごとに細かく拾う。衣装も身体のラインが出るものに寄る（とらいし666はバニー26・水着13・ギャル7でこの軸が最も明確）。",
          ],
        },
        {
          title: "断面図・医学／生理の可視化",
          body: [
            "体内や生理の仕組みが見える形自体への関心。pixivの断面図62件に加え、Chromeタブグループ（wiki 21タブ）のWikimedia Commons身体・解剖画像にも同じ関心が出ている。排卵軸と合わせると、生殖の生理そのものが対象になっている。",
          ],
        },
        {
          title: "ジャンルと形式",
          body: [
            "ブルアカ・原神・東方・スターレイル・FGO・VTuber・アークナイツ・ゼンゼロ・ウマ娘の二次創作が柱で、オリジナルも27%。アグネスタキオン125件のようなキャラ単位の集中もある。漫画形式576件で、過程のあるものも好む。",
          ],
        },
        {
          title: "中身確認済みの範囲",
          body: [
            "syuttei/排卵から4冊（サキュバスの妊娠録、不妊エルフ、催眠ハッキング、子宮を犯された話）は中身を開いて分類と一致を確認済み。拝一樹・隠れエリア・とらいし666・Ieもサンプル確認済み。それ以外はファイル名・タイトル・タグからの判定で、タイトルに要素が出ない作者（拝一樹・隠れエリア）は軸カウントにほぼ現れないため、数字は実態より控えめに出る。",
          ],
        },
      ],
    },
    {
      id: "notes-3d",
      scope: "3次元",
      scopeColor: "var(--d3)",
      title: "3次元側のプロファイル",
      confidence: "確からしさ：高（本人申告が主根拠。動画検証は下の「根拠と限界」参照）",
      notes: [
        {
          title: "核はセックスより、ドアップの本気自慰",
          body: [
            "3次元で最も刺さるのはセックスそのものではなく、女性器ドアップで本気で自慰し、本気汁が垂れて、ひくついているもの。女1人で、身体の反応そのものが画面の中心にある構図。共通の核である「意志より先に身体が決める」が、実写ではこの形になる。",
          ],
        },
        {
          body: [
          ],
        },
        {
          title: "液体そのものより、本気さの文脈",
          body: [
            "偽絶頂で潮吹きと称して尿を出しているだけのものは無理。液体が出ていればいいのではなく、ガチおなで本気汁が垂れてひくつくまでの本気さの文脈が刺さる。放尿・潮吹きというラベルだけでは本物と偽物を区別できない。",
          ],
        },
        {
          title: "男性的な身体は無理、ただし例外がある",
          body: [
            "男性的な身体は無理だが、全部ツルツルで女性器のようにピンクい男の娘は可。判定しているのは性別ラベルではなく、身体の質感が女性側に寄っているかどうか。",
          ],
        },
        {
          title: "平常時から大きい乳頭",
          body: [
            "勃起して尖っている状態ではなく、第二次性徴で発達して平常時から大きい乳頭自体がえっち、という申告。男にはない女性の身体の特徴として刺さる。一方で長乳首や、開発の結果のように大きくなった乳首は無理で、大きければいいわけではない。ブラがないと薄い服の上から乳頭の形が浮きやすい点も含め、裸で全部見えるのとは別に、日常の服越しに身体の存在感が漏れる形も刺さる。",
          ],
        },
      ],
    },
    {
      id: "notes-evidence",
      scope: "根拠と限界",
      scopeColor: "var(--dim)",
      title: "動画検証の根拠と、このプロファイルの限界",
      confidence: "確からしさ：暫定（検証50＋spot-checkの範囲。選択バイアスあり）",
      notes: [
        {
          title: "検証50の内訳と、強い組み合わせ",
          body: [
            "動画検証50本では神2／刺さる26／普通20／不明2／刺さらない0。女1人・性器可視・自慰・濡れの組み合わせが強い一方、検証対象の選び方自体に任意軸の選択バイアスがあるため、刺さり率をそのまま全体の率として読まない。「刺さらない」が0本なので、刺さらない側の境界はまだ学習できていない。",
          ],
        },
        {
          title: "顔中立ランキングの精度",
          body: [
            "顔検出による加点・減点を外した顔中立ランキングでは、検証AUC 0.761、上位10本が10/10で神／刺さるだった。顔を罰しないという本人の好みを優先した結果で、全体の並びの精度（AUC）は顔情報ありより少し下がるが、上位の当たりはむしろ良くなっている。",
          ],
        },
        {
          title: "ドアップ近似だけでは拾えない刺さり方",
          body: [
            "残り50本の一部spot-checkでは、刺さると選ばれた11本が顔中立ランキングの6〜45位に分布し、性器box面積0（ドアップ近似では拾えない）でも刺さる例があった。ドアップ・性器可視は強い近似だが、それ以外の刺さり方もかなりあるため、ランキング下位を「刺さらない」と断定しない。",
          ],
        },
        {
          title: "モデル軸の使える範囲",
          body: [
            "現方式のモデル軸では、2D/3D判定と性器・乳首・アナル可視のyes候補は比較的使える。一方、自慰・陰毛・胸サイズ・衣装の判定は弱く、本気／偽物、ひくつき、ピンクさのような動きと質感の区別は静止画や今のモデルでは拾いにくい。プロファイルの核ほど、自動判定では測りにくい部分に寄っている。",
          ],
        },
        {
          title: "ブックマーク判定の限界",
          body: [
            "作者抽出も当初はブックマーク445/4,511件で、残りは作者不明として明示している（取得済みメタデータの作者・サークルが増えるほど改善する）。作者集計は2次元項目だけで行い、ドメイン集計は3次元項目を中心に読む。ブックマーク先が作者ページ・一覧・検索ページのものはURLの形で分けて探索の別タブに置き、作品として数えず重複・作者・ドメイン・軸の集計から外している（判定不明は推測で寄せず別タブ）。",
          ],
        },
      ],
    },
  ];
  return (
    <div>
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="メモの節へ移動">
        {sections.map((sec) => (
          <button key={sec.id} type="button"
            onClick={() => document.getElementById(sec.id)?.scrollIntoView({ behavior: "smooth" })}
            aria-label={`メモの「${sec.scope}」の節へ移動`}
            className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-sm">
            <span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-sm align-middle"
              style={{ background: sec.scopeColor }} />
            {sec.scope}
          </button>
        ))}
      </div>
      {sections.map((sec) => (
        <section key={sec.id} id={sec.id} aria-label={sec.title} className="scroll-mt-36">
          <div className="mt-7 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="rounded px-2 py-0.5 text-xs font-bold text-black/70"
              style={{ background: sec.scopeColor }}>
              {sec.scope}
            </span>
            <h2 className="text-lg font-bold">{sec.title}</h2>
          </div>
          <p className="mono mt-1 text-xs text-[var(--dim)]">{sec.confidence}</p>
          <div className="mt-2 divide-y divide-[var(--border)] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4">
            {sec.notes.map((n) => (
              <details key={n.title}>
                <summary className="cursor-pointer py-3 text-sm font-semibold">
                  {n.title}
                </summary>
                <div className="space-y-2 pb-4">
                  {n.body.map((paragraph, i) => (
                    <p key={i} className="text-sm leading-relaxed">{paragraph}</p>
                  ))}
                </div>
              </details>
            ))}
          </div>
        </section>
      ))}
      <p className="mono mt-6 text-xs leading-relaxed text-[var(--dim)]">
        素材: 本棚ツリー / pixivブックマーク・フォロー / Chromeブックマーク2プロファイル
        （2026-12-20〜21取得）、動画検証50＋spot-check、本人の申告（2026-12-21）
      </p>
    </div>
  );
}
