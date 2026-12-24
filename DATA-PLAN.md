# Data Plan

## Context provenance
- `アプリでも作るか / 3次元2次元とかで / 全部かな` (verbatim request: build an app classifying everything by 2D/3D)
- Parent handoff: data in `workspace/adult/` (bookshelf/pixiv/bookmark analyses, bookmark-titles TSV 4,387 rows, bookmark-not-in-bookshelf TSV, bookmarks-9144 HTML, tab groups) and bookshelf tree `workspace/user/files/tree_8_cz4r.txt` (UTF-16). App must cover bookshelf + pixiv + bookmarks, classified by 2次元/3次元/その他 and three axes （部位・衣装／孕み・排卵／拘束・強制・催眠）, searchable/filterable; bookmark 2D/3D auto-judged by domain + keywords with the basis shown; personal data, no public-facing copy.
- Prior analysis conclusions (from the md files, read in full): three axes recur across all three sources; pixiv = discovery (6,101 bookmarks, tag counts), bookshelf = author-deep storage (~80 authors), bookmarks = saved destinations (5,760 + 2,928 across two Chrome profiles), bookmark↔bookshelf overlap only 17 titles.

## Tested sources
### workspace/adult/bookmark-titles-20261221.tsv
**Used by**: seed generation (build-time script) → items table
**Test command**: python3 parse + domain counter
**Sample output**: 4,387 rows, all unique URLs; top domains bunkr.cr 1,252 / 85po.net 697 / x.com 566 / jpvy.org 168 / tokyomotion.net 117 / hitomi.la 117 / kemono.cr 94 / jp.pornhub.com 92
**Processing**: title+url rows; domain extracted; 2D/3D judged by domain rule table, mixed hosts (bunkr, x.com, mypikpak, youtube) by title keywords （同人誌 brackets, RJ/FC2 codes, 品番 pattern, JK/素人/ハメ撮り etc.); basis string stored per item. Titles sampled per domain to calibrate (bunkr mixes doujin zips and photo sets; x.com titles are mostly bare "X" → その他 unless keyword hits).

### workspace/adult/bookmarks-9144-20261221.html
**Used by**: seed generation → items table (profile=9144)
**Test command**: regex HREF extraction + domain counter
**Sample output**: 2,928 links; javclip.com 525 / youtube.com 372 / x.com 183 / twitter.com 176 / hitomi.la 125 / jp.pornhub.com 122; URL overlap with titles TSV = 23
**Processing**: dedupe by URL against profile 4419 rows (4419 wins, profile noted); same classification engine.

### workspace/adult/bookmark-not-in-bookshelf-20261221.tsv
**Used by**: seed generation (in_bookshelf flag)
**Sample output**: 4,370 rows vs 4,387 titles → 17 matched titles flagged 本棚あり.

### workspace/user/files/tree_8_cz4r.txt (UTF-16 bookshelf tree)
**Used by**: seed generation → items table
**Test command**: python3 tree parse (3-char indent units, ├─/└─ folder markers)
**Sample output**: 10,976 lines; ext counts jpg 4,275 / png 3,313 / zip 2,271 / pdf 22 / rar 6; top folders as / BEASTARS / CG / Phon_i_mng / syuttei / ゼロス / メスガキ / 作者 / 作者不明 / 合同誌
**Processing**: archive/book files only (zip/rar/pdf/7z) outside BEASTARS (manga volumes, excluded from taste analysis per bookshelf-analysis md); full folder path kept, author = folder under 作者/ when present; dimension=2次元 with basis 本棚（同人誌アーカイブ）; axes by title+path keywords (syuttei/排卵 path itself is a 孕み・排卵 hit).

### workspace/adult/pixiv-analysis-20261220.md + pixiv-following-20261220.md
**Used by**: seed generation (tag aggregate rows) + overview notes
**Sample output**: tag counts R-18 2,536 / オリジナル 1,637 / おっぱい 344 / 巨乳 272 / 中出し 246 / 拘束 186 / 触手 169 / おへそ 161 … (~70 tags with counts); following 1,168, overlap with bookshelf top authors 6/18
**Processing**: pixiv has no item-level export, so tags ship as weighted aggregate rows (source=pixiv, dimension=2次元, count shown, axes by tag keyword) — never presented as individual works. Following/bookshelf-author/tab-group findings shown as short analysis notes on the overview, sourced from the md files.

### Analysis md files (bookshelf-analysis, bookshelf-author-profiles, chrome-bookmarks, chrome-tab-groups)
**Used by**: overview notes + author ranking seed
**Processing**: author counts （隠れエリア198, 拝一樹129, Ie122, とらいし666 112 …) and per-author axis notes transcribed as data; prose summarized, counts verbatim.

## Long-term data behavior
- **Refresh policy**: none; static snapshot of 2026-12-20/21 data, imported once into the DB on first load (idempotent seed check). No external fetch at runtime; item links point out to the original URLs.
- **Growth**: user can override any item's dimension/axes in the UI; overrides persist in DB and survive re-seed (seed only runs when items table is empty).
- **Ordering**: explorer defaults to source grouping then title; sortable by title/count; paginated server-side (search + filters in SQL) so ~9,700 rows stay fast.
- **Time semantics**: snapshot dates shown as 2026-12-20/21 調査時点； no live claims.

## Rejected approaches
- **Tried**: including every bookshelf file (loose jpg/png)
  **Why rejected**: ~7,600 mostly numbered images + BEASTARS pages add noise, not searchable works; archives/books are the collection unit the analysis used.
- **Tried**: treating pixiv tags as items equal to works
  **Why rejected**: only aggregate tag counts exist; rows are labeled タグ集計 with counts so the profile math stays honest (dimension/axis totals shown per-source, pixiv weighted separately).

