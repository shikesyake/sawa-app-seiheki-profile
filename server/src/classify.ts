// Classification engine: dimension (2次元 / 3次元 / その他) + three taste axes.
// Every decision carries a human-readable basis so the UI can show *why*.

export type Dimension = "2d" | "3d" | "other";
export type Axis = "body" | "preg" | "control";

export const AXIS_LABELS: Record<Axis, string> = {
  body: "部位・衣装",
  preg: "孕み・排卵",
  control: "拘束・強制・催眠",
};

export interface Classification {
  dimension: Dimension;
  dimensionBasis: string;
  axes: Axis[];
  axisHits: Partial<Record<Axis, string[]>>;
}

// --- axis keyword dictionaries (title + path) ---
const AXIS_KEYWORDS: Record<Axis, string[]> = {
  body: [
    "巨乳", "爆乳", "おっぱい", "オッパイ", "乳首", "ぱんつ", "パンツ", "おへそ", "腋", "脇",
    "ふともも", "太もも", "裸足", "黒スト", "ストッキング", "バニー", "水着", "ビキニ",
    "制服", "セーラー服", "メイド", "ギャル", "お尻", "尻神様", "谷間", "陰毛", "褐色",
    "着衣", "透け", "下着", "ランジェリー", "コスプレ", "ニーソ", "タイツ", "絶対領域",
    "bunny", "bikini", "swimsuit", "maid", "stockings", "panties", "thigh",
  ],
  preg: [
    "排卵", "妊娠", "孕", "子宮", "受胎", "中出し", "断面図", "妊婦", "出産", "産卵",
    "苗床", "着床", "子作り", "危険日", "母乳", "授乳", "卵子", "精液", "射精",
    "pregnan", "creampie", "ovulation", "womb", "breeding",
  ],
  control: [
    "催眠", "拘束", "触手", "強制", "クリ責め", "乳首責め", "潮吹き", "調教", "堕ち",
    "敗北", "屈服", "常識改変", "洗脳", "時間停止", "憑依", "わからせ", "命令", "操り", "操る", "操られ",
    "凌辱", "睡姦", "睡眠姦", "盗撮", "隠し撮り", "痴漢", "レ●プ", "レイプ", "絶頂",
    "アクメ", "オホ声", "機械姦", "感覚遮断", "アヘ", "hypnosis", "tentacle", "bondage",
    "mind control", "forced",
  ],
};

export function classifyAxes(text: string): { axes: Axis[]; axisHits: Partial<Record<Axis, string[]>> } {
  const lower = text.toLowerCase();
  const axes: Axis[] = [];
  const axisHits: Partial<Record<Axis, string[]>> = {};
  (Object.keys(AXIS_KEYWORDS) as Axis[]).forEach((axis) => {
    const hits = AXIS_KEYWORDS[axis].filter((kw) =>
      /[a-z]/.test(kw) ? lower.includes(kw) : text.includes(kw),
    );
    if (hits.length) {
      axes.push(axis);
      axisHits[axis] = hits.slice(0, 6);
    }
  });
  return { axes, axisHits };
}

// --- domain rule tables for bookmarks ---
const DOMAIN_2D = [
  "hitomi.la", "kemono.cr", "pawchive.pw",
  "pixiv.net", "dic.pixiv.net", "e-hentai.org", "exhentai.org", "rule34.xxx",
  "ginmoe.com", "ero-labs.com", "seaart.ai", "sp.seiga.nicovideo.jp",
  "nhentai.net", "dlsite.com", "fantia.jp", "ci-en.net", "gelbooru.com",
  "danbooru.donmai.us", "sankakucomplex.com", "nozomi.la", "luscious.net",
];
const DOMAIN_3D = [
  "85po.net", "javclip.com", "javclip.net", "pornhub.com", "tokyomotion.net",
  "jpvy.org", "avple.tv", "twihub.net", "monsnode.com", "nyaa.porn78.info",
  "avcole.com", "po-kaki-to.com", "xvideos.com", "123av.com", "hinban.com",
  "avjb.com", "lltd23.cfd", "newmofu.doorblog.jp", "asioka.net",
  "hardjapan.net", "dogjav.com", "video.fc2.com", "adult.contents.fc2.com",
  "myfans.jp", "tukiichifuzoku.jp", "sirouto-siritai.com", "xnxx.com",
  "xhamster.com", "spankbang.com", "javlibrary.com", "missav.com",
];
// Hosts that carry both: fall through to title keywords.
const DOMAIN_MIXED = [
  "bunkr.cr", "x.com", "twitter.com", "youtube.com", "mypikpak.com",
  "nyaa.si", "kenfiles.com", "gofile.io", "imgur.com", "livedoor.blogimg.jp",
  "cdn.discordapp.com", "pionc0.net", "ani-chat.net", "i0.wp.com",
  "pbs.twimg.com", "yohpic.com", "huggingface.co", "nicovideo.jp",
  "hiku-hiku.net", "kimootoko.net", "nijifan.net", "eroangle.club",
];

