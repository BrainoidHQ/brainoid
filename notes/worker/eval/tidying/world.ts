import { PRESET_CLASSES } from '@brainoid/notes-contract';
import type { KnownClass } from '@brainoid/notes-core';
import { definitionsOf } from '@brainoid/notes-document';

/** 見本のノートがある、架空のプロジェクト。人、会社、店は、どれも実在しない。 */

const COUNTS: Record<string, number> = { 本: 34, 人物: 21, Web記事: 18, 会議: 52 };
/** このプロジェクトの人が、自分で作った型。 */
const OWN = [
  { title: 'レシピ', count: 15, properties: { 調理時間: '文字', 人数: '数', 出典: '文字' } },
  { title: '店', count: 9, properties: { 最寄り駅: '文字', 定休日: '文字', 予算: '文字' } },
  {
    title: '案件',
    count: 7,
    properties: { 顧客: '[[組織]]', 担当: '[[人物]]', 締め切り: '日付', 金額: '数' },
  },
  { title: '組織', count: 12, properties: { 所在地: '文字', URL: '文字' } },
] as const;

const define = (properties: readonly { name: string; value: string }[]) =>
  definitionsOf({
    type: null,
    properties: properties.map(({ name, value }) => ({ name, values: [value] })),
  });

export const CLASSES: readonly KnownClass[] = [
  ...PRESET_CLASSES.map(({ title, properties }) => ({
    title,
    count: COUNTS[title] ?? 0,
    properties: define(properties),
  })),
  ...OWN.map(({ title, count, properties }) => ({
    title,
    count,
    properties: define(Object.entries(properties).map(([name, value]) => ({ name, value }))),
  })),
];

const PEOPLE = [
  '田中太郎',
  '佐藤花子',
  '佐藤健',
  '鈴木一郎',
  '高橋みなみ',
  '伊藤直樹',
  '渡辺さくら',
  '山本翔',
  '中村由美',
  '小林大輔',
  '加藤恵',
  '夏目漱石',
  '宮沢賢治',
];
const OTHERS = [
  'Brainoid Notes',
  'オントロジー',
  '第二の脳',
  '新機能',
  '料金プラン',
  '採用',
  'デザインの決まり',
  'アクセシビリティ',
  '東都システム',
  'みどり商事',
  'あおば大学',
  '読書会',
  '夏祭り',
  '引っ越し',
  '英語の勉強',
  'ランニング',
  '京都旅行',
  'こころ',
  '銀河鉄道の夜',
  '習慣',
  '睡眠',
  'PostgreSQL',
  '検索',
  'バックアップ',
];
export const NAMES = [
  ...PEOPLE.map((title) => ({ title, isPerson: true })),
  ...OTHERS.map((title) => ({ title, isPerson: false })),
];
