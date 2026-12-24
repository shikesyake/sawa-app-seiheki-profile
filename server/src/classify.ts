// Classification engine: dimension (2次元 / 3次元 / その他) + taste axes
// redesigned 2026-12-24 from the actual tag/title distribution of each
// dimension (pixiv tag frequencies, fetched work/video page metadata
// tags, bookmark titles, bookshelf paths) instead of three assumed
// axes. 2D and 3D have separate axis sets; nothing is force-shared.
//   2D distribution: pixiv おっぱい344/巨乳272/拘束186/触手169/中出し246/
//     クリ責め108/乳首責め85/潮吹き67/断面図62; hitomi metadata big
//     breasts74/loli70/nakadashi69/ahegao63/blowjob61/stockings50/
//     x-ray38/bondage29/impregnation25; titles 催眠51/排卵51/姉47/
//     メスガキ45/ギャル37/エルフ30/サキュバス29.
//   3D distribution: titles オナニー236/隠し撮り172(jpvy定型含む)/妹157/
//     JK139/自撮り106/配信82/巨乳75/盗撮58/素人53/自慰52/個人撮影42/
//     素人41/診察22/羞恥21/検診19/ライブチャット18/マッサージ16/オホ声9.
// Generic acts (blowjob/anal/group/フェラ/アナル等) and composition
// (sole female/male) are deliberately not axes: they are everywhere
// and say nothing about taste. Reaction words （クリ責め・クリオナ・
// オホ声・絶頂） and voyeurism （盗撮・覗き） never imply control; the
// control axes require an actual binding / will-overriding element.
// "other" items get no axis: dimension unknown means axis unknown.
// Legacy axis ids (body/preg/reaction/voyeur/control) remain valid
// only so pre-redesign manual overrides keep displaying as saved.

import { canonicalTag } from "./tags";

export type Dimension = "2d" | "3d" | "other";
export type Axis =
  | "d2-body" | "d2-preg" | "d2-control" | "d2-reaction" | "d2-attr"
  | "d3-reaction" | "d3-body" | "d3-amateur" | "d3-voyeur" | "d3-attr"
  | "d3-scenario" | "d3-control"
  | "body" | "preg" | "reaction" | "voyeur" | "control";

export const AXES_BY_DIMENSION: Record<Dimension, Axis[]> = {
  "2d": ["d2-body", "d2-preg", "d2-control", "d2-reaction", "d2-attr"],
  "3d": ["d3-reaction", "d3-body", "d3-amateur", "d3-voyeur", "d3-attr", "d3-scenario", "d3-control"],
  other: [],
};

