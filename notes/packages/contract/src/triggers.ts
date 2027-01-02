/**
 * 「いつ:: [[タスク]]の「状態」が「完了」になったら」の読み取り。ノートに起きたことで働くエージェントに使う。
 * 画面とサーバーが同じ読み方をするので、承認する人が見たとおりのときに動く。
 */

export type NoteTrigger =
  /** 人が型を付けた。 */
  | { event: 'added'; type: string }
  /** 人が、本文か欄を書き換えた。 */
  | { event: 'edited'; type: string }
  /** 人が、欄の値を変えた。 */
  | { event: 'changed'; type: string; property: string }
  /** 人が、空の欄に値を入れた。 */
  | { event: 'filled'; type: string; property: string }
  /** 人が、欄をこの値にした。 */
  | { event: 'became'; type: string; property: string; value: string };

const TYPE = String.raw`(?:\[\[(?<link>[^[\]]+)\]\]|「(?<name>[^「」[\]]+)」)\s*`;
const WHEN = '(?:ら|とき|時)(?:に|は)?。?';

const ADDED = new RegExp(
  `^${TYPE}` +
    String.raw`(?:(?:の|に)\s*(?:新しい)?\s*(?:ノート|ページ)|の?型の(?:ノート|ページ)|に)?[がを]?\s*` +
    `(?:追加された|追加した|作成された|作成した|作られた|作った|できた|増えた)${WHEN}$`,
  'u',
);
const EDITED = new RegExp(
  `^${TYPE}` +
    String.raw`(?:の\s*(?:ノート|ページ|本文|内容|中身)|の?型の(?:ノート|ページ))?[がを]\s*` +
    `(?:書き換えられた|書き換わった|書き換えた|編集された|編集した|更新された|更新した|変更された|変更した|変わった|変えた)${WHEN}$`,
  'u',
);
const PROPERTY = new RegExp(
  `^${TYPE}` +
    String.raw`(?:の?型)?(?:の(?:ノート|ページ))?の\s*(?:「(?<quoted>[^「」]+)」|(?<bare>[^「」[\]]+?))\s*(?:の値)?[がを]\s*` +
    `(?:(?<changed>変わった|変えた|変更された|変更した)` +
    '|(?<filled>入った|入れた|入力された|入力した|埋まった|埋めた)' +
    String.raw`|(?:「(?<value>[^「」]+)」|\[\[(?<note>[^[\]]+)\]\]|(?<word>[^「」[\]]+?))\s*に\s*(?:なった|した|変わった|変えた))${WHEN}$`,
  'u',
);
/** かっこなしで書かれたら、プロパティのことかがわからない言葉。 */
const NOT_PROPERTY = /^(?:型|種類|タイトル|題名|リンク)$/u;
/** 値そのものではなく、条件に読める言葉。値だと決めつけて待っても、そのときは来ない。 */
const NOT_VALUE =
  /^(?:空|から|空欄|空白)$|(?:以上|以下|以外|未満|より.*|または.*|もしくは.*|[、,・].*)$/u;

/** これより長いものは読まない。型、プロパティ、値の名前を、どれも長さの上限まで書いても収まる。 */
const TRIGGER_MAX = 1_000;

/** 読み取れなければnull。推測で動かさず、書き方を案内する。 */
export function parseTrigger(source: string): NoteTrigger | null {
  if (source.length > TRIGGER_MAX) return null;
  // 続く空白を1つにしておくと、空白のどこで区切るかを試すだけの時間がかからない。
  const text = source.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  const typeOf = ({ link, name }: Record<string, string | undefined> = {}) =>
    (link ?? name)?.trim() ?? '';

  const added = typeOf(text.match(ADDED)?.groups);
  if (added) return { event: 'added', type: added };
  const edited = typeOf(text.match(EDITED)?.groups);
  if (edited) return { event: 'edited', type: edited };

  const match = text.match(PROPERTY)?.groups;
  const type = typeOf(match);
  if (!match || !type) return null;
  const { quoted, bare = '', changed, filled, word } = match;
  const property = (quoted ?? bare).trim();
  if (!property || property === '型' || NOT_PROPERTY.test(quoted ? '' : property)) return null;
  if (changed) return { event: 'changed', type, property };
  if (filled) return { event: 'filled', type, property };
  const value = (match.value ?? match.note ?? word ?? '').trim();
  if (!value || (word !== undefined && NOT_VALUE.test(value))) return null;
  return { event: 'became', type, property, value };
}

/** 「いつ」の欄に、候補から入れる文字。 */
export const whenAdded = (type: string) => `[[${type}]]にノートが追加されたら`;
export const whenEdited = (type: string) => `[[${type}]]のノートが書き換えられたら`;
export const whenChanged = (type: string, property: string) =>
  `[[${type}]]の「${property}」が変わったら`;

/** 書いている途中で働かせないように、手が止まるのを待つ分数と、書き続けていても働かせる分数。 */
export const patienceFor = ({ event }: NoteTrigger) =>
  event === 'edited' ? { settled: 10, longest: 60 } : { settled: 1, longest: 10 };

/** 承認する人に見せる、読み取った結果。見回りは1分ごとなので、少し遅れて始まる。 */
export function describeTrigger(trigger: NoteTrigger): string {
  const notes = `型が「${trigger.type}」のノート`;
  const { settled } = patienceFor(trigger);
  const start = `、入力が止まってから${settled}〜${settled + 1}分後に実行します。`;
  switch (trigger.event) {
    case 'added':
      return `${notes}が追加されると${start}`;
    case 'edited':
      return `${notes}を人が編集すると${start}`;
    case 'changed':
      return `${notes}で、人が「${trigger.property}」を変更すると${start}`;
    case 'filled':
      return `${notes}で、人が空の「${trigger.property}」に値を入力すると${start}`;
    case 'became':
      return `${notes}で、人が「${trigger.property}」を「${trigger.value}」にすると${start}`;
  }
}

/** 欄の値を比べるための形。ノートへのリンクで書いても、文字のまま書いても、同じ値とみなす。 */
const valueKey = (value: string) =>
  value
    .normalize('NFKC')
    .trim()
    .replace(/^\[\[([^[\]]+)\]\]$/u, '$1')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();

/** 欄の値がbeforeからafterに変わったのは、待っていたことか。 */
export function isAwaited(
  trigger: Extract<NoteTrigger, { property: string }>,
  before: readonly string[],
  after: readonly string[],
): boolean {
  const [old, now] = [before, after].map((values) => values.map(valueKey).filter(Boolean).sort());
  if (!old || !now) return false;
  switch (trigger.event) {
    case 'changed':
      return JSON.stringify(old) !== JSON.stringify(now);
    case 'filled':
      return !old.length && now.length > 0;
    case 'became': {
      const wanted = valueKey(trigger.value);
      return now.includes(wanted) && !old.includes(wanted);
    }
  }
}
