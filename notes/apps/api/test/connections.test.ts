import type {
  Me,
  PageClass,
  PageCollection,
  PageSummary,
  RelatedPages,
  SearchPage,
} from '@brainoid/contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { appendUpdate, loadDocument } from '../src/pages/content.ts';
import { findUnsearchable, indexPage } from '../src/pages/indexing.ts';
import { rewriteOldLinks } from '../src/pages/pages.ts';
import {
  alice,
  call,
  createBlankProject,
  database,
  documentOf,
  expectError,
  ok,
  useApi,
} from './setup.ts';

useApi();

let root: string;
let me: Me;
beforeEach(async () => {
  me = await ok(call<Me>(alice, 'POST', '/session'));
  root = await project('Notes');
});

async function project(name: string): Promise<string> {
  const { slug } = await createBlankProject(alice, name);
  return `/projects/${slug}`;
}
const path = (name: string, query: Record<string, string>, at = root) =>
  `${at}/${name}?${new URLSearchParams(query)}`;

/** 古い順に入れる。 */
async function add(pages: Record<string, string>, at = root): Promise<void> {
  const entries = Object.entries(pages).map(([title, markdown], n) => ({
    title,
    markdown,
    updatedAt: new Date(Date.UTC(2020, 0, 1, 0, n)).toISOString(),
  }));
  await ok(call(alice, 'POST', `${at}/import`, { pages: entries }));
}
const find = (title: string) =>
  ok(call<PageSummary>(alice, 'GET', path('page-by-title', { title })));
const rename = async (title: string, next: string) =>
  ok(call(alice, 'PATCH', `${root}/pages/${(await find(title)).id}`, { title: next }));

/** 読みやすいように、名前だけにする。 */
async function related(title: string) {
  const found = await ok(call<RelatedPages>(alice, 'GET', path('related', { title })));
  const names = (pages: PageSummary[]) => pages.map((page) => page.title);
  return {
    linking: Object.fromEntries(found.linking.map((group) => [group.relation, names(group.pages)])),
    shared: Object.fromEntries(
      found.shared.map((group) => [`${group.relation}:${group.title}`, names(group.pages)]),
    ),
    collected: found.collected,
  };
}
async function collection(title: string, by = '') {
  const found = await ok(call<PageCollection>(alice, 'GET', path('collection', { title, by })));
  return {
    ...found,
    groups: found.groups.map((group) => [group.title, group.pages.map((page) => page.title)]),
  };
}
const search = async (q: string, at = root) =>
  (await ok(call<SearchPage>(alice, 'GET', path('search', { q }, at)))).results;
const titles = async (q: string) => (await search(q)).map((result) => result.title);

const BOOKS = {
  銀河鉄道の夜: 'type:: [[本]]\n著者:: [[宮沢賢治]]\n[[猫]]の話',
  注文の多い料理店: 'type:: [[本]]\n著者:: [[宮沢賢治]]\n出版社:: [[新潮社]]',
  こころ: 'type:: [[本]]\n著者:: [[夏目漱石]]',
  共著の本: '型:: [[本]]\n著者:: [[夏目漱石]] [[宮沢賢治]]',
  著者のない本: 'type:: [[本]]',
  旅のメモ: '[[宮沢賢治]]の記念館に行った。[[猫]]がいた',
};

