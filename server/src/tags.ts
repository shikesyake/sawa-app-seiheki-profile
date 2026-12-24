// Canonical tag dictionary (2026-12-24): the same meaning written as a
// Japanese tag, an English metadata tag (hitomi / e-hentai / generic
// page keywords), or a spelling variant is one tag, displayed under
// its Japanese name. Raw metadata tags stay stored as fetched; every
// display, count, filter and search canonicalizes through here, and
// counts dedupe per item so an item carrying both spellings counts
// once. Only unambiguous equivalences are merged — near neighbours
// keep separate tags （おっぱい vs 巨乳, 隠し撮り vs 盗撮, セーラー服 vs
// 制服, 姉 vs 妹; "sister" is 姉妹， neither one alone).

export const TAG_GROUPS: Record<string, string[]> = {
  // --- body / clothing ---
  "巨乳": ["big breasts", "large breasts"],
  "爆乳": ["huge breasts"],
  "貧乳": ["small breasts"],
  "おっぱい": ["オッパイ", "boobs", "tits"],
  "胸": ["breasts"],
  "乳首": ["nipples", "nipple"],
  "デカ乳首": ["big nipples"],
  "陥没乳首": ["inverted nipples"],
  "デカ乳輪": ["big areolae"],
  "乳輪": ["areolae"],
  "谷間": ["cleavage"],
  "おへそ": ["navel"],
  "腋": ["脇", "armpit", "armpits"],
  "腋毛": ["hairy armpits"],
  "太もも": ["ふともも", "thigh", "thighs"],
  "お尻": ["ass"],
  "デカ尻": ["big ass"],
  "陰毛": ["hairy", "pubic hair", "female pubic hair"],
  "褐色": ["dark skin"],
  "眼鏡": ["メガネ", "glasses"],
  "ツインテール": ["twintails"],
  "ポニーテール": ["ponytail"],
  "ストッキング": ["stockings", "stocking"],
  "タイツ": ["pantyhose"],
  "ニーソ": ["thighhighs", "thigh highs"],
  "サイハイブーツ": ["thigh high boots", "thigh boots"],
  "バニーガール": ["バニー", "bunny", "bunny girl", "bunny girls"],
  "水着": ["swimsuit", "swimsuits"],
  "スクール水着": ["school swimsuit"],
  "ビキニ": ["bikini", "bikinis"],
  "制服": ["schoolgirl uniform", "schoolgirl uniforms"],
  "男子制服": ["schoolboy uniform"],
  "パンツ": ["ぱんつ", "panties", "panty"],
  "ランジェリー": ["lingerie"],
  "コスプレ": ["cosplay", "cosplaying"],
  "裸足": ["barefoot"],
  "ヌード": ["nude"],
  "ほくろ": ["beauty mark"],
  "目隠し": ["blindfold"],
  "手袋": ["gloves"],
  "角": ["horns"],
  "尻尾": ["tail"],
  "レオタード": ["leotard"],
  "日焼け跡": ["tanlines"],
  "ピアス": ["piercing"],
  "汗": ["sweating", "sweat"],
  "ブルマ": ["bloomers"],
  "ガーターベルト": ["garter belt"],
  "着物": ["kimono"],
  "花嫁": ["bride"],
  "網タイツ": ["fishnets"],
  "黒髪": ["black hair"],
  "長髪": ["long hair", "very long hair"],
  "短髪": ["short hair"],
  "そばかす": ["freckles"],
  "マスク": ["mouth mask"],
  "筋肉": ["muscle"],
  "デカクリ": ["big clit"],
  "まんこ": ["マンコ", "おまんこ", "オマンコ", "pussy"],
  "巨根": ["big penis", "huge penis"],
  // --- pregnancy / internal ---
  "中出し": ["中出", "nakadashi", "creampie"],
  "妊娠": ["pregnant", "pregnancy", "pregnan"],
  "孕み": ["孕", "impregnation"],
  "排卵": ["ovulation"],
  "子宮": ["womb", "uterus"],
  "断面図": ["x-ray", "cross-section"],
  "腹ボコ": ["stomach deformation"],
  "種付け": ["breeding"],
  "母乳": ["lactation"],
  "授乳": ["breast feeding", "breastfeeding"],
  "経膣出産": ["vaginal birth"],
  "卵": ["eggs"],
  // --- control ---
  "拘束": ["bondage", "bound", "restrained"],
  "催眠": ["hypnosis"],
  "触手": ["tentacle", "tentacles"],
  "強制": ["forced"],
  "強制露出": ["forced exposure"],
  "首輪": ["collar", "collars"],
  "リード": ["leash"],
  "洗脳": ["mind control"],
  "レイプ": ["rape"],
  "痴漢": ["chikan"],
  "時間停止": ["time stop"],
  "操り": ["操る", "操られ"],
  "奴隷": ["slave"],
  "屈辱": ["humiliation"],
  "拷問": ["torture"],
  "女王様": ["femdom"],
  "縛り": ["shibari"],
  "鎖": ["chain", "chained"],
  "感覚共有": ["shared senses"],
  "身体改造": ["body modification"],
  // --- reaction ---
  "アヘ顔": ["ahegao"],
  "オナニー": ["自慰", "オナニ", "オナ", "masturbation", "masturbating"],
  "潮吹き": ["潮吹", "squirting", "female ejaculation"],
  "絶頂": ["orgasm", "female orgasm"],
  "連続絶頂": ["multiple orgasms"],
  "強制絶頂": ["forced orgasm"],
  "クリ責め": ["clit stimulation"],
  "乳首責め": ["nipple stimulation"],
  // --- attributes / relations ---
  "ロリ": ["loli"],
  "メスガキ": ["mesugaki"],
  "エルフ": ["elf", "elves"],
  "メイド": ["maid", "maids"],
  "ギャル": ["gyaru"],
  "ふたなり": ["futanari"],
  "百合": ["yuri"],
  "巫女": ["miko"],
  "魔女": ["witch"],
  "吸血鬼": ["vampire"],
  "サキュバス": ["succubus"],
  "姉妹": ["sister"],
  "熟女": ["milf"],
  "人妻": ["wife"],
  "ショタ": ["shota"],
  "猫耳娘": ["catgirl"],
  "狐娘": ["fox girl"],
  "狼娘": ["wolf girl"],
  "悪魔娘": ["demon girl"],
  "魔法少女": ["magical girl"],
  "シスター": ["nun"],
  "ナース": ["nurse"],
  "先生": ["teacher", "sensei"],
  "近親相姦": ["incest"],
  "寝取られ": ["netorare", "NTR"],
  "JK": ["jk"],
  "女子大生": ["JD", "jd"],
  "OL": ["ol"],
  "ティーン": ["teen"],
  "日本人": ["japanese"],
  "VTuber": ["vtuber", "virtual youtuber"],
  // --- 3D-side ---
  "素人": ["amateur"],
  "ライブチャット": ["livechat", "live chat"],
  "盗撮": ["voyeur"],
  "覗き": ["のぞき", "voyeurism"],
  "逆さ撮り": ["upskirt"],
  "流出": ["leaked"],
  "マッサージ": ["massage"],
  // --- acts / composition / format (metadata tags, not axes) ---
  "フェラ": ["blowjob"],
  "イラマ": ["deepthroat"],
  "アナル": ["anal"],
  "アナルセックス": ["anal intercourse"],
  "手コキ": ["handjob"],
  "パイズリ": ["paizuri"],
  "キス": ["kissing"],
  "指入れ": ["fingering"],
  "二穴挿入": ["double penetration"],
  "クンニ": ["cunnilingus"],
  "ぶっかけ": ["bukkake"],
  "大人のおもちゃ": ["sex toys", "sex toy"],
  "露出": ["exhibitionism"],
  "処女喪失": ["defloration"],
  "コンドーム": ["condom"],
  "女性1人": ["sole female"],
  "男性1人": ["sole male"],
  "ふたなり1人": ["sole dickgirl"],
  "乱交": ["group"],
  "女女男3P": ["ffm threesome"],
  "男女男3P": ["mmf threesome"],
  "ハーレム": ["harem"],
  "デジタル": ["digital"],
  "フルカラー": ["full color"],
  "アンソロジー": ["anthology"],
  "合同誌": ["goudoushi"],
  "単行本": ["tankoubon"],
  "総集編": ["soushuuhen"],
  "同人誌": ["doujinshi"],
  "モザイク修正": ["mosaic censorship", "mosaic censoring"],
  "無修正": ["uncensored"],
  "修正あり": ["censored"],
  "獣耳": ["kemonomimi"],
  "特殊瞳": ["unusual pupils"],
  "可愛い": ["かわいい"],
  "自撮り": ["自撮"],
};

