import {
  NO_FACTS,
  type NoteFacts,
  PROPERTY_URL_MAX,
  PROPERTY_VALUE_MAX,
} from '@brainoid/notes-contract';
import { createYDoc } from '@lexical/y';
import * as Y from '@y/y';
import { describe, expect, it } from 'vitest';
import {
  definitionsOf,
  FactsStore,
  formatFacts,
  formatMarkdown,
  parseMarkdown,
  readFactLine,
  takeFacts,
  textLine,
  withoutTaken,
} from '../src/index.ts';
import { createDocument, editDocument, readDocument, readFacts } from '../src/server.ts';

const facts = (type: string | null, properties: Record<string, string[]>): NoteFacts => ({
  type,
  properties: Object.entries(properties).map(([name, values]) => ({ name, values })),
});

function open(count = 1, start: NoteFacts = NO_FACTS) {
  // 実際と同じく、サーバーにある同じ文書を開いたところから始める。
  const state = createDocument([], start);
  const docs = Array.from({ length: count }, () => createYDoc(state));
  const stores = docs.map((doc) => new FactsStore(doc));
  /** それぞれが書いた分を、互いに届ける。 */
  const sync = () => {
    const updates = docs.map((doc) => Y.encodeStateAsUpdate(doc));
    for (const doc of docs) for (const update of updates) Y.applyUpdate(doc, update);
    const [first, ...others] = stores.map((store) => store.read());
    for (const other of others) expect(other).toEqual(first);
    return first;
  };
  return { docs, stores: stores as [FactsStore, ...FactsStore[]], sync };
}

describe('型とプロパティの欄', () => {
  it('書いた順に並ぶ。型は1つで、選び直すと入れ替わる', () => {
    const [store] = open().stores;
    store.edit(() => {
      store.setType('漫画');
      store.setType(' 本 ');
      store.add('著者', ['[[宮沢賢治]]', '[[藤原嘉藤治]]']);
      store.add('読んだ日');
    });
    expect(store.read()).toEqual(
      facts('本', { 著者: ['[[宮沢賢治]]', '[[藤原嘉藤治]]'], 読んだ日: [] }),
    );
    store.setType(null);
    expect(store.read().type).toBeNull();
  });

  it('同じ名前の欄は、何度足しても1つのまま。値も重ならない', () => {
    const [store] = open().stores;
    store.add('Author', ['A']);
    store.add('ａｕｔｈｏｒ', ['A', 'B']);
    expect(store.read()).toEqual(facts(null, { Author: ['A', 'B'] }));
  });

  it('値を同じ場所のまま直し、空にしたら消す', () => {
    const [store] = open().stores;
    store.add('著者', ['A', 'B', 'C']);
    store.changeValue('著者', 'B', 'X');
    expect(store.read()).toEqual(facts(null, { 著者: ['A', 'X', 'C'] }));
    store.changeValue('著者', 'A', 'C');
    expect(store.read()).toEqual(facts(null, { 著者: ['X', 'C'] }));
    store.changeValue('著者', 'X', ' ');
    store.removeValue('著者', 'C');
    expect(store.read()).toEqual(facts(null, { 著者: [] }));
    store.removeProperty('著者');
    expect(store.read()).toEqual(NO_FACTS);
  });

  it('使えない名前と値は、何もしない', () => {
    const [store] = open().stores;
    for (const name of ['', '型', 'Type', 'a:b', '[[著者]]', 'あ'.repeat(42)])
      store.add(name, ['x']);
    store.add('著者', ['', 'あ'.repeat(301)]);
    store.setType('[[本]]');
    expect(store.read()).toEqual(facts(null, { 著者: [] }));
  });

  it('長い文は入れないが、画像のURLは長くても入れる', () => {
    const [store] = open().stores;
    // 日本語の名前の画像は、URLにすると長くなる。
    const url = `https://e.com/${encodeURIComponent('宮沢賢治の写真'.repeat(12))}.jpg`;
    expect(url.length).toBeGreaterThan(PROPERTY_VALUE_MAX);
    const image = `![](${url})`;
    store.add('写真', [image, `${image}の説明`, '長'.repeat(PROPERTY_VALUE_MAX + 1)]);
    expect(store.read()).toEqual(facts(null, { 写真: [image] }));
    expect(readFactLine(textLine(`写真:: ${image}`))?.values).toEqual([image]);
    store.add('写真', [`![](${url}?${'a'.repeat(PROPERTY_URL_MAX)})`]);
    expect(store.read()).toEqual(facts(null, { 写真: [image] }));
  });

  it('URLだけの値は、長くても入る', () => {
    const [store] = open().stores;
    const url = `https://e.com/${encodeURIComponent('宮沢賢治の作品'.repeat(12))}`;
    expect(url.length).toBeGreaterThan(PROPERTY_VALUE_MAX);
    store.add('URL', [url, `${url} の説明`, `${url}${'a'.repeat(PROPERTY_URL_MAX)}`]);
    expect(store.read()).toEqual(facts(null, { URL: [url] }));
  });

  it('ほかの画面から、違う形のものが届いても、読めるものだけを読む', () => {
    const { docs, stores } = open();
    const node = docs[0]?.get('facts');
    stores[0].add('著者', ['A']);
    node?.setAttr('type', '本');
    node?.setAttr('property\n型', { property: { name: '型', at: 1 } });
    node?.setAttr('property\n発行', { property: { name: '出版社', at: 1 } });
    node?.setAttr('value\n著者\nB', { value: { name: '著者', text: 'C', at: 1 } });
    node?.setAttr('value\n著者\nD', { value: { name: '著者', text: 'D', at: 'x' } });
    node?.setAttr('あ', 1);
    expect(stores[0].read()).toEqual(facts(null, { 著者: ['A'] }));
  });
});

