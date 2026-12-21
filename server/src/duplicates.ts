// Duplicate / repetition scoring ("刺さり度") + cross-source author entities.
//
// Premise (from the user): bookmarks get opened / bulk-saved at the slightest
// spark, so whatever repeats — same title, same author/series, same
// domain+keyword — is what actually hits hardest. Repetition is therefore
// treated as a weight, not as noise to dedupe away.
//
// Author extraction: hitomi/nozomi artist: URL params, pixiv title suffixes,
// kemono-family service+user IDs (same ID on kemono.cr/pawchive is the
// same person), danbooru "drawn by", fantia fanclub titles, ginmoe author
// suffixes, doujin [circle (author)] brackets, repeated "作者名 - 作品名"
// prefixes, bookshelf author folders, and fetched page metadata
// (author/circle from hitomi galleryinfo, pawchive API, e-hentai API, or
// generic page meta). Metadata names merge into the same entity as the
// title/URL extraction for that item, so an item whose metadata carries
// an author is never 作者不明, and it counts in author filtering and
// rankings. Names are normalized (NFKC, case,
// symbols/underscores removed, kana names also keyed by romaji) and merged
// with union-find over name/alias/service-ID keys, so 表記ゆれ and
// circle↔author pairs bundle into one entity. Kanji names do not magically
// match their romaji readings; they only merge when a bracket pair, service
// ID, or identical normalized name links them. Items with no extractable
// author are counted explicitly as 作者不明.
//
// Honesty guards:
// - Exact-URL duplicates were already removed at seed time (0 remain).
// - Generic page titles (site names, "Kemono", "| hitomi.la", 動画詳細…)
//   repeat because of page templates, not taste; excluded from title scoring.
// - A keyword present in >60% of a domain's titles is site-template text
//   (e.g. jpvy.org's 無料公開隠し撮り動画 suffix), excluded from
//   domain×keyword repetition.
//
// Score (log-compressed so a 198-item author does not flatten everything):
//   2·log2(same-title count)            [if > 1]
// + log2(same author entity count)      [if > 1]
// + 0.5·log2(max same domain×keyword)   [if > 1, template keywords excluded]
// + 2 if the bookmark also exists on the bookshelf
// pixiv rows are tag aggregates: score = log2(tag frequency).

export type DupDimension = "2d" | "3d" | "other";

export interface DupRow {
  id: number;
  source: "bookshelf" | "bookmark" | "pixiv";
  dimension: DupDimension;
  title: string;
  url: string | null;
  domain: string | null;
  author: string | null;
  count: number | null;
  inBookshelf: number;
  axes: string[];
  axisHits: Record<string, string[] | undefined>;
  /** Fetched page metadata (status ok only); author/circle may join
   *  several names with 、. */
  metaAuthor?: string | null;
  metaCircle?: string | null;
  metaSourceNote?: string | null;
}

export interface DupInfo {
  score: number;
  basis: string[];
  creator: string | null;
  creatorBasis: string | null;
  /** Author page on the source site when one can be constructed
   *  (hitomi artist/group, pawchive user, pixiv user, fantia fanclub,
   *  X profile); null means the client links to in-app author filtering. */
  creatorUrl: string | null;
  entityKey: string | null;
}

export interface TitleGroup {
  label: string;
  query: string;
  n: number;
  bookshelfN: number;
  bookmarkN: number;
}
export interface CreatorGroup {
  label: string;
  aliases: string[];
  n: number;
  bookshelfN: number;
  bookmarkN: number;
  domains: { domain: string; n: number }[];
}
export interface DomainKeywordGroup {
  domain: string;
  keyword: string;
  n: number;
  domainTotal: number;
}

export interface DupIndex {
  byId: Map<number, DupInfo>;
  /** entityKey -> item ids, for author filtering */
  entityItemIds: Map<string, Set<number>>;
  /** normalized name/alias/label -> entityKey, for author filtering */
  entityByNorm: Map<string, string>;
  titleGroups: TitleGroup[];
  creatorGroups: CreatorGroup[];
  bookmarkCreatorGroups: CreatorGroup[];
  domainKeywordGroups: DomainKeywordGroup[];
  stats: {
    totalItems: number;
    scoredItems: number;
    genericTitleItems: number;
    genericExamples: { title: string; n: number }[];
    templateKeywordExample: { domain: string; keyword: string; n: number; domainTotal: number } | null;
    authorKnownBookmark: number;
    authorUnknownBookmark: number;
    authorKnownBookshelf: number;
    authorUnknownBookshelf: number;
    unknownByDomain: { domain: string; n: number; total: number }[];
  };
}

const GENERIC_TITLES = new Set([
  "x", "kemono", "search", "googlesearch", "onemoment,please...",
  "広告の詳細", "imgur:themagicoftheinternet", "動画詳細", "動画ビューワー",
  "gofile—cloudstoragemadesimple", "sharedby", "anon-user",
  "linktoexternalsite", "monsnode", "video", "seaartai",
  "国立国会図書館デジタルコレクション", "hitomi.la",
]);