## Edit 2026-12-21: duplicate weighting + cross-source authors
- User premise: bookmarks are opened/bulk-saved at the slightest spark, so
  repetition (same title / same author / same domain+keyword) signals how
  hard something hits. Implemented as a per-item 刺さり度 score in
  `server/src/duplicates.ts`: 2·log2(same-title) + log2(same-author entity)
  + 0.5·log2(max same domain×keyword) + 2 if also on bookshelf; pixiv tags
  score log2(frequency). Overview axis aggregation toggles plain counts vs
  duplicate-weighted (weight = 1 + score/4; pixiv by tag frequency).
- Verified against seed data before shipping: exact-URL duplicates 0 (deduped
  at seed); same-title groups are mostly generic page titles ("| Hitomi.la"
  113, "Kemono" 94, twihub 動画詳細/ビューワー) — excluded as templates, with
  counts shown in UI. Meaningful title groups: JK|Bunkr 8, Kigae 7,
  nyax2201 7. Domain×keyword top: 85po×巨乳 28, rule34×thigh 27,
  avple×制服 26, bunkr×水着 23; jpvy×隠し撮り 168/168 is site-template text
  (keyword in >60% of a domain's titles) and excluded. Weighted bookmark
  body axis 12%→15%.
- Author extraction (`duplicates.ts`): hitomi/nozomi artist: URL, pixiv title
  suffix, kemono-family service+user ID (kemono.cr/.su/.party and its
  successor pawchive.pw share IDs — same author merged across the move),
  danbooru drawn-by, fantia fanclub circle(author), ginmoe suffix,
  [circle (author)] brackets, repeated "作者名 - 作品名" prefixes (≥3),
  bookshelf author folders. Normalization: NFKC, case/symbol/underscore
  removal, @handle and 氏 stripping, hitomi _japanese suffix, kana→romaji
  alias keys; union-find over name/alias/service-ID keys. Kanji vs romaji
  readings merge only via bracket pairs or service IDs.
- Coverage (verified): bookmark authors extracted 445/4,511, 作者不明 4,066
  (mostly bunkr/85po/javclip with no author in title/URL — shown explicitly,
  never guessed); bookshelf 1,788/2,298. Cross-source merges found:
  世界最速のパンダ pixiv 21 + nozomi 2 = 23, モイスチャンZ bookshelf 44 +
  kemono/pawchive 6, pepper0 59 + 1, Fantasy Factory 小丁 9 via circle/author
  aliases, Ekakibit 6 across case variants.
- classify.ts: control keyword "操" replaced with 操り/操る/操られ (single-char
  操 matched Chinese slang/体操/操作 in ~22 bookmark titles).

## Edit 2026-12-21: cover thumbnails (metadata only, blurred by default)
- User: 「サムネぐらいか」 + parent scope: identification cover thumbnails
  for bookmark items only; no page-body reader. Explicit images blurred
  initially, tap to reveal; unavailable shown as placeholders with counts.
  Follow-up: bulk blur toggle as a persisted setting (default ON).
- Implementation (`server/src/thumbnails.ts`): on explore-page view,
  `resolveThumbnails` fetches each bookmark page's preview metadata only
  (og:image / twitter:image / image_src / JSON-LD thumbnailUrl / video
  poster; direct image URLs used as-is), downloads the image bytes once
  (type sniffed, ≤3MB, public http/https only), stores them as owned
  blobs (`thumb/<itemId>.<ext>`), and caches ok/failed+reason in the
  `thumbnails` table. Generic site-wide previews (logo/opengraph-image
  paths) count as unavailable. Failed placeholders tap-to-retry (force).
  Bookshelf/pixiv rows show 表紙なし placeholders. Overview + explore show
  取得済み/取得不可/未取得 counts over all 4,511 bookmarks; fetching is
  lazy per viewed page (50 at a time, concurrency 6), never bulk-scraped.
- Blur setting: `settings` table key `thumb_blur`, default ON when unset;
  bulk toggle on overview (switch) and explore (chip), persisted via
  `setBlurThumbs`; per-item tap reveals/re-blurs individually.
- Source test (2026-12-21, sample fetches, og:image presence only):
  bunkr.cr / 85po.net / jp.pornhub.com / tokyomotion.net / monsnode.com /
  fantia.jp expose per-item og:image; pawchive.pw og:image is the creator
  icon; javclip.com og:image is a generic /opengraph-image (excluded);
  hitomi.la / nozomi.la / kemono.cr / jpvy.org / twihub.net / x.com expose
  no preview metadata (JS shells) → 取得不可； avple.tv / pixiv.net /
  rule34.xxx / danbooru returned 403 → 取得不可 with reason. No gallery
  internals (e.g. hitomi thumbnail CDN derivation) are scraped.

## Edit 2026-12-21 (2): page metadata enrichment + tag search
- Parent scope: beyond the cover thumbnail, fetch page metadata
  (author/circle/series/tags/language/page count) for hitomi etc.
  bookmarks, display per item, searchable/filterable by tag; never list
  page-body images.
- Implementation (`server/src/metadata.ts`, `item_metadata` table):
  lazy per viewed explore page like thumbnails, cached ok/failed+reason,
  counts shown on overview/explore/rankings. Sources verified 2026-12-21
  (field presence only): hitomi galleryinfo via
  ltn.gold-usergeneratedcontent.net/galleries/<id>.js (artists/groups/
  parodys/characters/tags/language; files array counted for page total,
  hashes/names discarded; 173/241 hitomi URLs are gallery URLs);
  kemono family via successor pawchive API (post + profile name; kemono
  hosts themselves 403/disconnect, shared IDs make pawchive work);
  e-hentai official gdata API (namespaced tags, filecount); generic
  page meta (keywords/article:tag/author/JSON-LD) for 85po/tokyomotion
  etc. pixiv ajax, danbooru, rule34 return 403 → 取得不可 with reason.
- Search: text query also matches metadata author/circle/series/tags;
  exact tag filter (`tag` arg) via tag chips on items and the rankings
  tab tag ranking (fetched subset only, labeled as such).
- Security fix from audit critique: thumbnail/metadata fetches now use
  manual redirect handling, revalidating every hop against non-public
  hosts (`fetchWithTimeout` in thumbnails.ts).

## Edit 2026-12-21 (3): site/domain multi-select picker
- User screenshot request: keep source chips as-is, add an expand button
  after pixivタグ opening site/domain selection (hitomi, kemono,
  pawchive, rule34, danbooru, pixiv, ...), multi-select.
- Implementation: `domains: string[]` filter (searchItems `domains`
  arg, IN list); overview returns `allDomains` counts. Panel lists named
  site groups (mirror/successor domains grouped: hitomi+nozomi,
  kemono cr/su/party, pornhub jp+global, X+twitter) with summed counts,
  then remaining domains by count (top 40). Selecting a site switches
  source to bookmark. Verified in sandbox: hitomi+kemono.su+rule34 =
  326 items; tag filter and metadata text search return fetched items;
  e-hentai metadata ok after one retry (author/circle/series/language/
  33 pages).

## Edit 2026-12-21 (4): hitomi cover thumbnails via galleryinfo
- User: 「表紙なしは何？ hitomiで取れないわけない」+ largest usable variant.
  Cause: thumbnail resolution only read og:image-style preview metadata,
  which hitomi's JS-shell gallery page does not carry, so every hitomi
  item cached as failed （表紙メタデータなし） while metadata (galleryinfo)
  succeeded.
- Verified 2026-12-21 against 5 bookmarked gallery IDs and hitomi's own
  gallery.js/common.js: cover = first galleryinfo file's hash at
  `https://<a|b>tn.gold-usergeneratedcontent.net/webpbigtn/<last>/<prev2>/<hash>.webp`
  (640px long edge, ~42–65KB; avifbigtn exists but AVIF is not a storable
  artifact image format, so webpbigtn is the largest usable). Fallbacks
  webpsmalltn (300px) → webpsmallsmalltn (150px). Only files[0] is used;
  the rest of the file list is discarded, no body page is fetched.
- Artist/series/search listing URLs (no gallery ID) stay 取得不可 with
  reason 一覧ページのため表紙なし. Cached hitomi failures with the old
  reason are treated as stale and refetched automatically on next view;
  new failures carry distinct reasons and stay cached.

## Edit 2026-12-21 (5): thumbnail lightbox (pop-out enlarge)
- User: 「サムネタップしたらポップアウト拡大表示、画像以外の周りタップで戻る。
  小さくて判別つかん」
- Implementation (client only, `ThumbLightbox` in App.tsx): tapping an ok
  cover thumbnail opens a full-screen enlarged view (same owned blob,
  object-contain, max 92vw × 78dvh, pop animation, title + domain caption).
  Tapping anywhere around the image, the × button, or Esc closes it; body
  scroll is locked while open. Opening counts as the per-item blur reveal
  (initial list stays blurred when bulk blur is ON); tapping the enlarged
  image itself re-blurs/reveals. No new data source.

## Edit 2026-12-21 (6): kemono.su / kemono.party -> kemono.cr everywhere
- User: kemono.su and kemono.party domains moved; replace all with
  kemono.cr (image fetch source, displayed links, tap targets), and make
  existing failed caches refetchable.
- Verified 2026-12-21: kemono.su unreachable (connection failure);
  kemono.cr serves 200 but is a JS shell (no og:image) and its API
  returns 403, so kemono cover thumbnails still resolve as 取得不可
  after refetch; metadata continues via the pawchive API (shared IDs),
  and links now open on kemono.cr.
- Changes: seed-data URLs rewritten (40 su + 32 party -> cr; 166 total),
  classify/metadata/site-picker domain lists trimmed to kemono.cr, and
  migration 0005 rewrites existing items.url/domain/dimension_basis and
  deletes failed thumbnail/metadata cache rows for kemono.cr items so
  they refetch on next view.
- Follow-up: c1–c6.kemono.party direct-file subdomains also rewritten to
  c*.kemono.cr (seed + migration 0006, failed caches cleared). Neither
  host resolved from the build environment; kemono.cr/data/... 302s to
  n1.kemono.cr. Kemono items additionally show a "pawchive.pwで開く"
  link (same path on pawchive, verified 200 for post and user pages);
  the redundant "kemono.crで開く" button was removed 2026-12-21 at the
  user's request (title link still points at the kemono.cr URL).
- Kemono thumbnails via pawchive (2026-12-21): kemono.cr has no cover
  metadata, so post/user/data kemono items now fetch one preview
  thumbnail from the successor pawchive.pw — API
  https://pawchive.pw/api/v1/{service}/user/{id}/post/{id} (or /posts
  for author pages) gives file/attachments paths, and
  https://img.pawchive.pw/thumbnail/data<path> serves an 800px-wide
  WebP preview (verified 200; full file 403 and never fetched). If the
  first candidate is an extreme wide banner (aspect >= 2.4, from the
  image header), the next candidate is used. /file/<hash> items (88)
  have no pawchive counterpart (404) and stay 取得不可 with reason
  ファイル単体ページのため表紙なし. Migration 0008 deletes failed
  kemono thumbnail caches; stale generic-reason failures also refetch
  lazily in resolveThumbnails.