describe('関連ページ', () => {
  it('まだないページでも、関係名ごとに、指しているページが並ぶ', async () => {
    await add(BOOKS);
    expect(await related('宮沢賢治')).toEqual({
      linking: {
        著者: ['共著の本', '注文の多い料理店', '銀河鉄道の夜'],
        '': ['旅のメモ'],
      },
      shared: {},
      collected: 0,
    });
  });

  it('著者として並ぶページは、ただのリンクとしてもう一度は並べない', async () => {
    await add({ 本: '著者:: [[誰か]]\n[[誰か]]の代表作', メモ: '[[誰か]]' });
    expect((await related('誰か')).linking).toEqual({ 著者: ['本'], '': ['メモ'] });
  });

  it('同じ先を指しているページが、先ごとに並ぶ。型は一覧で見られるので出さない', async () => {
    await add(BOOKS);
    expect((await related('銀河鉄道の夜')).shared).toEqual({
      '著者:宮沢賢治': ['旅のメモ', '共著の本', '注文の多い料理店'],
      ':猫': ['旅のメモ'],
    });
  });

  it('直接つながっているページは、同じ先のほうには重ねて出さない', async () => {
    await add({ A: '[[話題]]', B: '[[A]] [[話題]]', C: '[[話題]]' });
    expect(await related('A')).toMatchObject({
      linking: { '': ['B'] },
      shared: { ':話題': ['C'] },
    });
  });

  it('表記の違い、自分へのリンク、コードの中、削除したページを、正しく扱う', async () => {
    await add({
      TypeScript: '[[TypeScript]]',
      全角: '[[ＴｙｐｅＳｃｒｉｐｔ]]',
      コード: '`[[TypeScript]]`\n```\n[[TypeScript]]\n```',
      消す: '[[typescript]]',
    });
    await ok(call(alice, 'DELETE', `${root}/pages/${(await find('消す')).id}`));
    expect((await related('typescript')).linking).toEqual({ '': ['全角'] });
  });

  it('改名しても、名前つきリンクと関係名の両方がついてくる', async () => {
    await add({ ...BOOKS, 宮沢賢治: '詩人', 著者: '本を書いた人' });
    await rename('宮沢賢治', '宮澤賢治');
    await rename('著者', '書いた人');
    expect((await related('宮澤賢治')).linking).toEqual({
      書いた人: ['共著の本', '注文の多い料理店', '銀河鉄道の夜'],
      '': ['旅のメモ'],
    });
    const { document } = await loadDocument(database.db, (await find('共著の本')).id);
    expect(document.facts()).toEqual({
      type: '本',
      properties: [{ name: '書いた人', values: ['[[夏目漱石]]', '[[宮澤賢治]]'] }],
    });
  });

  it('「型」という名前のページを改名しても、書き換えは終わる', async () => {
    await add({ こころ: '型:: [[本]]', 型: '種類のこと', 著者: '書いた人' });
    await rename('型', '分類');
    await rename('著者', '型');
    expect(await rewriteOldLinks(database.db, 50)).toBe(0);
    expect((await collection('本')).groups).toEqual([[null, ['こころ']]]);
  });

  it('関係名に使えない名前に改名しても、本文は壊れず、書き換えが終わらなくなることもない', async () => {
    await add({ 本: '著者:: [[誰か]]', 著者: '' });
    await rename('著者', '12:30 の人');
    expect((await related('誰か')).linking).toEqual({ 著者: ['本'] });
    expect(await rewriteOldLinks(database.db, 50)).toBe(0);
  });

  it('多いときは50件ずつ。頼めば全部', async () => {
    await add(Object.fromEntries(Array.from({ length: 60 }, (_, n) => [`元${n}`, '[[先]]'])));
    const get = (all: string) =>
      ok(call<RelatedPages>(alice, 'GET', path('related', { title: '先', all })));
    expect((await get('')).linking).toMatchObject([{ total: 60, pages: { length: 50 } }]);
    expect((await get('1')).linking[0]?.pages).toHaveLength(60);
  });
});

describe('型のページ', () => {
  it('その型のページが新しい順に並び、使える関係名がわかる', async () => {
    await add(BOOKS);
    expect((await related('本')).collected).toBe(5);
    expect((await related('本')).linking).toEqual({});
    expect(await collection('本')).toEqual({
      kind: 'type',
      by: null,
      columns: [],
      relations: ['著者', '出版社'],
      groups: [[null, ['著者のない本', '共著の本', 'こころ', '注文の多い料理店', '銀河鉄道の夜']]],
      total: 5,
      shown: 5,
    });
  });

  it('著者別にまとめ直せる。2人で書いた本は、両方に入る', async () => {
    await add(BOOKS);
    expect((await collection('本', '著者')).groups).toEqual([
      ['宮沢賢治', ['共著の本', '注文の多い料理店', '銀河鉄道の夜']],
      ['夏目漱石', ['共著の本', 'こころ']],
      [null, ['著者のない本']],
    ]);
  });

  it('関係名のページには、その関係の先ごとの一覧が出る', async () => {
    await add(BOOKS);
    expect((await related('著者')).collected).toBe(4);
    expect(await collection('著者')).toMatchObject({
      kind: 'relation',
      by: '著者',
      relations: [],
      groups: [
        ['宮沢賢治', ['共著の本', '注文の多い料理店', '銀河鉄道の夜']],
        ['夏目漱石', ['共著の本', 'こころ']],
      ],
    });
  });

  it('本を書いた直後に、著者別の一覧に入っている', async () => {
    await add(BOOKS);
    const page = await ok(
      call<PageSummary>(alice, 'POST', `${root}/pages`, { title: '坊っちゃん' }),
    );
    // 同期サーバーが保存しただけで、まだ反映していない状態。
    const update = documentOf('type:: [[本]]\n著者:: [[夏目漱石]]');
    await appendUpdate(database.db, page.id, update, me.id);
    expect((await collection('本', '著者')).groups).toContainEqual([
      '夏目漱石',
      ['坊っちゃん', '共著の本', 'こころ'],
    ]);
  });
});