// --- adult-relevance filter for bookmarks ---
// Only adult-related bookmarks enter the app. Adult domains pass outright;
// file hosts used as the collection's storage (Bunkr / PikPak) pass as
// collection hosts; everything else needs an adult keyword in the title.
const DOMAIN_ADULT_HOSTS = ["bunkr.cr", "mypikpak.com", "eroangle.club", "hiku-hiku.net"];

const ADULT_KEYWORDS = [
  "エロ", "えっち", "エッチ", "アダルト", "R-18", "R18", "NSFW", "セックス",
  "オナニー", "フェラ", "アナル", "中出し", "巨乳", "爆乳", "おっぱい", "乳首",
  "パイズリ", "潮吹き", "まんこ", "おまこ", "ちんこ", "勃起", "射精", "精液",
  "同人誌", "成年コミック", "FC2", "無修正", "ハメ撮り", "人妻", "熟女",
  "バニーガール", "ぱんつ", "ランジェリー", "催眠", "触手", "拘束", "調教",
  "排卵", "妊娠", "子宮", "孕", "ASMR", "心音", "添い寝", "グラビア", "写真集",
  "盗撮", "痴漢", "レイプ", "凌辱", "ふたなり", "サキュバス", "絶頂", "アクメ",
  "porn", "hentai", "nude", "naked", "boobs", "creampie", "milf", "jav",
  "uncensored", "erotic", "sex",
];

export type AdultVerdict =
  | { adult: true; reason: "adult-domain" | "collection-host" | "keyword" }
  | { adult: false; reason: "general-domain" | "no-signal" };