const GENERIC_CREATORS = new Set([
  "rule 34", "videos", "video", "動画ビューワー", "動画詳細", "オナニー",
  "search", "photobook", "cosplay", "4k", "fantia", "myfans", "various",
  "digital", "同人誌", "cg集", "画集",
  // Generic page-metadata authors (site staff / placeholders), not people.
  "admin", "administrator", "unknown", "anonymous", "author", "staff",
  "管理人", "運営", "編集部", "スタッフ", "不明", "作者不明", "n/a", "none",
]);

export function normTitle(title: string): string {
  let s = title.trim().toLowerCase();
  s = s.replace(/\s*[|»]\s*[^|»]*$/, "");
  s = s.replace(/\s+-\s+(tokyo motion|twihub.*|public voyeur videos.*|無料公開隠し撮り動画)$/, "");
  return s.replace(/[\s　]+/g, "");
}

function coreTitle(title: string): string {
  return title
    .replace(/\s*[|»]\s*[^|»]*$/, "")
    .replace(/\s+-\s+(TOKYO Motion|TwiHub.*|Public Voyeur Videos.*)$/i, "")
    .trim();
}

function isGenericTitle(title: string): boolean {
  const norm = normTitle(title);
  return norm.length < 2 || GENERIC_TITLES.has(norm);
}

// --- author name normalization ---
const KANA_ROMAJI: Record<string, string> = {
  あ: "a", い: "i", う: "u", え: "e", お: "o",
  か: "ka", き: "ki", く: "ku", け: "ke", こ: "ko",
  さ: "sa", し: "shi", す: "su", せ: "se", そ: "so",
  た: "ta", ち: "chi", つ: "tsu", て: "te", と: "to",
  な: "na", に: "ni", ぬ: "nu", ね: "ne", の: "no",
  は: "ha", ひ: "hi", ふ: "fu", へ: "he", ほ: "ho",
  ま: "ma", み: "mi", む: "mu", め: "me", も: "mo",
  や: "ya", ゆ: "yu", よ: "yo",
  ら: "ra", り: "ri", る: "ru", れ: "re", ろ: "ro",
  わ: "wa", を: "wo", ん: "n",
  が: "ga", ぎ: "gi", ぐ: "gu", げ: "ge", ご: "go",
  ざ: "za", じ: "ji", ず: "zu", ぜ: "ze", ぞ: "zo",
  だ: "da", ぢ: "ji", づ: "zu", で: "de", ど: "do",
  ば: "ba", び: "bi", ぶ: "bu", べ: "be", ぼ: "bo",
  ぱ: "pa", ぴ: "pi", ぷ: "pu", ぺ: "pe", ぽ: "po",
  ぁ: "a", ぃ: "i", ぅ: "u", ぇ: "e", ぉ: "o",
  ゃ: "ya", ゅ: "yu", ょ: "yo", ゎ: "wa",
  きゃ: "kya", きゅ: "kyu", きょ: "kyo",
  しゃ: "sha", しゅ: "shu", しょ: "sho",
  ちゃ: "cha", ちゅ: "chu", ちょ: "cho",
  にゃ: "nya", にゅ: "nyu", にょ: "nyo",
  ひゃ: "hya", ひゅ: "hyu", ひょ: "hyo",
  みゃ: "mya", みゅ: "myu", みょ: "myo",
  りゃ: "rya", りゅ: "ryu", りょ: "ryo",
  ぎゃ: "gya", ぎゅ: "gyu", ぎょ: "gyo",
  じゃ: "ja", じゅ: "ju", じょ: "jo",
  びゃ: "bya", びゅ: "byu", びょ: "byo",
  ぴゃ: "pya", ぴゅ: "pyu", ぴょ: "pyo",
  ふぁ: "fa", ふぃ: "fi", ふぇ: "fe", ふぉ: "fo",
  てぃ: "ti", でぃ: "di", とぅ: "tu", しぇ: "she", ちぇ: "che", じぇ: "je",
};

function kanaToRomaji(s: string): string {
  const hira = s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  let out = "";
  for (let i = 0; i < hira.length; i++) {
    const two = hira.slice(i, i + 2);
    if (KANA_ROMAJI[two]) { out += KANA_ROMAJI[two]; i++; continue; }
    const c = hira[i] ?? "";
    if (c === "っ") {
      const next = KANA_ROMAJI[hira.slice(i + 1, i + 3)] ?? KANA_ROMAJI[hira[i + 1] ?? ""] ?? "";
      out += next.charAt(0);
      continue;
    }
    if (c === "ー") continue;
    out += KANA_ROMAJI[c] ?? c;
  }
  return out;
}

/** Normalized identity key for an author name. */
export function normAuthorName(name: string): string {
  let s = name.normalize("NFKC").toLowerCase().trim();
  s = s.replace(/@.*$/, ""); // drop @handle suffix
  s = s.replace(/氏$/, "");
  s = s.replace(/[_-]japanese$/, ""); // hitomi artist suffix
  // keep letters/numbers (incl. kana/kanji), drop symbols/emoji/spaces
  s = s.replace(/[^\p{L}\p{N}]/gu, "");
  return s;
}

