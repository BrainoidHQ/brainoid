import type {
  CreatedInvite,
  DeletedPage,
  ImportResult,
  Me,
  Member,
  PageList,
  PageSummary,
  PageVersion,
  PageVersionContent,
  SearchPage,
} from '@brainoid/contract';
import { type FactsStore, lineText, parseMarkdown, readPageFile } from '@brainoid/document';
import { $setLines } from '@brainoid/document/server';
import { strFromU8, unzipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { editPage } from '../src/pages/edit.ts';
import { indexPage } from '../src/pages/indexing.ts';
import { rewriteOldLinks } from '../src/pages/pages.ts';
import { purgeExpired } from '../src/purge.ts';
import {
  alice,
  bob,
  call,
  carol,
  createBlankProject,
  database,
  expectError,
  ok,
  rawRequest,
  signToken,
  useApi,
} from './setup.ts';

useApi();

let root: string;
let me: Me;
beforeEach(async () => {
  me = await ok(call<Me>(alice, 'POST', '/session'));
  const project = await createBlankProject(alice, 'Notes');
  root = `/projects/${project.slug}`;
});

const create = (title: string) => ok(call<PageSummary>(alice, 'POST', `${root}/pages`, { title }));
const list = async () => (await ok(call<PageList>(alice, 'GET', `${root}/pages`))).pages;
const find = (title: string) =>
  ok(
    call<PageSummary | null>(
      alice,
      'GET',
      `${root}/page-by-title?title=${encodeURIComponent(title)}`,
    ),
  );
const write = (page: PageSummary, markdown: string) =>
  editPage(database.db, page.id, me.id, () => $setLines(parseMarkdown(markdown)));
/** タイトルの下の欄を書き換える。 */
const fill = (page: PageSummary, edit: (facts: FactsStore) => void) =>
  editPage(database.db, page.id, me.id, () => {}, edit);
const markdownOf = async (page: PageSummary) => {
  const response = await rawRequest(`/api${root}/pages/${page.id}/markdown`, {
    headers: { Authorization: `Bearer ${await signToken(alice)}` },
  });
  return response.text();
};
const rename = (page: PageSummary, title: string) =>
  call<PageSummary>(alice, 'PATCH', `${root}/pages/${page.id}`, { title });
const versions = (page: PageSummary) =>
  ok(call<PageVersion[]>(alice, 'GET', `${root}/pages/${page.id}/versions`));

describe('ページ', () => {
  it('タイトルだけで作れて、大文字と小文字や空白が違っても、同じページになる', async () => {
    const page = await create('TypeScript メモ');
    expect(page).toMatchObject({ title: 'TypeScript メモ', excerpt: '' });
    expect((await create('typescript　メモ')).id).toBe(page.id);
    expect((await find('TYPESCRIPT メモ'))?.id).toBe(page.id);
    expect(await list()).toHaveLength(1);
  });

  it('同時に作っても、1つになる', async () => {
    const made = await Promise.all(Array.from({ length: 6 }, () => create('会議')));
    expect(new Set(made.map((page) => page.id)).size).toBe(1);
  });

  it('使えないタイトルを断る', async () => {
    for (const title of ['', '  ', 'a[b', '.', '..', 'あ'.repeat(201)]) {
      await expectError(call(alice, 'POST', `${root}/pages`, { title }), 400, 'bad_request');
    }
  });

  it('参加していない人には、どの操作も「ない」と答える', async () => {
    const page = await create('秘密');
    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
    await ok(call(bob, 'POST', '/invites/accept', { token }));
    const other = await createBlankProject(bob, 'Bobs');
    const bobs = `/projects/${other.slug}`;
    // 同じ番号を、別のプロジェクトの入口から開こうとしても届かない。
    for (const [method, path] of [
      ['GET', ''],
      ['DELETE', ''],
      ['GET', '/markdown'],
      ['GET', '/versions'],
    ] as const) {
      await expectError(call(bob, method, `${bobs}/pages/${page.id}${path}`), 404, 'not_found');
    }
    await expectError(call(alice, 'GET', `${bobs}/pages`), 404, 'not_found');
    await expectError(call(carol, 'GET', `${root}/pages`), 403, 'invite_required');
    await expectError(call(null, 'GET', `${root}/pages`), 401, 'unauthenticated');
  });

  it('新しく書いた順に並び、100件ずつ、抜けも重なりもなく読める', async () => {
    const titles = Array.from({ length: 250 }, (_, n) => `ページ${n}`);
    await database.pool.query(
      `insert into pages (id, project_id, title, title_key, updated_at)
       select gen_random_uuid(), (select id from projects), t, t, now() - (n / 7) * interval '1 microsecond'
       from unnest($1::text[]) with ordinality as x(t, n)`,
      [titles],
    );
    const seen: string[] = [];
    let after = '';
    do {
      const page: PageList = await ok(call(alice, 'GET', `${root}/pages?after=${after}`));
      seen.push(...page.pages.map((each) => each.title));
      after = encodeURIComponent(page.next ?? '');
    } while (after);
    expect(seen).toHaveLength(250);
    expect(new Set(seen).size).toBe(250);
    await expectError(
      call(alice, 'GET', `${root}/pages?after=${encodeURIComponent("x'/y")}`),
      400,
      'bad_request',
    );
  });

  it('開いても何もないリンクを見分けられる。ほかのページが指していれば、一覧が出るので「ある」', async () => {
    await create('ある');
    const source = await create('元');
    await write(source, '[[指された]]');
    const ask = (from: string | null) =>
      ok(
        call(alice, 'POST', `${root}/titles/existing`, {
          titles: ['ある', 'ない', '指された'],
          from,
        }),
      );
    expect(await ask(null)).toEqual(['ある', '指された']);
    expect(await ask(source.id)).toEqual(['ある']);
  });
});

describe('ページの種類', () => {
  const change = (page: PageSummary, changes: object) =>
    call<PageSummary>(alice, 'PATCH', `${root}/pages/${page.id}`, changes);

  it('何も選ばなければ、ただのページ。あとから変えられ、一覧と検索でも見分けられる', async () => {
    const page = await create('本');
    expect(page.kind).toBe('page');
    await write(page, '著者:: [[人物]]');
    expect(await ok(change(page, { kind: 'class' }))).toMatchObject({ title: '本', kind: 'class' });
    expect(await ok(change(page, { kind: 'class' }))).toMatchObject({ kind: 'class' });
    expect(await list()).toMatchObject([{ title: '本', kind: 'class' }]);
    const { results } = await ok(
      call<SearchPage>(alice, 'GET', `${root}/search?q=${encodeURIComponent('著者')}`),
    );
    expect(results).toMatchObject([{ title: '本', kind: 'class' }]);
    // 本文には触らないので、履歴も増えない。
    expect(await versions(page)).toHaveLength(1);
    expect(await ok(change(page, { title: '書籍', kind: 'page' }))).toMatchObject({
      title: '書籍',
      kind: 'page',
    });
  });

  it('作るときにも選べる。すでにあるページの種類は変えない', async () => {
    const make = (kind: string) =>
      call<PageSummary>(alice, 'POST', `${root}/pages`, { title: 'ニュース係', kind });
    expect((await ok(make('agent'))).kind).toBe('agent');
    expect((await ok(make('class'))).kind).toBe('agent');
    await expectError(make('admin'), 400, 'bad_request');
    const page = await create('ニュース係');
    await expectError(change(page, { kind: 'admin' }), 400, 'bad_request');
    await expectError(change(page, {}), 400, 'bad_request');
  });
});

describe('本文の反映', () => {
  it('書き出し、リンク、履歴ができる', async () => {
    const page = await create('読書');
    await write(
      page,
      '**よかった** 本 [[alice.icon]]\n[[猫]]\n`[[コード]]` [例](https://example.com)',
    );
    await fill(page, (facts) => facts.add('著者', ['[[夏目漱石]]']));
    const [row] = await list();
    expect(row?.excerpt).toBe('よかった 本 猫 コード 例');
    const { rows } = await database.pool.query(
      'select target_key, relation_key from links order by position',
    );
    expect(rows).toEqual([
      { target_key: '夏目漱石', relation_key: '著者' },
      { target_key: '猫', relation_key: '' },
    ]);
    expect(await versions(page)).toMatchObject([{ names: ['alice'] }]);
  });

  it('改名すると、リンクの文字も変わり、古い名前でも開ける', async () => {
    const target = await create('古い名前');
    const source = await create('リンク元');
    await write(source, '見て [[古い名前]] と **[[古い名前]]** と `[[古い名前]]`');
    expect(await ok(rename(target, '新しい名前'))).toMatchObject({ title: '新しい名前' });
    expect(await markdownOf(source)).toContain(
      '見て [[新しい名前]] と **[[新しい名前]]** と `[[古い名前]]`',
    );
    expect(await find('古い名前')).toMatchObject({ id: target.id, title: '新しい名前' });
  });

  it('リンクが多くても待たせず、残りはあとから書き換わる。一覧の順は動かない', async () => {
    const target = await create('古い');
    const pages = Array.from({ length: 30 }, (_, n) => ({
      title: `元${n}`,
      markdown: '[[古い]]',
      updatedAt: '2020-01-01T00:00:00.000Z',
    }));
    await ok(call(alice, 'POST', `${root}/import`, { pages }));
    await ok(rename(target, '新しい'));
    const left = async () =>
      (await database.pool.query("select 1 from links where target_key = '古い'")).rowCount;
    expect(await left()).toBe(10);
    expect(await rewriteOldLinks(database.db, 50)).toBe(10);
    expect(await left()).toBe(0);
    expect(await rewriteOldLinks(database.db, 50)).toBe(0);
    expect((await list()).at(-1)?.updatedAt).toBe('2020-01-01T00:00:00.000Z');
  });

  it('改名して空いた名前で、新しいページを作れる。以後のリンクは新しいほうを指す', async () => {
    const target = await create('メモ');
    await ok(rename(target, '去年のメモ'));
    expect((await find('メモ'))?.id).toBe(target.id);
    const newer = await create('メモ');
    expect(newer.id).not.toBe(target.id);
    expect((await find('メモ'))?.id).toBe(newer.id);
    const source = await create('リンク元');
    await write(source, '[[メモ]]');
    expect(await rewriteOldLinks(database.db, 50)).toBe(0);
    expect(await markdownOf(source)).toContain('[[メモ]]');
  });

  it('改名は、すでにあるタイトルと重ならない。元の名前に戻せる', async () => {
    const page = await create('A');
    await create('B');
    await expectError(rename(page, 'b'), 409, 'title_taken');
    await ok(rename(page, 'C'));
    await ok(rename(page, 'A'));
    expect(await find('C')).toMatchObject({ id: page.id, title: 'A' });
    expect(await find('A')).toMatchObject({ id: page.id, title: 'A' });
  });

  it('前の版に戻せて、戻す前の内容も残る', async () => {
    const page = await create('履歴');
    await write(page, '1つめ');
    await database.pool.query("update page_snapshots set started_at = now() - interval '1 hour'");
    await write(page, '2つめ');
    const before = await versions(page);
    expect(before).toHaveLength(2);
    const oldest = before.at(-1) as PageVersion;
    const path = `${root}/pages/${page.id}/versions/${oldest.id}`;
    expect((await ok(call<PageVersionContent>(alice, 'GET', path))).markdown).toBe('1つめ');
    await ok(call(alice, 'POST', `${path}/restore`));
    expect(await markdownOf(page)).toBe('# 履歴\n\n1つめ\n');
    const contents = await Promise.all(
      (await versions(page)).map(async ({ id }) => {
        const version = `${root}/pages/${page.id}/versions/${id}`;
        return (await ok(call<PageVersionContent>(alice, 'GET', version))).markdown;
      }),
    );
    expect(contents).toEqual(['1つめ', '2つめ', '1つめ']);
  });

  it('欄も履歴に残り、前の版に戻せる', async () => {
    const page = await create('本');
    await write(page, 'あ');
    await fill(page, (facts) => {
      facts.setType('漫画');
      facts.add('著者', ['A']);
    });
    await database.pool.query("update page_snapshots set started_at = now() - interval '1 hour'");
    await fill(page, (facts) => {
      facts.setType('本');
      facts.add('出版社', ['B']);
    });
    const oldest = (await versions(page)).at(-1) as PageVersion;
    const path = `${root}/pages/${page.id}/versions/${oldest.id}`;
    const facts = { type: '漫画', properties: [{ name: '著者', values: ['A'] }] };
    expect((await ok(call<PageVersionContent>(alice, 'GET', path))).facts).toEqual(facts);
    await ok(call(alice, 'POST', `${path}/restore`));
    expect(readPageFile(await markdownOf(page)).facts).toEqual(facts);
  });

  it('10分以内の編集は、1つの版にまとまる', async () => {
    const page = await create('まとめ');
    for (const text of ['a', 'b', 'c']) await write(page, text);
    expect(await versions(page)).toHaveLength(1);
  });
});

describe('削除', () => {
  it('30日以内なら戻せる。同じタイトルの新しいページがあれば、先に知らせる', async () => {
    const page = await create('消す');
    await ok(call(alice, 'DELETE', `${root}/pages/${page.id}`));
    expect(await list()).toEqual([]);
    expect(await find('消す')).toBeNull();
    await expectError(call(alice, 'GET', `${root}/pages/${page.id}`), 404, 'not_found');
    const deleted = await ok(call<DeletedPage[]>(alice, 'GET', `${root}/deleted-pages`));
    expect(deleted).toMatchObject([{ id: page.id, title: '消す' }]);

    const newer = await create('消す');
    expect(newer.id).not.toBe(page.id);
    const restore = () => call<PageSummary>(alice, 'POST', `${root}/pages/${page.id}/restore`);
    await expectError(restore(), 409, 'title_taken');
    await ok(rename(newer, '別の名前'));
    expect(await ok(restore())).toMatchObject({ id: page.id });
  });

  it('30日過ぎたページと古い履歴は消えるが、今の本文は残る', async () => {
    const gone = await create('消える');
    const kept = await create('残る');
    await write(kept, '古い版');
    await database.pool.query("update page_snapshots set started_at = now() - interval '1 hour'");
    await write(kept, '今の本文');
    await ok(call(alice, 'DELETE', `${root}/pages/${gone.id}`));
    const later = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
    expect(await purgeExpired(database.db, new Date())).toMatchObject({ pages: 0, updates: 0 });
    expect(await purgeExpired(database.db, later)).toMatchObject({
      pages: 1,
      versions: 1,
      updates: 2,
    });
    expect(await markdownOf(kept)).toBe('# 残る\n\n今の本文\n');
    await write(kept, '続き');
    expect(await markdownOf(kept)).toBe('# 残る\n\n続き\n');
  });

  it('まだ写しに入っていない更新は、どれだけ古くても消さない', async () => {
    const page = await create('未反映');
    await write(page, '本文');
    await database.pool.query('delete from page_snapshots');
    await database.pool.query('update pages set indexed_seq = 0');
    const later = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
    expect(await purgeExpired(database.db, later)).toMatchObject({ updates: 0 });
    await indexPage(database.db, page.id);
    expect(await markdownOf(page)).toBe('# 未反映\n\n本文\n');
  });
});

describe('取り込みと書き出し', () => {
  it('まとめて入れて、同じものを取り出せる。2回目は増えない', async () => {
    const pages = [
      { title: 'A/B: テスト?', markdown: '- 1\n- 2', updatedAt: '2020-01-02T03:04:05.000Z' },
      { title: 'a/b_ テスト_', markdown: '**別のページ**' },
      { title: '空', markdown: '' },
    ];
    const send = () => ok(call<ImportResult>(alice, 'POST', `${root}/import`, { pages }));
    expect(await send()).toEqual({ created: 3, skipped: [], tooLong: [] });
    expect(await send()).toEqual({
      created: 0,
      skipped: pages.map((page) => page.title),
      tooLong: [],
    });
    expect((await list()).at(-1)).toMatchObject({ updatedAt: '2020-01-02T03:04:05.000Z' });

    const response = await rawRequest(`/api${root}/export`, {
      headers: { Authorization: `Bearer ${await signToken(alice)}` },
    });
    expect(response.headers.get('Content-Type')).toBe('application/zip');
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    const names = Object.keys(files);
    expect(names).toHaveLength(3);
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(3);
    for (const name of names) expect(name).not.toMatch(/[\\/:*?"<>|]/);
    // 取り出したものを、そのまま入れ直せる。
    const texts = Object.values(files).map((file) => strFromU8(file));
    const lines = texts.map((text) => parseMarkdown(text).map(lineText)).sort();
    expect(lines).toEqual([
      ['A/B: テスト?', '', '1', '2', ''],
      ['a/b_ テスト_', '', '別のページ', ''],
      ['空', '', '', ''],
    ]);
  });

  it('種類も、書き出して取り込むと戻る', async () => {
    const page = await create('本');
    await write(page, '紙の本も');
    await fill(page, (facts) => {
      facts.setType('もの');
      facts.add('著者', ['[[人物]]', '[[団体]]']);
    });
    await ok(call(alice, 'PATCH', `${root}/pages/${page.id}`, { kind: 'class' }));
    const file = await markdownOf(page);
    expect(file).toBe(
      '---\nkind: class\ntype: もの\n著者:\n  - "[[人物]]"\n  - "[[団体]]"\n---\n\n# 本\n\n紙の本も\n',
    );
    const { kind, facts } = readPageFile(file);
    const pages = [{ title: '写し', kind, facts, markdown: '紙の本も\n出版社:: [[会社]]' }];
    await ok(call(alice, 'POST', `${root}/import`, { pages }));
    const copy = await find('写し');
    expect(copy?.kind).toBe('class');
    // 本文に書いてある「名前:: 値」の行も、欄に入る。
    expect(copy && (await markdownOf(copy))).toBe(
      file.replace('---\n\n# 本', '出版社: "[[会社]]"\n---\n\n# 写し'),
    );
  });

  it('50件を超えても、全部入る', async () => {
    const pages = Array.from({ length: 100 }, (_, n) => ({ title: `p${n}`, markdown: `${n}` }));
    await ok(call(alice, 'POST', `${root}/import`, { pages }));
    await ok(call(alice, 'POST', `${root}/import`, { pages: [{ title: 'last', markdown: 'x' }] }));
    const response = await rawRequest(`/api${root}/export`, {
      headers: { Authorization: `Bearer ${await signToken(alice)}` },
    });
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(files)).toHaveLength(101);
  });
});

describe('ユーザー名', () => {
  it('表示名から自動で決まり、変えても、前の名前は自分のもののまま', async () => {
    expect(me.username).toBe('alice');
    const change = (username: string) => call<Me>(alice, 'PATCH', '/account', { username });
    expect(await ok(change('ありす'))).toMatchObject({ username: 'ありす' });
    const members = await ok(call<Member[]>(alice, 'GET', `${root}/members`));
    expect(members[0]?.usernames).toEqual(['ありす', 'alice']);
    expect(await ok(change('Alice'))).toMatchObject({ username: 'Alice' });

    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
    await ok(call(bob, 'POST', '/invites/accept', { token }));
    // 使ったことのある名前も、大文字や全角が違うだけの名前も、ほかの人には渡さない。
    for (const username of ['ありす', 'alice', 'ＡＬＩＣＥ']) {
      await expectError(call(bob, 'PATCH', '/account', { username }), 409, 'username_taken');
    }
    const namesake = { ...carol, name: 'alice' };
    const again = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
    await ok(call(namesake, 'POST', '/invites/accept', { token: again.token }));
    expect((await ok(call<Me>(namesake, 'POST', '/session'))).username).toBe('alice2');
  });
});