- Kemono link default (2026-12-21): kemono items open the pawchive.pw
  version by default (title link and button). Items with no pawchive
  counterpart — /file/ single-file pages and c*.kemono.cr/data/ direct
  files by URL shape, plus post/user pages whose thumbnail/metadata
  fetch hit a pawchive-side HTTP 404 — switch the button label to
  「pawchiveなし・kemono.crで開く」(direct files: 元リンク) and link to
  the original kemono.cr URL. Undetermined items default to pawchive;
  a successful thumbnail/metadata fetch (or a thumbnail failure that
  proves the pawchive post was fetched, e.g. 画像なし) counts as
  counterpart-exists. Client-side only (kemonoLink in App.tsx); stored
  URLs stay kemono.cr.

## Edit 2026-12-21 (7): metadata authors join author entities + author links
- User: 「作者不明って何？ちゃんと出るけど」— items whose fetched metadata
  showed an author (e.g. hitomi galleryinfo "tempura dozaemon") still
  displayed 作者不明, because title/URL author extraction and metadata
  authors were not linked; display, 作者不明 filter, and rankings
  contradicted each other. Fix: fetched metadata author/circle
  (item_metadata status ok) merge into the same union-find author entity
  as the item's title/URL extraction in duplicates.ts, so they drive
  creator display, author filtering (including 作者不明のみ exclusion),
  creator rankings, duplicate scores, and author-coverage stats. The
  dup-index cache fingerprint now includes item_metadata aggregates so
  newly fetched metadata rebuilds the index; the client also derives
  the creator line from just-fetched metadata immediately and
  invalidates the duplicates query after metadata resolves.