describe('同時に書いたとき', () => {
  it('同じ名前の欄を足しても1つになり、値はどちらも残る', () => {
    const { stores, sync } = open(2);
    stores[0].add('著者', ['A']);
    // 並べ方が違うと、どちらの順になるかは決まらない。ここでは、同じ値が1つになることだけを見る。
    stores[1]?.add('著者', ['A', 'B']);
    expect(sync()).toEqual(facts(null, { 著者: ['A', 'B'] }));
  });

  it('違う型を選ぶと、どちらか1つに決まる', () => {
    const { stores, sync } = open(2);
    stores[0].setType('本');
    stores[1]?.setType('漫画');
    expect(['本', '漫画']).toContain(sync()?.type);
  });

  it('欄を消すのと同時に足された値は、なくならない', () => {
    const { stores, sync } = open(2, facts(null, { 著者: ['A'] }));
    stores[0].removeProperty('著者');
    stores[1]?.add('著者', ['B']);
    expect(sync()).toEqual(facts(null, { 著者: ['B'] }));
  });

  it('同じ値を別々に直すと、どちらも残る', () => {
    const { stores, sync } = open(2, facts(null, { 著者: ['A', 'Z'] }));
    stores[0].changeValue('著者', 'A', 'A1');
    stores[1]?.changeValue('著者', 'A', 'A2');
    expect(sync()).toEqual(facts(null, { 著者: ['A1', 'A2', 'Z'] }));
  });
});

describe('サーバーでの読み書き', () => {
  it('本文とは別に入り、本文の編集で失われない', () => {
    const start = facts('本', { 著者: ['[[A]]'] });
    const state = createDocument(parseMarkdown('あらすじ'), start);
    expect(formatMarkdown(readDocument(state))).toBe('あらすじ');
    expect(readFacts(state)).toEqual(start);
    const update = editDocument(state, undefined, (store) => store.add('著者', ['[[B]]']));
    const next = Y.mergeUpdates([state, update as never]) as typeof state;
    expect(readFacts(next)).toEqual(facts('本', { 著者: ['[[A]]', '[[B]]'] }));
    expect(formatMarkdown(readDocument(next))).toBe('あらすじ');
    expect(editDocument(next, undefined, (store) => store.add('著者', ['[[B]]']))).toBeNull();
    expect(readFacts(null)).toEqual(NO_FACTS);
  });

  it('改名したノートを指す型、値、プロパティの名前を書き換える', () => {
    const [store] = open(1, facts('本', { 著者: ['[[本]]と[[ペン]]', '本'], 本: ['x'] })).stores;
    store.rename('本', '書籍');
    expect(store.read()).toEqual(
      facts('書籍', { 著者: ['[[書籍]]と[[ペン]]', '本'], 書籍: ['x'] }),
    );
    store.rename('書籍', '著者');
    expect(store.read()).toEqual(facts('著者', { 著者: ['[[著者]]と[[ペン]]', '本', 'x'] }));
    // プロパティの名前に使えないタイトルなら、名前はそのままにする。
    store.rename('著者', '時刻：朝');
    expect(store.read().properties.map(({ name }) => name)).toEqual(['著者']);
  });
});

