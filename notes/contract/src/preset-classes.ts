/** 最初から用意してあるクラス。型の候補に出し、選ばれたときに、初めてクラスのノートにする。 */
export interface PresetClass {
  title: string;
  /** valueは、クラスのノートの欄に入れる文字。「[[人物]]」のほかは、日付、数、文字、画像。 */
  properties: readonly { name: string; value: string }[];
}

/**
 * 仕事でも趣味でも使うものに絞り、どれも「人物」につながるようにしてある。同じ著者の本と記事や、
 * その人と会った会議が、1か所に集まる。欄は、書くのが負担にならない数にする。
 */
export const PRESET_CLASSES: readonly PresetClass[] = [
  {
    title: '本',
    properties: [
      { name: '著者', value: '[[人物]]' },
      { name: '読んだ日', value: '日付' },
      { name: '評価', value: '数' },
      { name: '表紙', value: '画像' },
    ],
  },
  {
    title: '人物',
    properties: [
      { name: '所属', value: '[[組織]]' },
      { name: '肩書き', value: '文字' },
      { name: '写真', value: '画像' },
    ],
  },
  {
    title: 'Web記事',
    properties: [
      { name: 'URL', value: '文字' },
      { name: '著者', value: '[[人物]]' },
      { name: '公開日', value: '日付' },
    ],
  },
  {
    title: '会議',
    properties: [
      { name: '開催日', value: '日付' },
      { name: '参加者', value: '[[人物]]' },
      { name: '場所', value: '文字' },
    ],
  },
];