- Author-name links (same edit): creator names (item row + metadata
  author/circle) link to the source author page when constructible —
  hitomi/nozomi artist/{slug}-japanese.html and
  group/{slug}-japanese.html (Japanese page, per the user's
  2026-12-21 request; slug = ASCII name percent-encoded, format taken
  from the user's own artist-page bookmarks; non-ASCII names are not
  guessed),
  pawchive.pw/{service}/user/{id} for kemono family,
  pixiv.net/users/{id} when the bookmark itself is a user page,
  fantia.jp/fanclubs/{id} / spotlight.fantia.jp/{seg}, x.com/{handle}.
  Otherwise (bookshelf, pixiv artwork titles, bracket/prefix extraction,
  e-hentai/generic metadata, …) the name links to the in-app
  author-filtered list. No new external source; URLs are constructed
  from stored item URLs / fetched metadata names only.
- Co-authors: metadata listing several authors/circles (anthologies)
  does not union them into one person. The first author is the item's
  primary creator; the item additionally counts under each co-author's
  own entity for filtering/rankings (single-item co-author entities
  exist for filtering but rankings require repetition).

## Edit 2026-12-21 (8): 2D/3D separation + profile finish
- Final structure (after several user corrections): 全体像 and メモ are
  top-level siblings. Inside 全体像, a 2次元/3次元 switch selects the
  dimension container; 概要 is the previous overview summary unchanged,
  and 探索 / 重複 live inside the selected dimension. 作者 (author
  ranking + author repetition + author-group sort/filter) is a 2D-side
  item only; ドメイン (domain ranking) is a 3D-side item, domain
  aggregation centered on 3D items. メモ is organized as 共通 / 2次元 /
  3次元 / 根拠と限界.
- Server: duplicate index is built per dimension scope ("all" only for
  the unchanged overview summary metrics); title groups, author
  entities, domain×keyword and scores never aggregate across
  dimensions, and the same author name on both sides is separate.
  Author-repetition score component and creator groups are 2D-only;
  the bookshelf-overlap bonus is 2D-only (bookshelf is 2D). Domain
  lists, metadata tag rankings and thumbnail/metadata stats are
  returned per dimension (dimensionSplit). その他 items belong to
  neither side; their excluded count is shown, with a separate
  その他を確認 view so misclassifications can still be fixed.
- Notes/profile content: common core （意志迂回構造・落差・完全収集・
  重複=信号）, 2D （排卵/妊娠/生殖活性化 rooted in bookshelf folder +
  self-report, not tag frequency alone; 催眠/拘束/強制反応; 胸と細分化
  部位; 断面図・医学/生理可視化）, 3D （ドアップ本気自慰・本気汁・
  無理/ツルツルでピンクい男の娘可; 平常時から大きい乳頭・長乳首/
  開発系無理・ブラなし浮き), plus video-validation evidence and limits
  (検証50: 神2/刺さる26/普通20/不明2/刺さらない0, selection bias,
  face-neutral AUC 0.761, top10 10/10, spot-check 11 hits ranked 6-45
  incl. genital-box-0 cases, model axes usable vs weak) — all from the
  parent handoff of the user's own statements and validation results,
  with confidence labeled per section. No new external source.

## Edit 2026-12-21 (9): bookmark page-kind separation (work vs author/listing)
- User correction: the annoyance was not sites mixing, but bookmarked
  author pages / listing pages (hitomi artist pages etc.) appearing in
  the explore list as if they were works. Separate by bookmarked page
  kind, not by site; keep 全体像/メモ, 2D/3D, 作者/ドメイン structure.
- Implementation (`server/src/pagekind.ts`): URL-shape classification
  work / nonwork （作者・一覧・検索） / unknown, with per-site rules
  verified against the kept bookmark URLs (hitomi reader/doujinshi/
  manga/cg/imageset = work, artist/group/character/series/search =
  nonwork; kemono/pawchive /{service}/user/{id} = author page vs
  /post/ = work; pixiv artworks vs users; fantia posts vs fanclubs;
  e-hentai /g/ vs root; rule34 s=view&id vs s=list; pornhub
  view_video vs model/search; X status vs profile; etc.) plus generic
  segment/ID/file rules. Unknown shapes are not guessed into either
  side. Verified on the 4,511 kept bookmarks: work 4,220 / nonwork
  237 / unknown 54 (2D: 580/131/5, 3D: 2,511/82/34, other:
  1,129/24/15). hitomi 173 work / 68 nonwork.