export const AXIS_LABELS: Record<Axis, string> = {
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

export interface Classification {
  dimension: Dimension;
  dimensionBasis: string;
  axes: Axis[];
  axisHits: Partial<Record<Axis, string[]>>;
}

// --- axis keyword dictionaries (title + path + metadata tags) ---
// English entries match fetched metadata tags (hitomi etc.).
const AXIS_KEYWORDS: Partial<Record<Axis, string[]>> = {
  "d2-body": [
    "巨乳", "爆乳", "おっぱい", "オッパイ", "乳首", "ポロリ", "ぱんつ", "パンツ", "おへそ", "腋", "脇",
    "ふともも", "太もも", "裸足", "黒スト", "ストッキング", "バニー", "水着", "ビキニ",
    "制服", "セーラー服", "お尻", "尻神様", "谷間", "陰毛", "褐色", "着衣", "透け",
    "下着", "ランジェリー", "コスプレ", "ニーソ", "タイツ", "絶対領域", "眼鏡", "メガネ",
    "ツインテール", "ポニーテール", "バニーガール", "スクール水着",
    "貧乳", "デカ乳首", "陥没乳首", "デカ尻", "ほくろ",
    "big breasts", "large breasts", "huge breasts", "small breasts", "stockings",
    "pantyhose", "hairy", "dark skin", "glasses", "schoolgirl uniform", "twintails",
    "ponytail", "bunny", "bunny girl", "bunny girls", "bikini", "bikinis",
    "swimsuit", "swimsuits", "school swimsuit",
    "panties", "thigh", "thighs", "thighhighs", "thigh high boots", "nipples",
    "big nipples", "inverted nipples", "navel", "cleavage", "ass", "big ass",
    "barefoot", "cosplay", "lingerie", "beauty mark",
  ],
  "d2-preg": [
    "排卵", "妊娠", "孕", "子宮", "受胎", "中出し", "断面図", "妊婦", "出産", "産卵",
    "苗床", "着床", "子作り", "危険日", "母乳", "授乳", "卵子", "種付け",
    "腹ボコ", "孕み", "経膣出産",
    "nakadashi", "impregnation", "x-ray", "cross-section", "stomach deformation",
    "pregnant", "pregnancy", "creampie", "ovulation", "womb", "uterus", "breeding",
    "lactation", "breast feeding", "vaginal birth",
  ],
  "d2-control": [
    "催眠", "拘束", "触手", "強制", "調教", "常識改変", "洗脳", "時間停止", "憑依",
    "わからせ", "操り", "操る", "操られ", "凌辱", "睡姦", "睡眠姦", "機械姦", "感覚遮断",
    "首輪", "レイプ", "目隠し", "奴隷", "女王様", "縛り",
    "bondage", "bound", "restrained", "collar", "collars", "hypnosis", "tentacle",
    "tentacles",
    "mind control", "forced", "rape", "blindfold", "time stop", "slave", "femdom",
    "shibari",
  ],
  "d2-reaction": [
    "クリ責め", "乳首責め", "オナニー", "自慰", "オホ声", "潮吹き", "絶頂", "アクメ",
    "アヘ顔", "アヘ声", "強制絶頂",
    "ahegao", "masturbation", "masturbating", "squirting", "female ejaculation",
    "orgasm", "female orgasm", "forced orgasm", "clit stimulation",
    "nipple stimulation",
  ],
  "d2-attr": [
    "メスガキ", "ギャル", "エルフ", "サキュバス", "巫女", "吸血鬼", "魔女", "メイド",
    "姉", "妹", "姉妹", "ロリ", "ふたなり", "百合", "熟女", "ショタ", "猫耳娘",
    "悪魔娘", "魔法少女", "ナース", "シスター", "先生", "近親相姦", "寝取られ",
    "mesugaki", "loli", "elf", "elves", "maid", "maids", "gyaru", "futanari",
    "yuri", "miko",
    "witch", "vampire", "succubus", "sister", "milf", "shota", "catgirl",
    "demon girl", "magical girl", "nurse", "nun", "teacher", "incest",
    "netorare", "ntr",
  ],
  "d3-reaction": [
    "オナニー", "クリオナ", "自慰", "ガチおな", "本気オナ", "オナ動画", "オホ声",
    "潮吹き", "絶頂", "アクメ", "アヘ顔", "本気汁", "マン汁", "ひくつ", "痙攣",
    "masturbation", "masturbating", "squirting", "female ejaculation", "orgasm",
    "female orgasm", "ahegao",
  ],
  "d3-body": [
    "巨乳", "爆乳", "おっぱい", "乳首", "ポロリ", "パイパン", "ピンク", "全裸", "ヌード",
    "制服", "コスプレ", "水着", "下着", "タイツ", "眼鏡", "メガネ", "お尻", "デカ尻",
    "パンツ", "ストッキング", "褐色", "ツインテール", "ランジェリー",
    "big breasts", "large breasts", "huge breasts", "boobs", "tits", "nipples",
    "nude", "cosplay", "swimsuit", "swimsuits", "lingerie", "glasses", "ass",
    "big ass",
    "panties", "stockings", "schoolgirl uniform", "dark skin", "twintails",
  ],
  "d3-amateur": [
    "素人", "個人撮影", "自撮り", "裏垢", "ハメ撮り", "配信", "ライブチャット",
    "amateur", "livechat", "live chat",
  ],
  "d3-voyeur": [
    "盗撮", "隠し撮り", "覗き", "のぞき", "逆さ撮り", "流出",
    "voyeur", "voyeurism", "upskirt", "leaked",
  ],
  "d3-attr": [
    "妹", "姉妹", "JK", "女子大生", "JD", "OL", "姉", "ギャル", "人妻", "熟女",
    "ロリ", "メイド", "ティーン",
    "wife", "milf", "maid", "gyaru", "loli", "sister", "teen",
  ],
  "d3-scenario": [
    "診察", "検診", "羞恥", "マッサージ", "massage",
  ],
  "d3-control": [
    "催眠", "拘束", "強制", "調教", "常識改変", "洗脳", "凌辱", "睡姦", "睡眠姦",
    "痴漢", "レ●プ", "レイプ", "機械姦", "感覚遮断",
    "hypnosis", "bondage", "bound", "restrained", "mind control", "forced", "rape",
  ],
};

// Occurrence spans of one keyword. ASCII keywords match as a word
// unit only (never inside another alphanumeric string: "loli" must
// not hit "hololive", "thigh" must not hit "thighhighs", "elf" must
// not hit "self"); Japanese keywords match as substrings.
function keywordSpans(kw: string, text: string, lower: string): [number, number][] {
  const spans: [number, number][] = [];
  if (/^[\x00-\x7F]+$/.test(kw)) {
    const escaped = kw.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "g");
    for (const m of lower.matchAll(re)) {
      spans.push([m.index, m.index + m[0].length]);
    }
    return spans;
  }
  let at = text.indexOf(kw);
  while (at >= 0) {
    spans.push([at, at + kw.length]);
    at = text.indexOf(kw, at + 1);
  }
  return spans;
}