function authorKeys(name: string): string[] {
  const norm = normAuthorName(name);
  if (!norm) return [];
  const keys = [`name:${norm}`];
  // Kana (+ascii) names also key by romaji so よろず == yorozu.
  if (/[ぁ-んァ-ヶ]/.test(norm) && !/[一-鿿]/.test(norm)) {
    const romaji = kanaToRomaji(norm).replace(/[^\p{L}\p{N}]/gu, "");
    if (romaji && romaji !== norm) keys.push(`name:${romaji}`);
  }
  return keys;
}

interface ExtractedAuthor {
  name: string | null;
  aliases: string[];
  serviceKey: string | null;
  basis: string;
  url: string | null;
  /** Additional metadata authors/circles (anthologies etc.). These are
   *  different people, so they must NOT union into the primary entity;
   *  the item is counted under each co-author's own entity instead. */
  coNames: string[];
}

type TitleExtractedAuthor = Omit<ExtractedAuthor, "url" | "coNames">;

function cleanName(raw: string): string | null {
  const name = raw.trim().replace(/^["「『]+|["」』]+$/g, "").trim();
  if (name.length < 1 || name.length > 60) return null;
  if (/^https?:\/\//i.test(name) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(name)) return null;
  if (GENERIC_CREATORS.has(name.toLowerCase())) return null;
  if (!normAuthorName(name)) return null;
  return name;
}

function extractFromTitleOrUrl(
  r: DupRow,
  prefixMap: Map<string, { sample: string; n: number }>,
): TitleExtractedAuthor | null {
  if (r.source === "bookshelf") {
    return r.author
      ? { name: r.author, aliases: [], serviceKey: null, basis: "本棚の作者フォルダ" }
      : null;
  }
  if (r.source !== "bookmark") return null;
  const title = r.title;
  const url = r.url ?? "";
  let hostname = "";
  let pathname = "";
  try {
    const u = new URL(url);
    hostname = u.hostname.replace(/^www\./, "");
    pathname = u.pathname;
  } catch {
    // title-only extraction below still applies
  }

  // kemono family: service+user ID is the identity across kemono.cr/
  // pawchive; the display name comes from whichever row carries one.
  const svc = pathname.match(/\/(patreon|fanbox|fantia|gumroad|subscribestar)\/user\/(\d+)/);
  if (svc && /(kemono|pawchive)/.test(hostname)) {
    const named =
      title.match(/^(?:Posts|Fancards) of (.+?)(?: from | \||$)/) ??
      title.match(/ by (.+?) from /);
    return {
      name: named?.[1] ? cleanName(named[1]) : null,
      aliases: [],
      serviceKey: `${svc[1]}:${svc[2]}`,
      basis: `${hostname} ${svc[1]}:${svc[2]}`,
    };
  }

  // hitomi / nozomi artist search + artist pages
  if (hostname === "hitomi.la" || hostname === "nozomi.la") {
    let decoded = url;
    try { decoded = decodeURIComponent(url); } catch { /* keep raw */ }
    const param = decoded.match(/artist:([^\s&#]+)/);
    const page = pathname.match(/\/artist\/([^/]+?)(?:-(?:all|japanese))?\.html/);
    const group = pathname.match(/\/group\/([^/]+?)(?:-(?:all|japanese))?\.html/);
    const raw = param?.[1] ?? (page?.[1] ? decodeURIComponent(page[1]) : null)
      ?? (group?.[1] ? decodeURIComponent(group[1]) : null);
    // Slug hyphens are name punctuation (z-ton, h.carrrrrrrot style dots
    // stay); underscores stand for spaces. The -japanese/-all language
    // suffix is already stripped by the page regex above.
    const name = raw ? cleanName(raw.replace(/_+/g, " ").trim()) : null;
    // keep the raw slug as an alias so shimimaru == shimimaru_japanese
    if (name && raw) {
      return { name, aliases: [raw], serviceKey: null, basis: `${hostname} artist:` };
    }
    return null;
  }

  // pixiv artwork / user pages: "作品名 - 作者名のイラスト - pixiv"
  if (hostname === "pixiv.net") {
    const m = title.match(/ - (.+?)の(?:イラスト|マンガ|小説)(?:\s|#| - pixiv)/)
      ?? title.match(/^(.+?) - pixiv$/);
    const name = m?.[1] ? cleanName(m[1]) : null;
    if (name) return { name, aliases: [], serviceKey: null, basis: "pixivタイトル" };
    return null;
  }

  // danbooru / gelbooru style
  const drawnBy = title.match(/drawn by ([^|,]+)/i);
  if (drawnBy?.[1]) {
    const name = cleanName(drawnBy[1]);
    if (name) return { name, aliases: [], serviceKey: null, basis: "drawn by表記" };
  }

  // fantia fanclub: "サークル名 (作者名)｜ファンティア"
  if (hostname.endsWith("fantia.jp")) {
    const m = title.match(/^(.+?)\s*\(([^()]+)\)\s*｜ファンティア/);
    if (m?.[1] && m[2]) {
      const circle = cleanName(m[1]);
      const author = cleanName(m[2].replace(/@.*$/, ""));
      if (author) {
        return {
          name: author,
          aliases: circle ? [circle, `${circle} ${author}`, `${author} ${circle}`] : [],
          serviceKey: null,
          basis: "fantiaファンクラブ名",
        };
      }
    }
    if (hostname === "spotlight.fantia.jp") {
      const seg = pathname.split("/").filter(Boolean)[0];
      const name = seg ? cleanName(seg) : null;
      if (name) return { name, aliases: [], serviceKey: null, basis: "fantia spotlight URL" };
    }
    return null;
  }

  // ginmoe: "作品名：作者名 | 銀萌空間"
  if (hostname === "ginmoe.com") {
    const m = title.match(/[：:]([^：:|]{1,40})\s*\|\s*銀萌空間/);
    const name = m?.[1] ? cleanName(m[1]) : null;
    if (name) return { name, aliases: [], serviceKey: null, basis: "銀萌空間の作者表記" };
    return null;
  }

  // doujin bracket: [サークル名 (作者名)] anywhere in the title
  const circleAuthor = title.match(/\[([^\[\]()]{2,40})\s*\(([^()]{2,40})\)\]/);
  if (circleAuthor?.[1] && circleAuthor[2]) {
    const circle = cleanName(circleAuthor[1]);
    const author = cleanName(circleAuthor[2]);
    if (author && circle) {
      return {
        name: author,
        aliases: [circle, `${circle} ${author}`, `${author} ${circle}`],
        serviceKey: null,
        basis: "[サークル (作者)]表記",
      };
    }
    if (circle) return { name: circle, aliases: [], serviceKey: null, basis: "[サークル]表記" };
  }

  // "title" by 作者名 from …
  const by = title.match(/ by (.+?) from /);
  if (by?.[1]) {
    const name = cleanName(by[1]);
    if (name) return { name, aliases: [], serviceKey: null, basis: "by表記" };
  }

  // leading [サークル名] bracket
  const bracket = title.match(/^\[([^\]]{2,40})\]/);
  if (bracket?.[1] && !/^(C\d+|RJ\d+|\d{4})/i.test(bracket[1])) {
    const name = cleanName(bracket[1]);
    if (name) return { name, aliases: [], serviceKey: null, basis: "[サークル]表記" };
  }

  // X: "Xユーザーの名前さん: …" / x.com/<user>/status/…
  if (hostname === "x.com" || hostname === "twitter.com") {
    const m = title.match(/Xユーザーの(.+?)さん/);
    const seg = pathname.split("/").filter(Boolean)[0];
    const name = m?.[1] ? cleanName(m[1]) : null;
    if (name) {
      return { name, aliases: seg ? [seg] : [], serviceKey: null, basis: "Xユーザー名" };
    }
    return null;
  }

  // repeated "作者名 - 作品名" prefix (prefix itself repeats >= 3)
  const pm = title.match(/^([^|]{2,30}?)\s+-\s+\S/);
  if (pm?.[1]) {
    const p = pm[1].trim().replace(/^#/, "");
    const hit = prefixMap.get(p.toLowerCase());
    if (hit && hit.n >= 3) {
      const name = cleanName(hit.sample);
      if (name) return { name, aliases: [], serviceKey: null, basis: "タイトル接頭辞（反復）" };
    }
  }
  return null;
}

// Single-row creator extraction for rows outside the repetition index
// (author / listing pages are excluded from aggregation, but an author
// page still needs its author's name for display and author filtering).
export function extractCreatorName(r: {
  source: DupRow["source"]; title: string; url: string | null; author: string | null;
}): { name: string; aliases: string[]; basis: string } | null {
  const extracted = extractFromTitleOrUrl(
    {
      id: 0, source: r.source, dimension: "2d", title: r.title, url: r.url,
      domain: null, author: r.author, count: null, inBookshelf: 0,
      axes: [], axisHits: {}, metaAuthor: null, metaCircle: null,
      metaSourceNote: null,
    },
    new Map(),
  );
  if (!extracted?.name) return null;
  return { name: extracted.name, aliases: extracted.aliases, basis: extracted.basis };
}

// Metadata author/circle strings join several names with 、.
function splitMetaNames(value: string | null | undefined): string[] {
  if (!value) return [];
  const out: string[] = [];
  for (const part of value.split("、")) {
    const name = cleanName(part);
    if (name && !out.some((n) => normAuthorName(n) === normAuthorName(name))) {
      out.push(name);
    }
  }
  return out;
}

// hitomi/nozomi artist & group slugs are the (ASCII) name itself,
// percent-encoded, with an -all / -japanese suffix (seen in the user's
// own artist-page bookmarks, e.g. artist/akashi%20rokuro-japanese.html).
// Author links go to the Japanese page (-japanese), per the user's
// request. Non-ASCII names slugify to a romaji reading we cannot derive,
// so those get no constructed URL and fall back to in-app filtering.
function hitomiSlugUrl(host: string, kind: "artist" | "group", name: string): string | null {
  if (!/^[a-z0-9][a-z0-9 ._-]*$/i.test(name)) return null;
  const slug = encodeURIComponent(name.trim().toLowerCase());
  return `https://${host}/${kind}/${slug}-japanese.html`;
}

const X_RESERVED = new Set([
  "home", "search", "explore", "notifications", "messages", "i", "settings",
  "login", "signup", "compose", "hashtag",
]);

/** Author page on the item's source site, when it can be constructed
 *  from the item URL / extracted / metadata names with confidence. */
function authorPageUrl(
  r: DupRow,
  metaAuthors: string[],
  metaCircles: string[],
): string | null {
  if (r.source !== "bookmark" || !r.url) return null;
  let hostname = "";
  let pathname = "";
  try {
    const u = new URL(r.url);
    hostname = u.hostname.replace(/^www\./, "");
    pathname = u.pathname;
  } catch {
    return null;
  }

  // kemono family: the pawchive user page (default destination, same
  // service+user ID as kemono.cr).
  const svc = pathname.match(/\/(patreon|fanbox|fantia|gumroad|subscribestar)\/user\/(\d+)/);
  if (svc && /(kemono|pawchive)/.test(hostname)) {
    return `https://pawchive.pw/${svc[1]}/user/${svc[2]}`;
  }

  if (hostname === "hitomi.la" || hostname === "nozomi.la") {
    // The bookmark itself is an artist/group page: reuse its exact slug,
    // pointed at the Japanese page (-japanese) like other author links.
    const page = pathname.match(/^\/(artist|group)\/(.+?)(?:-(?:all|japanese))?\.html$/);
    if (page?.[1] && page[2]) {
      return `https://${hostname}/${page[1]}/${page[2]}-japanese.html`;
    }
    const author = metaAuthors[0];
    if (author) return hitomiSlugUrl(hostname, "artist", author);
    let decoded = r.url;
    try { decoded = decodeURIComponent(r.url); } catch { /* keep raw */ }
    const param = decoded.match(/artist:([^\s&#]+)/)?.[1];
    if (param) return hitomiSlugUrl(hostname, "artist", param.replace(/_/g, " "));
    const circle = metaCircles[0];
    if (circle) return hitomiSlugUrl(hostname, "group", circle);
    return null;
  }

  // pixiv: only a user-page bookmark carries the user ID; an artwork
  // title's author name alone cannot build the user page.
  if (hostname === "pixiv.net") {
    const m = pathname.match(/^\/(?:en\/)?users\/(\d+)/);
    return m ? `https://www.pixiv.net/users/${m[1]}` : null;
  }

  if (hostname === "fantia.jp") {
    const m = pathname.match(/^\/fanclubs\/(\d+)/);
    return m ? `https://fantia.jp/fanclubs/${m[1]}` : null;
  }
  if (hostname === "spotlight.fantia.jp") {
    const seg = pathname.split("/").filter(Boolean)[0];
    return seg ? `https://spotlight.fantia.jp/${seg}` : null;
  }

  if (hostname === "x.com" || hostname === "twitter.com") {
    const seg = pathname.split("/").filter(Boolean)[0];
    if (seg && /^[A-Za-z0-9_]{1,15}$/.test(seg) && !X_RESERVED.has(seg.toLowerCase())) {
      return `https://x.com/${seg}`;
    }
    return null;
  }

  return null;
}

// Title/URL extraction merged with fetched metadata author/circle.
// Both describe the same item, so their names union into one entity;
// the metadata name is the display name when present (it is the
// source's own attribution, e.g. hitomi galleryinfo artists).
function extractAuthor(
  r: DupRow,
  prefixMap: Map<string, { sample: string; n: number }>,
): ExtractedAuthor | null {
  const titleEx = extractFromTitleOrUrl(r, prefixMap);
  const metaAuthors = r.source === "bookmark" ? splitMetaNames(r.metaAuthor) : [];
  const metaCircles = r.source === "bookmark" ? splitMetaNames(r.metaCircle) : [];
  if (!metaAuthors.length && !metaCircles.length) {
    return titleEx
      ? { ...titleEx, coNames: [], url: authorPageUrl(r, metaAuthors, metaCircles) }
      : null;
  }
  const metaBasis = `メタデータ${r.metaSourceNote ? `（${r.metaSourceNote}）` : ""}`;
  const name = metaAuthors[0] ?? titleEx?.name ?? metaCircles[0] ?? null;
  const aliasCandidates = [
    titleEx?.name ?? null,
    ...(titleEx?.aliases ?? []),
    // Only the first circle bundles with the author (circle↔author pair);
    // further authors/circles are co-authors, handled via coNames.
    ...(metaAuthors.length || titleEx?.name ? metaCircles.slice(0, 1) : []),
  ];
  const aliases: string[] = [];
  for (const cand of aliasCandidates) {
    if (!cand) continue;
    const cleaned = cleanName(cand) ?? cand;
    if (name && normAuthorName(cleaned) === normAuthorName(name)) continue;
    if (aliases.some((a) => normAuthorName(a) === normAuthorName(cleaned))) continue;
    aliases.push(cleaned);
  }
  const merged: TitleExtractedAuthor = {
    name,
    aliases,
    serviceKey: titleEx?.serviceKey ?? null,
    basis: titleEx ? `${titleEx.basis}＋${metaBasis}` : metaBasis,
  };
  if (!merged.name && !merged.serviceKey && !merged.aliases.length) return null;
  const coNames = [...metaAuthors.slice(1), ...metaCircles.slice(1)]
    .filter((n) => !name || normAuthorName(n) !== normAuthorName(name));
  return { ...merged, coNames, url: authorPageUrl(r, metaAuthors, metaCircles) };
}

// Dimension separation: explore / duplicates / rankings always use an
// index built for ONE dimension (2d / 3d / other) so title groups,
// author entities, domain×keyword repetition and scores never
// aggregate across dimensions; the same author name on both sides is
// two separate entities. "all" exists only for the unchanged overview
// summary metrics.
export function buildDupIndex(
  allRows: DupRow[],
  dimension: DupDimension | "all",
): DupIndex {
  const rows = dimension === "all"
    ? allRows
    : allRows.filter((r) => r.dimension === dimension);
  const workRows = rows.filter((r) => r.source !== "pixiv");

  // --- same-title groups (generic templates excluded) ---
  const titleMap = new Map<string, { sample: string; n: number; bookshelfN: number; bookmarkN: number }>();
  const genericMap = new Map<string, number>();
  for (const r of workRows) {
    if (isGenericTitle(r.title)) {
      const key = r.title.trim();
      genericMap.set(key, (genericMap.get(key) ?? 0) + 1);
      continue;
    }
    const key = normTitle(r.title);
    const e = titleMap.get(key) ?? { sample: r.title, n: 0, bookshelfN: 0, bookmarkN: 0 };
    e.n += 1;
    if (r.source === "bookshelf") e.bookshelfN += 1;
    else e.bookmarkN += 1;
    titleMap.set(key, e);
  }

  // --- repeated title prefixes (creator candidates) ---
  const prefixMap = new Map<string, { sample: string; n: number }>();
  for (const r of workRows) {
    if (r.source !== "bookmark") continue;
    const m = r.title.match(/^([^|]{2,30}?)\s+-\s+\S/);
    if (!m?.[1]) continue;
    const p = m[1].trim().replace(/^#/, "");
    if (/^[#\d]/.test(p) || GENERIC_CREATORS.has(p.toLowerCase())) continue;
    const e = prefixMap.get(p.toLowerCase()) ?? { sample: p, n: 0 };
    e.n += 1;
    prefixMap.set(p.toLowerCase(), e);
  }

  // --- author extraction + union-find entity merging ---
  const extracted = new Map<number, ExtractedAuthor | null>();
  for (const r of workRows) extracted.set(r.id, extractAuthor(r, prefixMap));

  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let root = k;
    while (parent.get(root) && parent.get(root) !== root) root = parent.get(root) ?? root;
    let cur = k;
    while (parent.get(cur) && parent.get(cur) !== root) {
      const next = parent.get(cur) ?? root;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const rowKeys = new Map<number, string[]>();
  for (const r of workRows) {
    const ex = extracted.get(r.id);
    if (!ex) continue;
    const keys: string[] = [];
    if (ex.serviceKey) keys.push(`svc:${ex.serviceKey}`);
    if (ex.name) keys.push(...authorKeys(ex.name));
    for (const alias of ex.aliases) keys.push(...authorKeys(alias));
    if (!keys.length) continue;
    rowKeys.set(r.id, keys);
    for (const k of keys) if (!parent.has(k)) parent.set(k, k);
    for (let i = 1; i < keys.length; i++) union(keys[0] ?? "", keys[i] ?? "");
  }

  interface Entity {
    key: string;
    names: Map<string, number>;
    bookshelfNames: Set<string>;
    serviceKeys: Set<string>;
    bookshelfN: number;
    bookmarkN: number;
    domains: Map<string, number>;
    itemIds: Set<number>;
  }
  const entities = new Map<string, Entity>();
  const entityKeyById = new Map<number, string>();
  for (const r of workRows) {
    const keys = rowKeys.get(r.id);
    const ex = extracted.get(r.id);
    if (!keys?.length || !ex) continue;
    const root = find(keys[0] ?? "");
    entityKeyById.set(r.id, root);
    const e = entities.get(root) ?? {
      key: root, names: new Map(), bookshelfNames: new Set(),
      serviceKeys: new Set(), bookshelfN: 0, bookmarkN: 0,
      domains: new Map(), itemIds: new Set(),
    };
    if (ex.name) {
      e.names.set(ex.name, (e.names.get(ex.name) ?? 0) + 1);
      if (r.source === "bookshelf") e.bookshelfNames.add(ex.name);
    }
    for (const alias of ex.aliases) {
      if (!e.names.has(alias)) e.names.set(alias, 0);
    }
    if (ex.serviceKey) e.serviceKeys.add(ex.serviceKey);
    if (r.source === "bookshelf") e.bookshelfN += 1;
    else {
      e.bookmarkN += 1;
      if (r.domain) e.domains.set(r.domain, (e.domains.get(r.domain) ?? 0) + 1);
    }
    e.itemIds.add(r.id);
    entities.set(root, e);
  }

  // Co-authors (anthologies): count the item under each co-author's own
  // entity without unioning different people together. A co-author with
  // no other items gets a single-item entity, so author filtering finds
  // the item; rankings only list entities with repetition.
  for (const r of workRows) {
    const ex = extracted.get(r.id);
    if (!ex?.coNames.length) continue;
    const seenRoots = new Set<string>();
    const primaryRoot = entityKeyById.get(r.id);
    if (primaryRoot) seenRoots.add(primaryRoot);
    for (const coName of ex.coNames) {
      const keys = authorKeys(coName);
      if (!keys.length) continue;
      let root: string | null = null;
      for (const k of keys) {
        if (parent.has(k)) { root = find(k); break; }
      }
      if (!root) {
        root = keys[0] ?? "";
        for (const k of keys) if (!parent.has(k)) parent.set(k, k);
        for (let i = 1; i < keys.length; i++) union(root, keys[i] ?? "");
        entities.set(root, {
          key: root, names: new Map(), bookshelfNames: new Set(),
          serviceKeys: new Set(), bookshelfN: 0, bookmarkN: 0,
          domains: new Map(), itemIds: new Set(),
        });
      }
      if (seenRoots.has(root)) continue;
      seenRoots.add(root);
      const e = entities.get(root);
      if (!e || e.itemIds.has(r.id)) continue;
      e.names.set(coName, (e.names.get(coName) ?? 0) + 1);
      if (r.source === "bookshelf") e.bookshelfN += 1;
      else {
        e.bookmarkN += 1;
        if (r.domain) e.domains.set(r.domain, (e.domains.get(r.domain) ?? 0) + 1);
      }
      e.itemIds.add(r.id);
    }
  }

  const entityLabel = (e: Entity): string => {
    const sorted = [...e.names.entries()].sort((a, b) =>
      Number(e.bookshelfNames.has(b[0])) - Number(e.bookshelfNames.has(a[0]))
      || b[1] - a[1]);
    const top = sorted[0]?.[0];
    if (top) return top;
    const svc = [...e.serviceKeys][0];
    return svc ? `${svc}（名前不明）` : "作者不明";
  };

  const entityByNorm = new Map<string, string>();
  for (const e of entities.values()) {
    entityByNorm.set(normAuthorName(entityLabel(e)), e.key);
    for (const name of e.names.keys()) {
      for (const k of authorKeys(name)) entityByNorm.set(k.replace(/^name:/, ""), e.key);
    }
    for (const svc of e.serviceKeys) entityByNorm.set(svc, e.key);
  }

  // --- domain × keyword repetition (site-template keywords excluded) ---
  const domainTotal = new Map<string, number>();
  const dkMap = new Map<string, number>();
  for (const r of workRows) {
    if (!r.domain) continue;
    domainTotal.set(r.domain, (domainTotal.get(r.domain) ?? 0) + 1);
    for (const axis of r.axes) {
      for (const kw of r.axisHits[axis] ?? []) {
        const key = `${r.domain}\t${kw}`;
        dkMap.set(key, (dkMap.get(key) ?? 0) + 1);
      }
    }
  }
  const isTemplateKeyword = (domain: string, n: number) =>
    n / (domainTotal.get(domain) ?? 1) > 0.6;
  let templateKeywordExample: DupIndex["stats"]["templateKeywordExample"] = null;
  for (const [key, n] of dkMap) {
    const [domain = "", keyword = ""] = key.split("\t");
    if (isTemplateKeyword(domain, n) && n >= 10) {
      if (!templateKeywordExample || n > templateKeywordExample.n) {
        templateKeywordExample = { domain, keyword, n, domainTotal: domainTotal.get(domain) ?? n };
      }
    }
  }

  // --- per-item score ---
  const byId = new Map<number, DupInfo>();
  let scoredItems = 0;
  for (const r of rows) {
    if (r.source === "pixiv") {
      const freq = r.count ?? 0;
      const score = freq > 1 ? Math.round(Math.log2(freq) * 10) / 10 : 0;
      byId.set(r.id, {
        score,
        basis: freq > 1 ? [`タグ頻度 ${freq.toLocaleString("ja-JP")}件`] : [],
        creator: null,
        creatorBasis: null,
        creatorUrl: null,
        entityKey: null,
      });
      continue;
    }
    const basis: string[] = [];
    let score = 0;
    if (!isGenericTitle(r.title)) {
      const td = titleMap.get(normTitle(r.title))?.n ?? 1;
      if (td > 1) {
        score += 2 * Math.log2(td);
        basis.push(`同名タイトル×${td}`);
      }
    }
    const entityKey = entityKeyById.get(r.id) ?? null;
    const entity = entityKey ? entities.get(entityKey) : undefined;
    const entityN = entity ? entity.bookshelfN + entity.bookmarkN : 1;
    // Author aggregation belongs to the 2D side only: on the 3D/other
    // side the author name still shows per item, but author repetition
    // does not feed the score.
    if (entity && entityN > 1 && (dimension === "2d" || dimension === "all")) {
      score += Math.log2(entityN);
      const split = entity.bookshelfN && entity.bookmarkN
        ? `（本棚${entity.bookshelfN}・ブクマ${entity.bookmarkN}）`
        : "";
      basis.push(`作者「${entityLabel(entity)}」×${entityN}${split}`);
    }
    if (r.domain) {
      let best = 0;
      let bestKw = "";
      for (const axis of r.axes) {
        for (const kw of r.axisHits[axis] ?? []) {
          const n = dkMap.get(`${r.domain}\t${kw}`) ?? 0;
          if (isTemplateKeyword(r.domain, n)) continue;
          if (n > best) {
            best = n;
            bestKw = kw;
          }
        }
      }
      if (best > 1) {
        score += 0.5 * Math.log2(best);
        basis.push(`${r.domain}×「${bestKw}」${best}件`);
      }
    }
    // Bookshelf is 2D-only, so the overlap bonus only counts on the
    // 2D side; on the 3D/other side it would be a cross-dimension signal.
    if (r.inBookshelf === 1 && (dimension === "2d" || dimension === "all")) {
      score += 2;
      basis.push("本棚にもあり");
    }
    score = Math.round(score * 10) / 10;
    if (score > 0) scoredItems += 1;
    byId.set(r.id, {
      score,
      basis,
      creator: entity ? entityLabel(entity) : null,
      creatorBasis: extracted.get(r.id)?.basis ?? null,
      creatorUrl: entity ? (extracted.get(r.id)?.url ?? null) : null,
      entityKey,
    });
  }

  // --- groups + author coverage stats ---
  const titleGroups: TitleGroup[] = [...titleMap.values()]
    .filter((e) => e.n > 1)
    .sort((a, b) => b.n - a.n)
    .slice(0, 20)
    .map((e) => ({
      label: coreTitle(e.sample),
      query: coreTitle(e.sample),
      n: e.n,
      bookshelfN: e.bookshelfN,
      bookmarkN: e.bookmarkN,
    }));
  const toCreatorGroup = (e: Entity): CreatorGroup => {
    const label = entityLabel(e);
    return {
      label,
      aliases: [...new Map(
        [...e.names.keys()]
          .filter((name) => name !== label
            && !/japanese$/i.test(name)
            && !(name.includes(label) && name.length > label.length))
          .map((name) => [normAuthorName(name), name]),
      ).values()].slice(0, 4),
      n: e.bookshelfN + e.bookmarkN,
      bookshelfN: e.bookshelfN,
      bookmarkN: e.bookmarkN,
      domains: [...e.domains.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([domain, n]) => ({ domain, n })),
    };
  };
  const creatorGroups = [...entities.values()]
    .filter((e) => e.bookshelfN + e.bookmarkN > 1)
    .sort((a, b) => (b.bookshelfN + b.bookmarkN) - (a.bookshelfN + a.bookmarkN))
    .slice(0, 30)
    .map(toCreatorGroup);
  const bookmarkCreatorGroups = [...entities.values()]
    .filter((e) => e.bookmarkN > 1)
    .sort((a, b) => b.bookmarkN - a.bookmarkN)
    .slice(0, 20)
    .map(toCreatorGroup);
  const domainKeywordGroups: DomainKeywordGroup[] = [...dkMap.entries()]
    .map(([key, n]) => {
      const [domain = "", keyword = ""] = key.split("\t");
      return { domain, keyword, n, domainTotal: domainTotal.get(domain) ?? n };
    })
    .filter((e) => e.n >= 3 && !isTemplateKeyword(e.domain, e.n))
    .sort((a, b) => b.n - a.n)
    .slice(0, 20);
  const genericExamples = [...genericMap.entries()]
    .filter(([, n]) => n > 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([title, n]) => ({ title, n }));

  let authorKnownBookmark = 0;
  let authorUnknownBookmark = 0;
  let authorKnownBookshelf = 0;
  let authorUnknownBookshelf = 0;
  const unknownDomainMap = new Map<string, number>();
  for (const r of workRows) {
    const known = entityKeyById.has(r.id);
    if (r.source === "bookmark") {
      if (known) authorKnownBookmark += 1;
      else {
        authorUnknownBookmark += 1;
        if (r.domain) unknownDomainMap.set(r.domain, (unknownDomainMap.get(r.domain) ?? 0) + 1);
      }
    } else if (known) authorKnownBookshelf += 1;
    else authorUnknownBookshelf += 1;
  }
  const unknownByDomain = [...unknownDomainMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([domain, n]) => ({ domain, n, total: domainTotal.get(domain) ?? n }));

  return {
    byId,
    entityItemIds: new Map([...entities.values()].map((e) => [e.key, e.itemIds])),
    entityByNorm,
    titleGroups,
    creatorGroups,
    bookmarkCreatorGroups,
    domainKeywordGroups,
    stats: {
      totalItems: workRows.length,
      scoredItems,
      genericTitleItems: [...genericMap.values()].reduce((a, b) => a + b, 0),
      genericExamples,
      templateKeywordExample,
      authorKnownBookmark,
      authorUnknownBookmark,
      authorKnownBookshelf,
      authorUnknownBookshelf,
      unknownByDomain,
    },
  };
}

// Weight used by the duplicate-weighted axis aggregation.
export function dupWeight(score: number): number {
  return 1 + score / 4;
}