- Explore defaults to the work tab; 作者・一覧ページ and 判定不明 are
  separate tabs with counts under the current filters
  (`searchItems.pageKind` + `pageKindCounts`). Site-picker counts
  follow the selected tab (`dimensionSplit.domainsByKind`). Bookshelf
  archives and pixiv tag aggregates count as the work side.
- Non-work pages are not counted as works anywhere: excluded from the
  duplicate index (scores, title/author/domain-keyword groups, author
  rankings, 作者不明 counts), axis aggregates (count + weighted),
  domain ranking (work domains only), tag ranking, and thumbnail /
  metadata fetch + stats (resolvers return na; stats exclude them
  from totals and 取得不可）. Excluded counts are shown in overview /
  duplicates / author / domain views. Author pages still display and
  filter by their extracted author name (outside the dup index).
- No new external source; classification is derived from stored
  bookmark URLs/titles only.

## Edit 2026-12-22: pixiv covers (403 fix) + bookshelf cover import + thumb cache + hitomi reader page 1
- User reports: 「Pixivのサムネ、403」「本棚のサムネデータも取れん？」(chose app-side
  import, not a PC server)「このアプリキャッシュ残らない？ 毎回サムネ読み込んでる気がする」
  「リーダーページのブクマタップした場合に、1ページ目のアドレスを開くようにして」「ひとみね」.
- Pixiv diagnosis (verified 2026-12-22): www.pixiv.net page and ajax both 403
  (Cloudflare "Just a moment") from the server; touch/en/phixiv likewise.
  Official embed endpoint https://embed.pixiv.net/embed.php?illust_id=<id>
  returns XML with the pximg cover path (c/150x150/img-master/...) plus
  author/title for all-ages works, but answers plain "error30" for R-18
  works (all 5 sampled bookmarked works, e.g. 100355419). For those,
  https://pixiv.cat/<id>.jpg resolves the work and names the pximg
  original in its `x-origin-url` header; implementation sends a range
  request (bytes=0-0), reads only headers, never downloads/stores the
  original, derives img-master/..._p0_master1200.jpg, and stores the
  i.pximg.net c/600x1200_90 thumbnail variant (fallbacks 540x540_70,
  240x480) fetched with Referer https://www.pixiv.net/ (pximg 403s
  without it; verified 200 ~232KB for 100355419). The illust ID is sent
  to pixiv.cat only when the embed refuses; disclosed in UI copy.
  Cached generic pixiv failures （ページ取得失敗（HTTP 403） etc.) are stale
  and refetch once; new failures are pixiv-prefixed. Sandbox check:
  3 previously-failed R-18 pixiv items resolved ok, second call served
  from cache (identical checkedAt). Pixiv metadata now also comes from
  the embed (author only); R-18 stays 取得不可 with an explicit reason
  instead of HTTP 403.
- Bookshelf covers: archives live on the user's PC (D:\ech\mng), unreadable
  from the server, so covers are imported into the app. Explore's 本棚 tab
  has an import panel: it hands out bookshelf-thumbs.ps1 (extracts the
  first image per zip/cbz natively, rar/7z via 7-Zip if present, skips
  BEASTARS and PDF, downscales to 640px JPEG, mirrors folders into
  thumbs/), then the user picks the thumbs folder in the app; images are
  downscaled in-browser (max 640px JPEG) and uploaded in batches of 12
  to importBookshelfThumbs, which matches by normalized relative path
  (folder/title, leading picked-folder segments tolerated, unique-title
  fallback) and stores owned blobs in the same thumbnails table.
  Overview/explore show 取り込み済み counts. Sandbox check: import with
  thumbs/作者/アヘ丸/<title>.jpg matched item 1396, unknown path reported
  unmatched. PC-side work remaining for the user: run the script once
  (7-Zip needed for rar/7z), then pick the thumbs folder in the app.
- Thumbnail cache: server already stored covers once as owned blobs
  (stable ./blobs/<key> URLs, verified) and never re-fetches; the visible
  reload was client-side. Thumb results now persist in localStorage
  (rendered instantly as placeholder while the server confirms) and image
  bytes persist in IndexedDB keyed by item id + checkedAt (new
  ThumbResult.checkedAt), so revisits display without network; a
  re-fetch/re-import changes checkedAt and replaces the copy. Both layers
  fall back to the plain blob URL on storage failure.
- Hitomi reader links: hitomi/nozomi work URLs (reader/doujinshi/manga/
  cg/imageset/gamecg/anime) with a #<page> fragment > 1 now open #1
  (same work, page 1) from the title link, with a row note naming the
  bookmarked page; stored URLs unchanged, listing/artist/search pages
  untouched. Data check: 45 reader bookmarks point past page 1, plus
  2 gallery-page ones.

## Edit 2026-12-24: tokyomotion thumbnails + direct site chip
- User: 「Tokyomotionのサムネ取って、tokyomotionのタブというか二次元の
  サイトみたいに選択できるようにして」.
- Diagnosis (verified 2026-12-24 against 3 bookmarked video pages):
  tokyomotion video pages do carry og:image, but it points at
  cdn.tokyo-motion.net/media/videos/tmb<bucket>/<videoId>/default.jpg
  (640x360, ~11-28KB; the numbered 1.jpg-10.jpg variants are 256x144).
  The generic-preview exclusion in thumbnails.ts treated any
  default.jpg as a site-wide card, so every tokyomotion item cached as
  failed （表紙メタデータなし; sandbox: 163 work items, thumb ok 0 /
  failed 4 / unchecked 159).