describe('クラス', () => {
  const classOf = (title: string) =>
    ok(call<PageClass | null>(alice, 'GET', path('class', { title })));
  const makeClass = async (title: string, markdown: string) => {
    await add({ [title]: markdown });
    await ok(call(alice, 'PATCH', `${root}/pages/${(await find(title)).id}`, { kind: 'class' }));
  };

  it('クラスのページの欄が、プロパティの定義になる', async () => {
    await makeClass('本', '著者:: [[人物]]\n読んだ日:: 日付');
    expect(await classOf('本')).toEqual({
      title: '本',
      properties: [
        { name: '著者', value: '[[人物]]', target: '人物' },
        { name: '読んだ日', value: '日付', target: null },
      ],
    });
    await rename('本', '書籍');
    expect((await classOf('本'))?.title).toBe('書籍');
    await add({ 漫画: '著者:: [[人物]]' });
    expect(await classOf('漫画')).toBeNull();
    expect(await classOf('まだない')).toBeNull();
  });

  it('決めたプロパティが、一覧の列になる。書いていない値は空のまま', async () => {
    await makeClass('本', '読んだ日:: 日付\n著者:: [[人物]]');
    await add({
      共著の本: '型:: [[本]]\n著者:: [[夏目漱石]] [[宮沢賢治]]\n出版社:: [[新潮社]]',
      著者のない本: '型:: [[本]]\n読んだ日:: 2024-05-01',
    });
    const found = await ok(
      call<PageCollection>(alice, 'GET', path('collection', { title: '本', by: '' })),
    );
    expect(found.columns).toEqual(['読んだ日', '著者']);
    expect(found.groups[0]?.pages.map(({ title, values }) => [title, values])).toEqual([
      ['著者のない本', [['2024-05-01'], []]],
      ['共著の本', [[], ['[[夏目漱石]]', '[[宮沢賢治]]']]],
    ]);
  });

  it('クラスのページは、そのページの著者としては数えない', async () => {
    await makeClass('本', '著者:: [[人物]]');
    expect((await related('人物')).linking).toEqual({ '': ['本'] });
    expect((await related('著者')).collected).toBe(0);
  });

  it('プロパティの定義と型は、同じ先を指しているとは数えない', async () => {
    await makeClass('本', '著者:: [[人物]]');
    await add({ 宮沢賢治: '型:: [[人物]]', メモ: '[[人物]]の書き方', 別のメモ: '[[人物]]' });
    expect((await related('本')).shared).toEqual({});
    expect((await related('宮沢賢治')).shared).toEqual({});
    expect((await related('メモ')).shared).toEqual({ ':人物': ['別のメモ'] });
  });

  it('値の候補には、入ると決めたクラスのページを先に出す', async () => {
    await makeClass('本', '著者:: [[人物]]');
    await add({ 宮沢賢治: '型:: [[人物]]', 宮沢賢治記念館: '場所' });
    const suggest = (q: string, relation: string) =>
      ok(call<string[]>(alice, 'GET', path('titles', { q, relation })));
    expect((await suggest('宮沢', '著者'))[0]).toBe('宮沢賢治');
    expect((await suggest('', '型'))[0]).toBe('本');
    // 何も書いていない欄では、関わりのあるものだけに絞れる。
    const fitting = (relation: string) =>
      ok(call<string[]>(alice, 'GET', path('titles', { relation, fitting: '' })));
    expect(await fitting('著者')).toEqual(['宮沢賢治']);
    expect(await fitting('型')).toEqual(['本', '人物']);
    expect(await fitting('')).toEqual([]);
  });

  it('使われているプロパティの名前を、多い順に候補にする', async () => {
    await add({ ...BOOKS, 道: '著作権:: なし' });
    const suggest = (q: string) => ok(call<string[]>(alice, 'GET', path('properties', { q })));
    expect(await suggest('')).toEqual(['著者', '出版社', '著作権']);
    expect(await suggest('著')).toEqual(['著者', '著作権']);
    expect(await suggest('%')).toEqual([]);
  });
});