function normKey(tag: string): string {
  return tag
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

const CANONICAL_BY_KEY = new Map<string, string>();
for (const [canonical, aliases] of Object.entries(TAG_GROUPS)) {
  CANONICAL_BY_KEY.set(normKey(canonical), canonical);
  for (const alias of aliases) CANONICAL_BY_KEY.set(normKey(alias), canonical);
}

/** Japanese canonical form of a tag; unknown tags pass through trimmed. */
export function canonicalTag(tag: string): string {
  return CANONICAL_BY_KEY.get(normKey(tag)) ?? tag.trim();
}

/** Canonicalize a tag list, deduping per item (both spellings = one). */
export function canonicalTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const canonical = canonicalTag(tag);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
  }
  return out;
}

/** True when the text is exactly a known canonical tag or alias. */
export function isKnownTag(text: string): boolean {
  return CANONICAL_BY_KEY.has(normKey(text));
}

/** Canonical name plus alias spellings, for search expansion.
 *  Truncated exact-tag variants （オナ / オナニ) canonicalize as tags
 *  but are not title-search terms: as substrings they would also hit
 *  クリオナ / オナホ, which are different tags. */
export function tagAliases(text: string): string[] {
  const canonical = canonicalTag(text);
  const aliases = TAG_GROUPS[canonical];
  if (!aliases) return [text.trim()];
  return [canonical, ...aliases.filter((a) => a !== "オナ" && a !== "オナニ")];
}