describe('本文の「名前:: 値」の行', () => {
  const read = (text: string) => readFactLine(textLine(text));

  it.each([
    ['著者:: [[宮沢賢治]]', ['[[宮沢賢治]]']],
    ['著者：： [[宮沢賢治]]、[[藤原嘉藤治]]', ['[[宮沢賢治]]', '[[藤原嘉藤治]]']],
    ['著者:: [[宮沢賢治]]（詩人）', ['[[宮沢賢治]]（詩人）']],
    ['著者:: 2024-05-01', ['2024-05-01']],
    ['著者:: https://example.com/', ['https://example.com/']],
  ])('値を取り出す：%s', (text, values) => {
    expect(read(text)).toEqual({ name: '著者', values });
  });

  it('型は、リンクでも、ただの文字でもよい', () => {
    expect(read('type:: [[本]]')?.values).toEqual(['本']);
    expect(read('型:: 本')?.values).toEqual(['本']);
    expect(read('型:: [[本]] [[漫画]]')?.values).toEqual(['本', '漫画']);
  });

  it('文章の一部なら、読まない', () => {
    expect(read('参加者::')).toBeNull();
    expect(read('std::vector')).toBeNull();
    expect(read(`あらすじ:: ${'あ'.repeat(301)}`)).toBeNull();
    for (const text of ['- 著者:: [[A]]', '> 著者:: [[A]]', '# 著者:: [[A]]', '著者:: `[[A]]`']) {
      expect(readFactLine(parseMarkdown(text)[0] as never)).toBeNull();
    }
  });

  const take = (markdown: string, before?: NoteFacts) => {
    const lines = parseMarkdown(markdown);
    const found = takeFacts(lines, before);
    return { facts: found.facts, rest: formatMarkdown(withoutTaken(lines, found)) };
  };

  it('本文に書かれた行を、欄に移す', () => {
    expect(
      take('type:: [[本]]\n著者:: [[A]]\n著者:: [[B]]\n\n感想\n\n読んだ日:: 昨日\n続き'),
    ).toEqual({
      facts: facts('本', { 著者: ['[[A]]', '[[B]]'], 読んだ日: ['昨日'] }),
      rest: '感想\n\n続き',
    });
    expect(take('\n感想')).toEqual({ facts: NO_FACTS, rest: '\n感想' });
  });

  it('型が2つあれば先のものにし、残りは本文に残す', () => {
    expect(take('型:: [[本]]\ntype:: [[漫画]]\n型:: 本')).toEqual({
      facts: facts('本', {}),
      rest: 'type:: [[漫画]]',
    });
    expect(take('型:: [[漫画]]', facts('本', {}))).toEqual({
      facts: facts('本', {}),
      rest: '型:: [[漫画]]',
    });
  });

  it('箇条書きや引用の中のつながりは、欄に写し、本文にも残す', () => {
    const text = '- 決めたこと:: 来週\n- 著者:: [[A]]と[[B]]\n> 訳者:: [[C]]\n`訳:: [[D]]`';
    expect(take(text)).toEqual({
      facts: facts(null, { 著者: ['[[A]]', '[[B]]'], 訳者: ['[[C]]'] }),
      rest: text,
    });
  });

  it('欄と本文を並べた文章は、読み直すと元に戻る', () => {
    const start = facts('本', { 著者: ['[[A]]', '[[B]]'], 読んだ日: ['2024-05-01'] });
    const text = formatFacts(start, parseMarkdown('感想'));
    expect(text).toBe('型:: [[本]]\n著者:: [[A]]、[[B]]\n読んだ日:: 2024-05-01\n\n感想');
    expect(take(text)).toEqual({ facts: start, rest: '感想' });
  });

  it('クラスのノートの欄は、プロパティの定義になる', () => {
    expect(
      definitionsOf(facts(null, { 著者: ['[[人物]]'], 読んだ日: ['日付'], メモ: [] })),
    ).toEqual([
      { name: '著者', value: '[[人物]]', target: '人物' },
      { name: '読んだ日', value: '日付', target: null },
      { name: 'メモ', value: '', target: null },
    ]);
  });
});
