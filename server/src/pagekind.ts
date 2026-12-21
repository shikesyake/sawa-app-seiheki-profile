// Bookmark page-kind classification: is the bookmarked page itself a
// work / post / video page, or a non-work page (author page, listing,
// search results, tag/category index)? Author and listing pages were
// mixed into the explore list as if they were works (no cover, no
// metadata, inflated counts), so they are separated everywhere:
// explore defaults to work pages, and duplicate / author / domain
// aggregation excludes non-work pages instead of counting them as
// works. URLs whose shape gives no reliable signal stay "unknown"
// and get their own tab rather than being guessed into either side.

export type PageKind = "work" | "nonwork" | "unknown";

export interface PageKindVerdict {
  kind: PageKind;
  basis: string;
}

const work = (basis: string): PageKindVerdict => ({ kind: "work", basis });
const nonwork = (basis: string): PageKindVerdict => ({ kind: "nonwork", basis });
const unknown = (basis: string): PageKindVerdict => ({ kind: "unknown", basis });

// Classification is pure URL-shape work; cache it because overview /
// stats paths classify thousands of bookmark URLs per request.
const cache = new Map<string, PageKindVerdict>();

export function classifyPageKind(urlStr: string, title = ""): PageKindVerdict {
  const key = `${urlStr}\n${title}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const verdict = classify(urlStr, title);
  if (cache.size > 20000) cache.clear();
  cache.set(key, verdict);
  return verdict;
}

// Non-bookmark rows: bookshelf archives are works; pixiv rows are tag
// aggregates (already separated by source, never mixed with pages).
export function pageKindOf(source: string, url: string | null, title: string): PageKindVerdict {
  if (source === "bookshelf") return work("本棚アーカイブ");
  if (source === "pixiv") return work("pixivタグ集計");
  if (!url) return unknown("URLなし");
  return classifyPageKind(url, title);
}

const NONWORK_SEGMENTS = new Set([
  "search", "tag", "tags", "category", "categories", "artist", "artists",
  "group", "groups", "series", "character", "characters", "user", "users",
  "member", "members", "model", "models", "channel", "channels", "creator",
  "creators", "fanclubs", "profile", "author", "authors", "playlist",
  "playlists", "list", "listing", "ranking", "popular", "latest",
  "trending", "home", "feed", "following", "followers", "genre", "genres",
  "studio", "label", "maker", "actor", "actors", "actress", "actresses",
  "pornstar", "pornstars", "circle", "circles", "parody", "parodies",
  "language", "type", "explore", "discover", "browse", "index",
]);

const WORK_SEGMENTS = new Set([
  "video", "videos", "watch", "post", "posts", "artworks", "reader",
  "gallery", "album", "albums", "file", "files", "status", "view", "item",
  "items", "product", "products", "detail", "movie", "movies", "clip",
  "clips", "photo", "photos", "image", "images", "doujinshi", "manga",
  "cg", "imageset", "novel", "thread", "topic", "article", "articles",
  "entry", "work", "works", "game", "seiga", "illust", "viewer",
  "postdetail", "content",
]);

function classify(urlStr: string, title: string): PageKindVerdict {
  let url: URL;
  try {
    url = new URL(urlStr);
  } catch {
    return unknown("URLを解析できない");
  }
  const host = url.hostname.replace(/^www\./, "");
  const seg = url.pathname
    .split("/")
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  const lowerSeg = seg.map((s) => s.toLowerCase());
  const q = url.searchParams;
  const has = (...names: string[]) => names.some((n) => lowerSeg.includes(n));

  // --- site-specific shapes (verified against the bookmark URLs) ---
  if (host === "hitomi.la" || host === "nozomi.la") {
    if (has("reader", "doujinshi", "manga", "cg", "imageset", "gamecg", "anime")) {
      return work("hitomi作品ページ");
    }
    if (
      has("artist", "group", "character", "series", "tag", "type", "language") ||
      lowerSeg[0]?.startsWith("search")
    ) {
      return nonwork("hitomi作者・一覧・検索ページ");
    }
  }
  if (host === "kemono.cr" || host.endsWith(".kemono.cr") || host === "pawchive.pw") {
    if (lowerSeg.includes("post")) return work("kemono/pawchive投稿ページ");
    if (lowerSeg[0] === "file" || lowerSeg[0] === "data") return work("kemonoファイル単体");
    if (lowerSeg[1] === "user" && seg.length === 3) {
      return nonwork("kemono/pawchive作者ページ");
    }
    if (seg.length <= 1) return nonwork("kemono/pawchive一覧ページ");
  }
  if (host === "dic.pixiv.net") return nonwork("pixiv百科事典の用語ページ");
  if (host === "pixiv.net") {
    if (lowerSeg[0] === "artworks" || lowerSeg[0] === "novel") return work("pixiv作品ページ");
    if (lowerSeg[0] === "users") return nonwork("pixiv作者ページ");
    if (has("tags", "search")) return nonwork("pixivタグ・検索ページ");
  }
  if (host === "fantia.jp" || host.endsWith(".fantia.jp")) {
    if (lowerSeg[0] === "posts") return work("fantia投稿ページ");
    if (lowerSeg[0] === "fanclubs") return nonwork("fantiaサークルページ");
    if (host === "spotlight.fantia.jp" && seg.length === 1) {
      return nonwork("fantiaサークルページ");
    }
  }
  if (host === "e-hentai.org" || host === "exhentai.org") {
    if (lowerSeg[0] === "g" || lowerSeg[0] === "s") return work("e-hentai作品ページ");
    return nonwork("e-hentai一覧・検索ページ");
  }
  if (host === "nhentai.net") {
    if (lowerSeg[0] === "g") return work("nhentai作品ページ");
    return nonwork("nhentai作者・一覧・検索ページ");
  }
  if (host === "rule34.xxx" || host.endsWith("gelbooru.com")) {
    if (q.get("s") === "view" && q.get("id")) return work("rule34投稿ページ");
    if (q.get("s") === "list" || q.has("tags")) return nonwork("rule34タグ一覧・検索ページ");
  }
  if (host === "danbooru.donmai.us") {
    if (lowerSeg[0] === "posts" && seg[1]) return work("danbooru投稿ページ");
    if (has("posts", "artists", "tags", "pools")) return nonwork("danbooru一覧・検索ページ");
  }
  if (host === "x.com" || host === "twitter.com") {
    if (lowerSeg[1] === "status" && seg[2]) return work("X投稿ページ");
    if (seg.length === 1 || lowerSeg[0] === "search" || lowerSeg[0] === "i") {
      return nonwork("Xプロフィール・一覧・検索ページ");
    }
  }
  if (host.endsWith("pornhub.com")) {
    if (lowerSeg[0] === "view_video.php" || q.has("viewkey")) return work("pornhub動画ページ");
    return nonwork("pornhubモデル・一覧・検索ページ");
  }
  if (host === "youtube.com" || host === "youtu.be") {
    if (lowerSeg[0] === "watch" || lowerSeg[0] === "shorts" || host === "youtu.be") {
      return work("YouTube動画ページ");
    }
    if (has("channel", "user", "c", "results", "playlist", "feed")) {
      return nonwork("YouTubeチャンネル・一覧・検索ページ");
    }
  }
  if (host === "nicovideo.jp" || host.endsWith(".nicovideo.jp")) {
    if (has("watch")) return work("ニコニコ動画ページ");
    if (lowerSeg.some((s) => /^im\d+$/.test(s)) || q.has("im_id")) {
      return work("ニコニコ静画ページ");
    }
    if (has("tag", "user", "mylist", "search", "illust")) {
      return nonwork("ニコニコ一覧・検索ページ");
    }
  }
  if (host === "myfans.jp") {
    if (lowerSeg[0] === "posts") return work("myfans投稿ページ");
    if (seg.length === 1) return nonwork("myfans作者ページ");
  }
  if (host === "bunkr.cr") {
    if (lowerSeg[0] === "a") return work("Bunkrアルバム");
    if (lowerSeg[0] === "f") return work("Bunkrファイル");
  }
  if (host === "mypikpak.com" && lowerSeg[0] === "s") return work("PikPak共有ファイル");
  if (host === "monsnode.com") {
    if (/^v\d+$/.test(lowerSeg[0] ?? "")) return work("monsnode動画ページ");
    if (seg.length === 0 || lowerSeg[0]?.startsWith("search")) {
      return nonwork("monsnode一覧・検索ページ");
    }
  }
  if (host === "twihub.net") {
    if (lowerSeg[0] === "posts" || lowerSeg[0] === "viewer") return work("twihub投稿・動画ページ");
    if (seg.length === 0) return nonwork("twihub一覧ページ");
  }
  if (host === "xvideos.com") {
    if (lowerSeg[0]?.startsWith("video")) return work("xvideos動画ページ");
    if (has("tags", "profiles", "channels", "search")) {
      return nonwork("xvideos一覧・検索ページ");
    }
  }
  if (host === "hinban.com") {
    if (/^fc2-ppv-\d+/.test(lowerSeg[0] ?? "")) return work("hinban作品ページ");
    if (seg.length === 1) return nonwork("hinban人物・一覧ページ");
  }
  if (host === "seaart.ai") {
    if (has("postdetail", "detail", "app")) return work("SeaArt投稿ページ");
    return nonwork("SeaArtモデル・一覧ページ");
  }
  if (host === "ero-labs.com") {
    if (has("game", "product")) return work("ero-labs作品ページ");
    if (has("news", "prereg")) return nonwork("ero-labsニュース・一覧ページ");
  }
  if (host === "video.fc2.com") {
    if (lowerSeg[1] === "content") return work("FC2動画ページ");
    if (lowerSeg[1] === "account") return nonwork("FC2アカウントページ");
  }
  if (host === "google.com" && lowerSeg[0] === "search") return nonwork("Google検索ページ");
  if (host.endsWith("wikipedia.org")) return nonwork("Wikipedia記事ページ");
  if (host.endsWith("stripchat.com") && seg.length === 1) {
    return nonwork("配信者ページ");
  }
  if (host === "dlsite.com" || host.endsWith(".dlsite.com")) {
    if (has("work", "product")) return work("DLsite作品ページ");
    if (has("circle", "maker", "search")) return nonwork("DLsiteサークル・検索ページ");
  }

  // --- generic shapes ---
  if (seg.length === 0) {
    if (q.has("p") || q.has("id") || q.has("v") || q.has("post_id") || q.has("content_id")) {
      return work("クエリ指定の個別ページ");
    }
    return nonwork("トップ・一覧ページ");
  }
  const last = lowerSeg[lowerSeg.length - 1] ?? "";
  if (/\.(jpe?g|png|gif|webp|mp4|mov|webm|zip|rar|7z|pdf)$/.test(last)) {
    return work("ファイル直リンク");
  }
  // Blog archives: /archives/{id}.html is an article, /archives alone a list.
  if (lowerSeg[0] === "archives" || lowerSeg[0] === "archive") {
    if (seg[1] && /\d/.test(seg[1])) return work("ブログ記事ページ");
    return nonwork("ブログアーカイブ一覧ページ");
  }
  if (lowerSeg.some((s) => s === "page") && /^\d+$/.test(last)) {
    return nonwork("一覧のページ送り");
  }
  if (lowerSeg[0]?.startsWith("search") || has("search")) {
    return nonwork("検索ページ");
  }
  if (/^(post|video|v|fc2-ppv|rj)[-_]?\d+/.test(lowerSeg[0] ?? "")) {
    return work("ID付き個別ページ");
  }
  const nonworkSeg = lowerSeg.find((s) => NONWORK_SEGMENTS.has(s));
  if (nonworkSeg) {
    // A deeper post segment wins: /user/{id}/post/{id} is a work page
    // even though it passes through an author segment.
    const postIdx = Math.max(lowerSeg.indexOf("post"), lowerSeg.indexOf("posts"));
    if (postIdx >= 0 && seg[postIdx + 1]) return work("投稿ページ");
    return nonwork(`作者・一覧・検索系パス（/${nonworkSeg}/）`);
  }
  if (lowerSeg.some((s) => WORK_SEGMENTS.has(s) || s.includes("video"))) {
    return work("作品・投稿・動画系パス");
  }
  if (
    seg.some(
      (s) =>
        /^\d{3,}$/.test(s) ||
        /^\d+[-_]/.test(s) ||
        /[-_]\d{4,}$/.test(s.replace(/\.html?$/, "")),
    )
  ) {
    return work("ID付き個別ページ");
  }
  if (/\.html?$/.test(last) && last.length > 12) return work("個別記事・作品ページ");
  if (seg.length >= 3) return work("深い個別ページ");
  if (/検索結果|一覧ページ|タグ一覧|カテゴリ一覧|ランキング/.test(title)) {
    return nonwork("タイトルが一覧・検索を示す");
  }
  if (/-matome$/.test(last)) return nonwork("まとめ・一覧ページ");
  return unknown("URL形式から作品か一覧か判定できない");
}