describe('検索', () => {
  it('本文も探す。タイトルが合うものを先に出す', async () => {
    await add({
      猫の本: '題名にある',
      日記: '今日は吾輩の猫を見た',
      猫: 'ちょうど同じ',
      犬: '犬の話',
    });
    expect(await titles('猫')).toEqual(['猫', '猫の本', '日記']);
    expect(await titles('吾輩の猫')).toEqual(['日記']);
    expect(await titles('猫 今日')).toEqual(['日記']);
    expect(await titles('猫 犬')).toEqual([]);
    // 2文字ずつは含んでいても、続けて書かれていなければ違う言葉。
    await add({ 旅: '東京と京都' });
    expect(await titles('東京都')).toEqual([]);
    expect(await titles('   ')).toEqual([]);
  });

  it('見つかった場所の前後を返す', async () => {
    await add({ 日記: '1行目\n**吾輩**は[[猫]]である\n[青空文庫](https://www.aozora.gr.jp/)' });
    expect((await search('は猫で'))[0]?.snippet).toEqual([
      { text: '吾輩', hit: false },
      { text: 'は猫で', hit: true },
      { text: 'ある 青空文庫 https://www.aozora.gr.jp/', hit: false },
    ]);
    expect(await titles('aozora.gr')).toEqual(['日記']);
  });

  it('記号も、ただの文字として探す', async () => {
    await add({ 割合: '達成率は100%だった', 数: '1000回', 道: 'C:\\temp_a', 別: 'C:\\tempXa' });
    expect(await titles('100%')).toEqual(['割合']);
    expect(await titles('temp_')).toEqual(['道']);
    expect(await titles("'; drop table pages; --")).toEqual([]);
  });

  it('ほかのプロジェクトと、削除したページは出ない。改名したら新しい名前で見つかる', async () => {
    const other = await project('Other');
    await add({ 秘密: '共通の言葉' }, other);
    await add({ 残る: '共通の言葉', 消す: '共通の言葉' });
    await ok(call(alice, 'DELETE', `${root}/pages/${(await find('消す')).id}`));
    expect(await titles('共通の言葉')).toEqual(['残る']);
    await rename('残る', '改めた名前');
    expect(await titles('改めた')).toEqual(['改めた名前']);
    expect(await titles('残る')).toEqual([]);
    expect((await search('秘密', other)).length).toBe(1);
    await expectError(call(alice, 'GET', '/projects/nothing/search?q=a'), 404, 'not_found');
  });

  it('本文のないページも、タイトルで見つかる', async () => {
    await ok(call(alice, 'POST', `${root}/pages`, { title: '白紙' }));
    expect(await titles('白紙')).toEqual(['白紙']);
  });

  it('続きを、抜けも重なりもなく読める', async () => {
    await add(Object.fromEntries(Array.from({ length: 100 }, (_, n) => [`p${n}`, '同じ言葉'])));
    await add({ 最後: '同じ言葉' });
    const seen: string[] = [];
    for (let skip: number | null = 0; skip !== null; ) {
      const page: SearchPage = await ok(
        call(alice, 'GET', path('search', { q: '同じ言葉', skip: String(skip) })),
      );
      seen.push(...page.results.map((result) => result.title));
      skip = page.next;
    }
    expect(seen).toHaveLength(101);
    expect(new Set(seen).size).toBe(101);
  });

  it('前の版が作った写しも、見つけて作り直せる', async () => {
    await add(BOOKS);
    await database.pool.query('delete from page_search');
    await database.pool.query(`update links set target_title = '', relation_name = ''`);
    const { rows: versions } = await database.pool.query('select id from page_snapshots');
    const ids = await findUnsearchable(database.db);
    expect(ids).toHaveLength(6);
    for (const id of ids) await indexPage(database.db, id);
    expect(await findUnsearchable(database.db)).toEqual([]);
    expect(await titles('記念館')).toEqual(['旅のメモ']);
    expect(Object.keys((await related('宮沢賢治')).linking)).toEqual(['著者', '']);
    // 作り直しただけでは、履歴は増えない。
    const { rows: after } = await database.pool.query('select id from page_snapshots');
    expect(after).toHaveLength(versions.length);
  });
});

describe('リンクの候補', () => {
  it('まだないページも候補になり、同じ関係で使った名前が先に来る', async () => {
    await add({ ...BOOKS, 夏の予定: '海', 夏休み: '山' });
    const suggest = (q: string, relation = '') =>
      ok(call<string[]>(alice, 'GET', path('titles', { q, relation })));
    expect(await suggest('夏')).toEqual(['夏休み', '夏の予定', '夏目漱石']);
    expect((await suggest('夏', '著者'))[0]).toBe('夏目漱石');
    expect((await suggest('', '著者')).slice(0, 2).sort()).toEqual(['夏目漱石', '宮沢賢治']);
  });
});