export function judgeAdultBookmark(title: string, url: string): AdultVerdict {
  const domain = domainOf(url);
  if (matchesDomain(domain, DOMAIN_2D) || matchesDomain(domain, DOMAIN_3D)) {
    return { adult: true, reason: "adult-domain" };
  }
  if (matchesDomain(domain, DOMAIN_ADULT_HOSTS)) {
    return { adult: true, reason: "collection-host" };
  }
  const lower = title.toLowerCase();
  const hit = ADULT_KEYWORDS.some((kw) =>
    /[a-z]/i.test(kw)
      ? new RegExp(`\\b${kw.toLowerCase()}\\b`).test(lower)
      : title.includes(kw),
  );
  if (hit) return { adult: true, reason: "keyword" };
  // Known-general destinations vs. mixed hosts we simply cannot tell from.
  return matchesDomain(domain, DOMAIN_MIXED)
    ? { adult: false, reason: "no-signal" }
    : { adult: false, reason: "general-domain" };
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function matchesDomain(domain: string, list: string[]): boolean {
  return list.some((d) => domain === d || domain.endsWith(`.${d}`));
}

// --- title keyword signals for mixed hosts ---
const SIGNALS_2D: [RegExp, string, number][] = [
  [/同人誌|同人ゲーム|成年コミック/, "同人誌表記", 3],
  [/\(C\d{2,3}\)/, "即売会コード(Cxx)", 3],
  [/RJ\d{5,}/, "RJコード", 3],
  [/pixiv|fanbox/i, "pixiv/FANBOX", 3],
  [/イラスト|CG集|画集/, "イラスト/CG", 2],
  [/ブルー?アーカイブ|ブルアカ|原神|東方|FGO|VTuber|ホロライブ|にじさんじ|ウマ娘|アークナイツ|スターレイル|ゼンゼロ|アズールレーン|艦これ|VOICEROID|琴葉|結月ゆかり/i, "二次創作ジャンル名", 2],
  [/エルフ|サキュバス|魔女|巫女|吸血鬼|触手/, "ファンタジー属性", 2],
  [/\.zip|\.rar|漢化|DL版/i, "アーカイブ表記", 1],
  [/アニメ|マンガ|漫画|插画|同人/, "アニメ/漫画表記", 1],
  [/催眠|常識改変|洗脳/, "催眠・改変系", 1],
  [/百合|ふたなり|女の子/, "二次元ジャンル表記", 1],
];
const SIGNALS_3D: [RegExp, string, number][] = [
  [/FC2[- ]?PPV/i, "FC2-PPV", 3],
  [/\b[A-Z]{2,6}-\d{2,4}\b/, "品番形式", 2],
  [/素人|ハメ撮り|個人撮影|自撮り|裏垢/, "素人・個人撮影表記", 2],
  [/グラビア|写真集|コスプレイヤー|AV女優|無修正/, "実写表記", 2],
  [/盗撮|隠し撮り|痴漢|ipcam|voyeur/i, "盗撮系表記", 2],
  [/人妻|熟女|女子大生|JD|OL|JK|ギャル/, "実在属性表記", 1],
  [/tiktoker|ティックトッカー|インフルエンサー/i, "SNS実在人物", 1],
  [/写真|撮影会|内衣|自摄|合集|Pics|Clips/i, "写真集表記", 2],
  [/\d+\s?P\b|【\d+枚】/, "枚数表記", 1],
  [/コスプレ|coser/i, "コスプレ表記", 1],
  [/\.mp4|\.mov/i, "動画ファイル表記", 1],
];

export function classifyBookmark(title: string, url: string): Classification {
  const domain = domainOf(url);
  const { axes, axisHits } = classifyAxes(title);
  if (matchesDomain(domain, DOMAIN_2D)) {
    return { dimension: "2d", dimensionBasis: `ドメイン ${domain}（2次元サイト）`, axes, axisHits };
  }
  if (matchesDomain(domain, DOMAIN_3D)) {
    return { dimension: "3d", dimensionBasis: `ドメイン ${domain}（実写・動画サイト）`, axes, axisHits };
  }
  const mixed = matchesDomain(domain, DOMAIN_MIXED);
  let score2 = 0;
  let score3 = 0;
  const hits2: string[] = [];
  const hits3: string[] = [];
  for (const [re, label, w] of SIGNALS_2D) if (re.test(title)) { score2 += w; hits2.push(label); }
  for (const [re, label, w] of SIGNALS_3D) if (re.test(title)) { score3 += w; hits3.push(label); }
  const hostNote = mixed ? `混在ホスト ${domain}` : `ドメイン ${domain || "不明"}`;
  if (score2 > score3 && score2 >= 1) {
    return { dimension: "2d", dimensionBasis: `${hostNote}＋タイトル信号「${hits2.join("」「")}」`, axes, axisHits };
  }
  if (score3 > score2 && score3 >= 1) {
    return { dimension: "3d", dimensionBasis: `${hostNote}＋タイトル信号「${hits3.join("」「")}」`, axes, axisHits };
  }
  return {
    dimension: "other",
    dimensionBasis: mixed
      ? `${hostNote}、タイトルから判定できず`
      : `${hostNote}、判定ルールなし`,
    axes,
    axisHits,
  };
}

export function classifyBookshelf(title: string, path: string): Classification {
  const { axes, axisHits } = classifyAxes(`${path}/${title}`);
  return {
    dimension: "2d",
    dimensionBasis: `本棚アーカイブ（${path || "ルート"}）`,
    axes,
    axisHits,
  };
}

export function classifyPixivTag(tag: string): Classification {
  const { axes, axisHits } = classifyAxes(tag);
  return { dimension: "2d", dimensionBasis: "pixivブックマークのタグ集計", axes, axisHits };
}