- Fix: looksGeneric exempts the /media/videos/tmb\d+/\d+/default.jpg
  path shape (per-video ID in path). Cached tokyomotion failures with
  the old plain reason are stale and refetch once on next view; new
  tokyomotion no-metadata failures carry a tokyomotion-prefixed reason
  and stay cached. No new source: same og:image metadata path as other
  bookmark sites, bytes stored as owned blobs.
- UI: 3D explore source row gains a direct tokyomotion chip with work
  count (163), mirroring pixivタグ on the 2D side; one tap narrows to
  tokyomotion work pages, tap again clears. The サイト picker (which
  already listed tokyomotion) is unchanged for multi-select. The
  ブックマーク chip now clears the site filter and shows inactive
  while a site selection is on, so the row reads as tabs.

## Edit 2026-12-24 (2): axis taxonomy split + explanation/layout cleanup
- User: 「軸とかいうのアバウトすぎるでしょ クリオナでオホ声出してる奴が
  なんで拘束強制催眠の分類になるねん」+「説明が多くて目が泳ぐ」+「レイアウトもね」.
- Taxonomy v2 (`classify.ts`): four axes — 部位・衣装 / 孕み・排卵 /
  部位責め・自慰・反応 (new: クリ責め・乳首責め・クリオナ・オナニー・自慰・
  オホ声・潮吹き・絶頂・アクメ・アヘ顔/本気汁/ひくつき等) / 拘束・強制・催眠
  (narrowed to will-binding elements only: 拘束・催眠・強制・調教・常識改変・
  洗脳・時間停止・憑依・操り・凌辱・睡姦・盗撮・痴漢・レイプ・機械姦・
  感覚遮断・触手等; outcome words 堕ち・敗北・屈服 and bare 命令 dropped,
  精液・射精 dropped from preg). 強制絶頂 hits both reaction and control.
- Existing rows reclassified once on first load under v2
  (`axis_taxonomy_version` setting; manual overrides untouched, and a
  manual save recomputes reason hits for the selected axes only).
  Sandbox check: bookmark reaction 365 / control 256, bookshelf 40 / 104,
  pixiv tags 5 / 3; オホ声 search (3D) = 9 reaction, 0 control;
  クリオナ items are reaction-only with the matched keyword shown.
- UI: axis chips show label + matched keywords (max 2 +他n, 手動 when a
  manual axis has no keyword). Explanations folded below the main
  display (overview 内訳・収録基準・取得状況, duplicates 集計の読み方,
  bookshelf import 手順, notes items folded under titles); explore
  controls consolidated into one compact panel with the list directly
  below; nav compacted (全体像/メモ + 2次元/3次元/その他 in one row);
  item rows drop badge column and 判定 prose (basis in the edit panel).
  2D/3D separation and existing structure unchanged. No new source.

## Edit 2026-12-24 (3): axis redesign from tag/title distribution (2D/3D separate)
- User: 「盗撮系が拘束催眠強制と関係あんの？」「いちいち指摘で変えるの
  めんどいから今の軸が適正かもう一度洗い直して」「二次元も」
  「作品ページや動画ページのタグというのもあるからね」
  「それの分布も加味したら出せるんじゃね」.