export function classifyAxes(
  text: string,
  dimension: Dimension,
): { axes: Axis[]; axisHits: Partial<Record<Axis, string[]>> } {
  const lower = text.toLowerCase();
  const axes: Axis[] = [];
  const axisHits: Partial<Record<Axis, string[]>> = {};
  for (const axis of AXES_BY_DIMENSION[dimension]) {
    const matched = (AXIS_KEYWORDS[axis] ?? [])
      .map((kw) => ({ kw, spans: keywordSpans(kw, text, lower) }))
      .filter((m) => m.spans.length);
    // A keyword whose every occurrence sits inside a longer matched
    // keyword of the same axis is not a separate hit （姉妹 is not
    // 姉＋妹, スクール水着 is not also 水着, thigh high boots is not
    // 太もも); a separate occurrence elsewhere still counts.
    const hits = matched.filter((m) =>
      m.spans.some(([start, end]) =>
        !matched.some((other) =>
          other.kw !== m.kw &&
          other.spans.some(([os, oe]) => os <= start && end <= oe && oe - os > end - start),
        ),
      ),
    );
    if (hits.length) {
      axes.push(axis);
      // Reason chips are canonical tags: 巨乳 and big breasts on the
      // same item are one hit, shown as 巨乳. No cap: sub-tag counts
      // and filtering must see every hit (the card display folds).
      axisHits[axis] = [...new Set(hits.map((m) => canonicalTag(m.kw)))];
    }
  }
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
  if (matchesDomain(domain, DOMAIN_2D)) {
    return { dimension: "2d", dimensionBasis: `ドメイン ${domain}（2次元サイト）`, ...classifyAxes(title, "2d") };
  }
  if (matchesDomain(domain, DOMAIN_3D)) {
    return { dimension: "3d", dimensionBasis: `ドメイン ${domain}（実写・動画サイト）`, ...classifyAxes(title, "3d") };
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
    return { dimension: "2d", dimensionBasis: `${hostNote}＋タイトル信号「${hits2.join("」「")}」`, ...classifyAxes(title, "2d") };
  }
  if (score3 > score2 && score3 >= 1) {
    return { dimension: "3d", dimensionBasis: `${hostNote}＋タイトル信号「${hits3.join("」「")}」`, ...classifyAxes(title, "3d") };
  }
  return {
    dimension: "other",
    dimensionBasis: mixed
      ? `${hostNote}、タイトルから判定できず`
      : `${hostNote}、判定ルールなし`,
    axes: [],
    axisHits: {},
  };
}

export function classifyBookshelf(title: string, path: string): Classification {
  const { axes, axisHits } = classifyAxes(`${path}/${title}`, "2d");
  return {
    dimension: "2d",
    dimensionBasis: `本棚アーカイブ（${path || "ルート"}）`,
    axes,
    axisHits,
  };
}

export function classifyPixivTag(tag: string): Classification {
  const { axes, axisHits } = classifyAxes(tag, "2d");
  return { dimension: "2d", dimensionBasis: "pixivブックマークのタグ集計", axes, axisHits };
}