- Distribution measured before designing: title/path keyword counts per
  dimension over seed data (2D n=3,014: 催眠51/排卵51/姉47/メスガキ45/
  ギャル37/バニー35/エルフ30/サキュバス29/水着29/中出し19/触手17/
  アクメ17; 3D n=2,627: オナニー236/隠し撮り172(jpvy定型含む)/妹157/
  JK139/自撮り106/配信82/巨乳75/盗撮58/乳首58/素人53/自慰52/
  pixiv tag frequencies, and fetched metadata tag rankings
  (2D hitomi: big breasts74/loli70/nakadashi69/ahegao63/blowjob61/
  stockings50/anal44/x-ray38/bondage29/collar30/mesugaki30/
  impregnation25; 3D video: オナニー50/素人41/診察22/羞恥21/検診19/
  ライブチャット18/マッサージ16/オホ声9/盗撮7/流出7).
- New axis sets (taxonomy v4, separate per dimension, no forced
  sharing): 2D = 胸・部位・衣装 / 孕み・排卵・体内 / 拘束・催眠・強制 /
  部位責め・反応 / 属性・関係. 3D = 自慰・反応 / 身体・衣装 /
  素人・個人撮影・配信 / 盗撮・覗き・流出 / 属性 / 診察・羞恥 /
  拘束・強制・催眠. Generic acts (blowjob/anal/group/フェラ/アナル)
  and composition (sole female/male) are not axes. Reaction and
  voyeur words never imply control. "other" items have no axis.
- Classification input now includes fetched page metadata tags
  (title/path + tags); newly fetched metadata refreshes that item's
  axes immediately. Matched tag/keyword stored as the reason and shown
  as a short chip. Definitions/include/exclude per axis are in the
  overview fold; counts are the axis bars per dimension x source.
- Reclassified once under v4; manual overrides untouched (legacy axis
  ids still display). Sandbox counts: 2D bookmark body196/preg113/
  control83/reaction78/attr117, bookshelf 97/83/100/40/229, pixiv
  weighted body2333/preg308/control453/reaction429/attr264; 3D
  bookmark reaction379/body405/amateur353/voyeur274/attr460/
  scenario38/control31. Sample check: d2-control top items hit
  mind control/collar tags; d3-voyeur samples are 盗撮 titles with
  reaction/body as separate chips; d3-scenario samples hit 診察/検診
  tags; 盗撮+control overlap only where 痴漢/睡眠姦 also present.

## Edit 2026-12-24 (4): pixiv frequency sort removed
- User: 「3次元でpixivのやつ選べるのもおかしいし、そもそもpixiv限定の
  ソート用意する必要ある？ pixivだけ表示にして重複順ソートで同じこと
  できる気がするんだけどどう？」
- Correct: pixiv tag score is log2(frequency) (duplicates.ts), so
  pixivタグ filter + 刺さり度順 is frequency order. Removed the
  頻度順（pixiv） option from the sort select in every dimension
  (remaining: ソース順 / タイトル順 / 刺さり度順 / 作者グループ順 on 2D).
  Overview pixivタグ link now jumps to source=pixiv + sort=dup on the
  2D side (previously sort=count without switching dimension).
- Dup sort now breaks score ties by count, so pixiv-only dup order is
  exactly frequency order despite the 0.1-rounded log2 score.
- Server keeps sort="count" only as a legacy alias migrated to "dup"
  (saved/stale callers), no UI offers it. Filters are not persisted
  client-side, so no stored UI state to migrate. No new source.

## Edit 2026-12-24 (5): sub-tag filter inside an axis
- User: 「軸は属性の有無、作品側は何の属性があるか」「例えば…属性押しても
  あれじゃん」— an axis chip alone only filters to "something in this axis
  is present", which is too coarse to be useful.
- Implementation: selecting an axis in explore now shows a sub-tag row
  under the axis chips listing that axis's constituent tags/keywords
  with counts (e.g. 身体・衣装 → 巨乳84/おっぱい58/乳首57/制服55/全裸40/
  computed server-side in searchItems (`axisTags`) from each item's
  stored axis reason hits under the other filters (dimension/source/
  site/query/page-kind/author/tag/dup) and before the sub-tag filter
  itself, so sibling counts stay put. Tapping a sub-tag narrows to
  items whose hits for that axis include that exact term (`axisTag`
  arg); tapping again or すべて clears it. 軸すべて/軸なし show no
  sub-tag row. Switching dimension now also resets axis+axisTag (axis
  sets differ per dimension; previously a stale axis from the other
  side matched nothing).
  metadata tag chips, the tag ranking and domain×keyword rows, and
- Sandbox checks (2026-12-24, from live v20): d3-body lists
  with counts recomputed for that site; d3-attr lists 妹163/
  d2-preg bookshelf 排卵42 (axisTags 排卵42/中出し14/種付け12/…)/
  d3-scenario+診察=25 all return sub-tags and narrow correctly;
  axis=all returns no sub-tags. No new source.
- Follow-up (「とりあえず全部出来るように」+ item-chip clarification):
  the sub-tag filter is generic over every 2D/3D axis
  (dictionary-driven, not limited to 属性/身体・衣装), and each
  item's reason chip terms are tappable on all axes — tapping a
  term selects that axis + that exact sub-tag under the current
  other filters (selected state shown in the sub-tag row and on

## Edit 2026-12-24 (6): selection visibility + search×axis AND made visible
- User: 「何を選択してるか上のボタンに出てない、ボックスの検索結果に軸が
  反映されてないように感じる」.
- Diagnosis: server already ANDed query/source/site/dimension/axis/
  axisTag, but axis chips showed no counts, the sub-tag row vanished
  when the query narrowed it to empty (selection invisible), the
  summary line only covered domains/author/tag, the search box only
  applied on submit and never synced external query changes.
- Server: axis filter moved from SQL to in-memory; `axisCounts`
  (all/none/each axis) returned under all other filters incl. query,
  before the axis filter, on the selected page-kind tab.
- Client: 選択中 summary at panel top (dimension/source-or-site/
  axis›sub-tag+count/query/author/tag/dup/sort + combined total,
  per-filter × and 全部解除); axis chips show live counts and ✓ when
  selected; sub-tag row always shows for a specific axis and the
  selected sub-tag stays as a ✓ chip even at 0 under the query;
  site button shows selected site names; dimension button shows ✓;
  search applies live (400ms debounce, pending timer never reverts a
  chip tap), clear × in the box, external query sync; previous list
  kept while refetching with 更新中…; work-card chip tap scrolls the
  panel into view. Count line spells the combination.
  axisCounts all 301/body 85; query with no match = 0 with empty
  unchanged.

  the filter-value/search guards were already exact-term, but axis
  so it never appeared as a sub-tag candidate.
- Fix (classify.ts, taxonomy v5 reclassifies existing rows once,
  and two-letter all-caps keywords (JK, OL) never match inside
  another ASCII alphanumeric string. Search guard tokenizes on
  punctuation as well as whitespace, still exact-token only, so
  remain excluded as before. Client exact-term check unchanged
  2D query hololive = 2 with no loli classification; standalone

## Edit 2026-12-24 (7): Japanese/English tag canonicalization
- User: 「日本語と英語タグを共通化して」. Same-meaning Japanese and
  English tags are now one canonical tag displayed in Japanese
  (`server/src/tags.ts`, ~130 groups). Raw fetched metadata tags stay
  stored as fetched; classification reason hits, card chips, axis
  sub-tag chips/counts/filtering, metadata tag display/tap filtering,
  tag ranking, domain×keyword repetition and text search all
  canonicalize, deduping per item (an item with both spellings counts
  once). Searching/filtering by either spelling returns the same set
  (verified: 巨乳 = big breasts search 105 / metadata-tag 75 /
  axis sub-tag 108; オナニー = masturbation search 374, 3D).
  English-only items classify under the Japanese tag (axis
  dictionaries gained the English equivalents of their Japanese
  keywords and vice versa: nipples→乳首, elf→エルフ, maid→メイド,
  gyaru→ギャル, squirting→潮吹き, amateur→素人, wife→人妻, …).
  ASCII keywords now match as word units (loli no longer hits
  hololive, thigh no longer hits thighhighs); a keyword occurring
  only inside a longer matched keyword is not a separate hit
  （姉妹 is not 姉＋妹). The 6-hit cap on stored reason hits was
  removed so sub-tag counts cover every matched tag (card display
  folds to 6 + 他n). Existing rows reclassify once (taxonomy v8);
  manual overrides keep their axes, stored hits canonicalize on
  display. 2D/3D separation unchanged; ambiguous neighbours stay
  separate （おっぱい≠巨乳, 隠し撮り≠盗撮, セーラー服≠制服,
  sister=姉妹 neither 姉 nor 妹 alone, dilf/sole composition kept
  distinct as 女性1人/男性1人 only where exact).
- Correspondence table (canonical ← aliases): 巨乳←big/large
  breasts, 爆乳←huge breasts, 貧乳←small breasts, おっぱい←boobs/
  tits, 乳首←nipples, 谷間←cleavage, おへそ←navel, 腋←脇/armpits,
  太もも←ふともも/thigh(s), お尻←ass, デカ尻←big ass, 陰毛←hairy/
  pubic hair, 褐色←dark skin, 眼鏡←メガネ/glasses, ツインテール←
  twintails, ポニーテール←ponytail, ストッキング←stockings,
  タイツ←pantyhose, ニーソ←thighhighs, バニーガール←バニー/bunny
  (girl), 水着←swimsuit, スクール水着←school swimsuit, ビキニ←
  bikini, 制服←schoolgirl uniform, パンツ←ぱんつ/panties,
  ランジェリー←lingerie, コスプレ←cosplay, 裸足←barefoot,
  ヌード←nude, ほくろ←beauty mark, 目隠し←blindfold, 中出し←中出/
  nakadashi/creampie, 妊娠←pregnant/pregnancy, 孕み←孕/
  impregnation, 排卵←ovulation, 子宮←womb/uterus, 断面図←x-ray/
  cross-section, 腹ボコ←stomach deformation, 種付け←breeding,
  母乳←lactation, 授乳←breast feeding, 拘束←bondage/bound/
  restrained, 催眠←hypnosis, 触手←tentacle(s), 強制←forced,
  首輪←collar, 洗脳←mind control, レイプ←rape, 痴漢←chikan,
  時間停止←time stop, 奴隷←slave, 女王様←femdom, 縛り←shibari,
  アヘ顔←ahegao, オナニー←自慰/オナニ/オナ/masturbation/
  masturbating, 潮吹き←squirting/female ejaculation, 絶頂←orgasm/
  female orgasm, 強制絶頂←forced orgasm, クリ責め←clit
  stimulation, 乳首責め←nipple stimulation, ロリ←loli, メスガキ←
  mesugaki, エルフ←elf, メイド←maid, ギャル←gyaru, ふたなり←
  futanari, 百合←yuri, 巫女←miko, 魔女←witch, 吸血鬼←vampire,
  サキュバス←succubus, 姉妹←sister, 熟女←milf, 人妻←wife,
  ショタ←shota, 猫耳娘←catgirl, 悪魔娘←demon girl, 魔法少女←
  magical girl, シスター←nun, ナース←nurse, 先生←teacher/sensei,
  近親相姦←incest, 寝取られ←netorare/NTR, JK←jk, 女子大生←JD,
  ティーン←teen, 素人←amateur, ライブチャット←livechat,
  盗撮←voyeur, 覗き←voyeurism, 逆さ撮り←upskirt, 流出←leaked,
  マッサージ←massage, フェラ←blowjob, アナル←anal, 手コキ←
  handjob, パイズリ←paizuri, キス←kissing, 女性1人←sole female,
  男性1人←sole male, 乱交←group, デジタル←digital, フルカラー←
  full color, アンソロジー←anthology, 合同誌←goudoushi, 単行本←
  tankoubon, 同人誌←doujinshi, モザイク修正←mosaic censorship,
  無修正←uncensored, 獣耳←kemonomimi, 可愛い←かわいい, 自撮り←
  自撮, plus body/clothing/format variants in tags.ts.
- Counts (sandbox, work pages): fetched-metadata distinct tags
  2D 663→645, 3D 581→550 (most English tags rename to Japanese
  without a pre-existing Japanese twin, so distinct count moves
  less than the display does). Axis sub-tags before→after:
  d2-body 巨乳 big breasts81+巨乳7→108, ストッキング50, バニー
  35+bunny15→バニーガール53, 水着30+swimsuit18→46, 眼鏡3+glasses
  34→36, パンツ9+ぱんつ1+panties5→15; d2-preg 中出し nakadashi69+
  中出し20→88, 断面図 x-ray42+断面図1→43, 孕み impregnation27+
  孕4→30, 妊娠 pregnan11+妊娠4→16, 子宮12+womb1→16; d2-control
  拘束 bondage31+拘束3→34, 触手18+tentacle15→33, 首輪 collar35→
  31 (word-unit matching drops collarbone-style false hits), 洗脳 mind control15+洗脳1→16, 強制10+forced2→
  12; d2-reaction アヘ顔 ahegao63+アヘ顔2→65, オナニー
  masturbation16+オナニー10→26, 潮吹き3+squirting等→24;
  d2-attr ロリ loli71+ロリ9→78, メスガキ45+mesugaki30→71;
  d3-reaction オナニー310+自慰104+masturbation12→374 (one tag);
  d3-voyeur 盗撮57+voyeur168→213, 隠し撮り163 stays separate.
  Axis totals moved because English-only items now classify:
  2D body313→329/preg198→204/control186→210/reaction122→140/
  attr346→469; 3D reaction414→419/body436→469/attr444→486/
  voyeur272→274. No new external source.
