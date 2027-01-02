import type {
  CreatedInvite,
  DeletedNote,
  ImportResult,
  Member,
  NoteList,
  NoteOrigin,
  NoteSummary,
  NoteVersion,
  NoteVersionContent,
  SearchPage,
} from '@brainoid/notes-contract';
import { indexNote, rewriteOldLinks } from '@brainoid/notes-core';
import { type FactsStore, parseMarkdown, readNoteFile } from '@brainoid/notes-document';
import { $setLines } from '@brainoid/notes-document/server';
import { type Me, WITHDRAWN_NAME } from '@brainoid/shared-contract';
import { strFromU8, unzipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { purgeExpired } from '../../../app/src/parts/purging.ts';
import {
  alice,
  bob,
  call,
  carol,
  createBlankProject,
  database,
  expectError,
  ok,
  type Person,
  rawRequest,
  signToken,
  useApi,
} from '../../../app/test/setup.ts';
import { editNote } from '../../core/src/notes/edit.ts';

useApi();

let root: string;
let me: Me;
beforeEach(async () => {
  me = await ok(call<Me>(alice, 'POST', '/session'));
  const project = await createBlankProject(alice, 'Notes');
  root = `/projects/${project.slug}`;
});

const create = (title: string) => ok(call<NoteSummary>(alice, 'POST', `${root}/notes`, { title }));
const list = async () => (await ok(call<NoteList>(alice, 'GET', `${root}/notes`))).notes;
const find = (title: string) =>
  ok(
    call<NoteSummary | null>(
      alice,
      'GET',
      `${root}/note-by-title?title=${encodeURIComponent(title)}`,
    ),
  );
const write = (note: NoteSummary, markdown: string) =>
  editNote(database.db, note.id, me.id, () => $setLines(parseMarkdown(markdown)));
/** タイトルの下の欄を書き換える。 */
const fill = (note: NoteSummary, edit: (facts: FactsStore) => void) =>
  editNote(database.db, note.id, me.id, () => {}, edit);
/** 書き出したファイル。 */
const fileOf = async (note: NoteSummary) => {
  const response = await rawRequest(`/api${root}/notes/${note.id}/markdown`, {
    headers: { Authorization: `Bearer ${await signToken(alice)}` },
  });
  return response.text();
};
/** 書き出したファイルの、本文だけ。 */
const markdownOf = async (note: NoteSummary) => readNoteFile(await fileOf(note)).rest;
const rename = (note: NoteSummary, title: string) =>
  call<NoteSummary>(alice, 'PATCH', `${root}/notes/${note.id}`, { title });
const versions = (note: NoteSummary) =>
  ok(call<NoteVersion[]>(alice, 'GET', `${root}/notes/${note.id}/versions`));

describe('ノート', () => {
  it('タイトルだけで作れて、大文字と小文字や空白が違っても、同じノートになる', async () => {
    const note = await create('TypeScript メモ');
    expect(note).toMatchObject({ title: 'TypeScript メモ', excerpt: '' });
    expect((await create('typescript　メモ')).id).toBe(note.id);
    expect((await find('TYPESCRIPT メモ'))?.id).toBe(note.id);
    expect(await list()).toHaveLength(1);
  });

  it('同時に作っても、1つになる', async () => {
    const made = await Promise.all(Array.from({ length: 6 }, () => create('会議')));
    expect(new Set(made.map((note) => note.id)).size).toBe(1);
  });

  it('使えないタイトルを断る', async () => {
    for (const title of ['', '  ', 'a[b', '.', '..', '/etc', 'a.icon', 'あ'.repeat(201)]) {
      await expectError(call(alice, 'POST', `${root}/notes`, { title }), 400, 'bad_request');
    }
  });

  it('参加していない人には、どの操作も「ない」と答える', async () => {
    const note = await create('秘密');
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
      await expectError(call(bob, method, `${bobs}/notes/${note.id}${path}`), 404, 'not_found');
    }
    await expectError(call(alice, 'GET', `${bobs}/notes`), 404, 'not_found');
    await expectError(call(carol, 'GET', `${root}/notes`), 403, 'invite_required');
    await expectError(call(null, 'GET', `${root}/notes`), 401, 'unauthenticated');
  });

  it('新しく書いた順に並び、100件ずつ、抜けも重なりもなく読める', async () => {
    const titles = Array.from({ length: 250 }, (_, n) => `ノート${n}`);
    await database.pool.query(
      `insert into notes (id, project_id, title, title_key, format, updated_at)
       select gen_random_uuid(), (select id from projects), t, t, 1, now() - (n / 7) * interval '1 microsecond'
       from unnest($1::text[]) with ordinality as x(t, n)`,
      [titles],
    );
    const seen: string[] = [];
    let after = '';
    do {
      const page: NoteList = await ok(call(alice, 'GET', `${root}/notes?after=${after}`));
      seen.push(...page.notes.map((note) => note.title));
      after = encodeURIComponent(page.next ?? '');
    } while (after);
    expect(seen).toHaveLength(250);
    expect(new Set(seen).size).toBe(250);
    await expectError(
      call(alice, 'GET', `${root}/notes?after=${encodeURIComponent("x'/y")}`),
      400,
      'bad_request',
    );
  });

  it('開いても何もないリンクを見分けられる。ほかのノートが指していれば、一覧が出るので「ある」', async () => {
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

describe('ノートの種類', () => {
  const change = (note: NoteSummary, changes: object) =>
    call<NoteSummary>(alice, 'PATCH', `${root}/notes/${note.id}`, changes);

  it('何も選ばなければ、ただのノート。あとから変えられ、一覧と検索でも見分けられる', async () => {
    const note = await create('本');
    expect(note.kind).toBe('note');
    await write(note, '著者:: [[人物]]');
    expect(await ok(change(note, { kind: 'class' }))).toMatchObject({ title: '本', kind: 'class' });
    expect(await ok(change(note, { kind: 'class' }))).toMatchObject({ kind: 'class' });
    expect(await list()).toMatchObject([{ title: '本', kind: 'class' }]);
    const { results } = await ok(
      call<SearchPage>(alice, 'GET', `${root}/search?q=${encodeURIComponent('著者')}`),
    );
    expect(results).toMatchObject([{ title: '本', kind: 'class' }]);
    // 本文には触らないので、履歴も増えない。
    expect(await versions(note)).toHaveLength(1);
    expect(await ok(change(note, { title: '書籍', kind: 'note' }))).toMatchObject({
      title: '書籍',
      kind: 'note',
    });
  });

  it('作るときにも選べる。すでにあるノートの種類は変えない', async () => {
    const make = (kind: string) =>
      call<NoteSummary>(alice, 'POST', `${root}/notes`, { title: 'ニュース係', kind });
    expect((await ok(make('agent'))).kind).toBe('agent');
    expect((await ok(make('class'))).kind).toBe('agent');
    await expectError(make('admin'), 400, 'bad_request');
    const note = await create('ニュース係');
    await expectError(change(note, { kind: 'admin' }), 400, 'bad_request');
    await expectError(change(note, {}), 400, 'bad_request');
  });
});

describe('本文の反映', () => {
  it('書き出し、リンク、履歴ができる', async () => {
    const note = await create('読書');
    await write(
      note,
      '**よかった** 本 [[alice.icon]]\n[[猫]]\n`[[コード]]` [例](https://example.com)',
    );
    await fill(note, (facts) => facts.add('著者', ['[[夏目漱石]]']));
    const [row] = await list();
    expect(row?.excerpt).toBe('よかった 本 猫 コード 例');
    const { rows } = await database.pool.query(
      'select target_key, relation_key from links order by position',
    );
    expect(rows).toEqual([
      { target_key: '夏目漱石', relation_key: '著者' },
      { target_key: '猫', relation_key: '' },
    ]);
    expect(await versions(note)).toMatchObject([{ names: ['alice'] }]);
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
    const notes = Array.from({ length: 30 }, (_, n) => ({
      title: `元${n}`,
      markdown: '[[古い]]',
      updatedAt: '2020-01-01T00:00:00.000Z',
    }));
    await ok(call(alice, 'POST', `${root}/import`, { notes }));
    await ok(rename(target, '新しい'));
    const left = async () =>
      (await database.pool.query("select 1 from links where target_key = '古い'")).rowCount;
    expect(await left()).toBe(10);
    expect(await rewriteOldLinks(database.db, 50)).toBe(10);
    expect(await left()).toBe(0);
    expect(await rewriteOldLinks(database.db, 50)).toBe(0);
    expect((await list()).at(-1)?.updatedAt).toBe('2020-01-01T00:00:00.000Z');
  });

  it('改名して空いた名前で、新しいノートを作れる。以後のリンクは新しいほうを指す', async () => {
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
    const note = await create('A');
    await create('B');
    await expectError(rename(note, 'b'), 409, 'title_taken');
    await ok(rename(note, 'C'));
    await ok(rename(note, 'A'));
    expect(await find('C')).toMatchObject({ id: note.id, title: 'A' });
    expect(await find('A')).toMatchObject({ id: note.id, title: 'A' });
  });

  it('前の版に戻せて、戻す前の内容も残る', async () => {
    const note = await create('履歴');
    await write(note, '1つめ');
    await database.pool.query("update note_snapshots set started_at = now() - interval '1 hour'");
    await write(note, '2つめ');
    const before = await versions(note);
    expect(before).toHaveLength(2);
    const oldest = before.at(-1) as NoteVersion;
    const path = `${root}/notes/${note.id}/versions/${oldest.id}`;
    expect((await ok(call<NoteVersionContent>(alice, 'GET', path))).markdown).toBe('1つめ');
    await ok(call(alice, 'POST', `${path}/restore`));
    expect(await markdownOf(note)).toBe('1つめ');
    const contents = await Promise.all(
      (await versions(note)).map(async ({ id }) => {
        const version = `${root}/notes/${note.id}/versions/${id}`;
        return (await ok(call<NoteVersionContent>(alice, 'GET', version))).markdown;
      }),
    );
    expect(contents).toEqual(['1つめ', '2つめ', '1つめ']);
  });

  it('欄も履歴に残り、前の版に戻せる', async () => {
    const note = await create('本');
    await write(note, 'あ');
    await fill(note, (facts) => {
      facts.setType('漫画');
      facts.add('著者', ['A']);
    });
    await database.pool.query("update note_snapshots set started_at = now() - interval '1 hour'");
    await fill(note, (facts) => {
      facts.setType('本');
      facts.add('出版社', ['B']);
    });
    const oldest = (await versions(note)).at(-1) as NoteVersion;
    const path = `${root}/notes/${note.id}/versions/${oldest.id}`;
    const facts = { type: '漫画', properties: [{ name: '著者', values: ['A'] }] };
    expect((await ok(call<NoteVersionContent>(alice, 'GET', path))).facts).toEqual(facts);
    await ok(call(alice, 'POST', `${path}/restore`));
    expect(readNoteFile(await fileOf(note)).facts).toEqual(facts);
  });

  it('10分以内の編集は、1つの版にまとまる', async () => {
    const note = await create('まとめ');
    for (const text of ['a', 'b', 'c']) await write(note, text);
    expect(await versions(note)).toHaveLength(1);
  });
});

describe('作った人', () => {
  const origin = async (title: string, who = alice) => {
    const note = await find(title);
    return ok(call<NoteOrigin>(who, 'GET', `${root}/notes/${note?.id}/origin`));
  };

  it('手で作ったノートも、取り込んだノートも、だれが、いつ作ったかがわかる', async () => {
    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
    await ok(call(bob, 'POST', '/invites/accept', { token }));
    await ok(call(bob, 'POST', `${root}/notes`, { title: '会議' }));
    // 同じタイトルで作ろうとしても、先に作った人のまま。
    await ok(call(alice, 'POST', `${root}/notes`, { title: '会議' }));
    expect(await origin('会議')).toMatchObject({ by: 'person', name: 'bob' });

    const createdAt = '2020-01-02T03:04:05.000Z';
    const notes = [{ title: '昔のメモ', markdown: 'あ', createdAt }];
    await ok(call(alice, 'POST', `${root}/import`, { notes }));
    expect(await origin('昔のメモ', bob)).toEqual({ by: 'import', name: 'alice', createdAt });

    await ok(call(bob, 'DELETE', '/account'));
    expect(await origin('会議')).toMatchObject({ by: 'person', name: WITHDRAWN_NAME });
  });
});

describe('削除', () => {
  it('30日以内なら戻せる。同じタイトルの新しいノートがあれば、先に知らせる', async () => {
    const note = await create('消す');
    await ok(call(alice, 'DELETE', `${root}/notes/${note.id}`));
    expect(await list()).toEqual([]);
    expect(await find('消す')).toBeNull();
    await expectError(call(alice, 'GET', `${root}/notes/${note.id}`), 404, 'not_found');
    const deleted = await ok(call<DeletedNote[]>(alice, 'GET', `${root}/deleted-notes`));
    expect(deleted).toMatchObject([{ id: note.id, title: '消す' }]);

    const newer = await create('消す');
    expect(newer.id).not.toBe(note.id);
    const restore = () => call<NoteSummary>(alice, 'POST', `${root}/notes/${note.id}/restore`);
    await expectError(restore(), 409, 'title_taken');
    await ok(rename(newer, '別の名前'));
    expect(await ok(restore())).toMatchObject({ id: note.id });
  });

  it('30日過ぎたノートと古い履歴は消えるが、今の本文は残る', async () => {
    const gone = await create('消える');
    const kept = await create('残る');
    await write(kept, '古い版');
    await database.pool.query("update note_snapshots set started_at = now() - interval '1 hour'");
    await write(kept, '今の本文');
    await ok(call(alice, 'DELETE', `${root}/notes/${gone.id}`));
    const later = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
    expect(await purgeExpired(database.db, new Date())).toMatchObject({ notes: 0, updates: 0 });
    expect(await purgeExpired(database.db, later)).toMatchObject({
      notes: 1,
      versions: 1,
      updates: 2,
    });
    expect(await markdownOf(kept)).toBe('今の本文');
    await write(kept, '続き');
    expect(await markdownOf(kept)).toBe('続き');
  });

  it('まだ写しに入っていない更新は、どれだけ古くても消さない', async () => {
    const note = await create('未反映');
    await write(note, '本文');
    await database.pool.query('delete from note_snapshots');
    await database.pool.query('update notes set indexed_seq = 0');
    const later = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
    expect(await purgeExpired(database.db, later)).toMatchObject({ updates: 0 });
    await indexNote(database.db, note.id);
    expect(await markdownOf(note)).toBe('本文');
  });
});

describe('取り込みと書き出し', () => {
  const exportFiles = async (): Promise<Record<string, string>> => {
    const response = await rawRequest(`/api${root}/export`, {
      headers: { Authorization: `Bearer ${await signToken(alice)}` },
    });
    expect(response.headers.get('Content-Type')).toBe('application/zip');
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    return Object.fromEntries(Object.entries(files).map(([name, file]) => [name, strFromU8(file)]));
  };

  it('まとめて入れて、同じものを取り出せる。2回目は増えない', async () => {
    const notes = [
      { title: 'A/B: テスト?', markdown: '- 1\n- 2', updatedAt: '2020-01-02T03:04:05.000Z' },
      { title: 'a/b_ テスト_', markdown: '**別のノート**' },
      { title: '空', markdown: '' },
    ];
    const send = () => ok(call<ImportResult>(alice, 'POST', `${root}/import`, { notes }));
    expect(await send()).toEqual({ created: 3, skipped: [], tooLong: [] });
    expect(await send()).toEqual({
      created: 0,
      skipped: notes.map((note) => note.title),
      tooLong: [],
    });
    expect((await list()).at(-1)).toMatchObject({ updatedAt: '2020-01-02T03:04:05.000Z' });

    const { 'index.md': index = '', ...files } = await exportFiles();
    const names = Object.keys(files);
    expect(names).toHaveLength(3);
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(3);
    for (const name of names) {
      expect(name).not.toMatch(/[\\/:*?"<>|]/);
      const path = name.replace(/[ ()]/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`);
      expect(index).toContain(`](${path})`);
    }
    // 取り出したものを、そのまま入れ直せる。
    const read = Object.values(files).map((file) => readNoteFile(file));
    expect(read.map(({ title, rest }) => [title, rest]).sort()).toEqual([
      ['A/B: テスト?', '- 1\n- 2'],
      ['a/b_ テスト_', '**別のノート**'],
      ['空', ''],
    ]);
  });

  it('zipに書けない日付のノートがあっても、書き出せる', async () => {
    const dates = ['1970-01-01T00:00:00.000Z', '2150-01-01T00:00:00.000Z'];
    const notes = dates.map((updatedAt) => ({ title: updatedAt, markdown: '本文', updatedAt }));
    await ok(call(alice, 'POST', `${root}/import`, { notes }));
    const files = Object.values(await exportFiles());
    for (const date of dates) {
      expect(files.filter((file) => readNoteFile(file).title === date)).toHaveLength(1);
    }
  });

  it('zipは、OKFの形になる。リンクは、相手のファイルに着く', async () => {
    const book = await create('A/B');
    await create('a_b');
    await create('index');
    const old = await create('旧名');
    await write(book, '[[a_b]] [[A:B]] [[Index]] [[旧名]] `[[a_b]]`');
    await fill(book, (facts) => {
      facts.setType('本');
      facts.add('著者', ['[[宮沢賢治]]']);
      facts.add('description', ['[[a_b]]の本']);
    });
    await ok(call(alice, 'PATCH', `${root}/notes/${old.id}`, { title: '新名' }));
    // 書き換えを待っている、古い名前のリンクが残っていても、今の名前のファイルにつなぐ。
    await write(book, '[[a_b]] [[A:B]] [[Index]] [[旧名]] `[[a_b]]`');

    const files = await exportFiles();
    expect(Object.keys(files).sort()).toEqual(
      ['A_B.md', 'a_b (2).md', 'index.md', 'index_.md', '新名.md'].sort(),
    );
    // まだないノートへのリンクも、似た名前のノートには着かない。
    expect(files['A_B.md']).toContain(
      '\n[a\\_b](a_b%20%282%29.md) [A:B](A_B%20%283%29.md) [Index](index_.md) [新名](新名.md) `[[a_b]]`\n',
    );
    expect(files['A_B.md']).toContain('\n\n# プロパティ\n\n- 著者: [宮沢賢治](宮沢賢治.md)\n');
    expect(files['index.md']).toMatch(/^---\nokf_version: "0\.3"\ntitle: Notes\n---\n\n# 本\n/);
    expect(files['index.md']).toContain(
      '\n- [A/B](A_B.md) - [a\\_b](a_b%20%282%29.md)の本\n\n# ノート\n\n',
    );
  });

  it('いまの内容を、だれが書いたかを付ける', async () => {
    const generated = async (note: NoteSummary) =>
      (await fileOf(note)).match(/^generated: \{ by: "(.*)", at: "(.*)" \}$/m)?.slice(1);
    const note = await create('人');
    expect(await generated(note)).toBeUndefined();
    await write(note, '書いた');
    const { updatedAt } = (await find('人')) as NoteSummary;
    expect(await generated(note)).toEqual([`human:${me.username}`, updatedAt]);

    const at = '2020-01-02T03:04:05.000Z';
    const notes = [{ title: '取り込み', markdown: 'もとの文章', updatedAt: at }];
    await ok(call(alice, 'POST', `${root}/import`, { notes }));
    const imported = (await find('取り込み')) as NoteSummary;
    expect(await generated(imported)).toEqual(['process:brainoid-notes-import', at]);
    await write(imported, '直した');
    expect((await generated(imported))?.[0]).toBe(`human:${me.username}`);

    // 人とAIが続けて書いたときは、人だけが書いたものと取り違えないように、AIとする。
    await database.pool.query('update note_snapshots set with_ai = true');
    await database.pool.query('update notes set is_provisional = true');
    expect((await generated(imported))?.[0]).toBe('brainoid-notes/ai');
    expect(await fileOf(imported)).toContain('\nstatus: draft\n');
  });

  it('種類も、書き出して取り込むと戻る', async () => {
    const note = await create('本');
    await write(note, '紙の本も');
    await fill(note, (facts) => {
      facts.setType('もの');
      facts.add('著者', ['[[人物]]', '[[団体]]']);
    });
    await ok(call(alice, 'PATCH', `${root}/notes/${note.id}`, { kind: 'class' }));
    const file = await fileOf(note);
    expect(file.replace(/\ngenerated: .*/, '')).toBe(
      '---\ntype: もの\ntitle: 本\nx-brainoid-kind: class\n著者:\n  - "[[人物]]"\n  - "[[団体]]"\n---\n\n' +
        '紙の本も\n\n# プロパティ\n\n- 著者: [人物](人物.md)、[団体](団体.md)\n',
    );
    const { title, kind, facts, rest } = readNoteFile(file);
    expect([title, rest]).toEqual(['本', '紙の本も']);
    const notes = [{ title: '写し', kind, facts, markdown: '紙の本も\n出版社:: [[会社]]' }];
    await ok(call(alice, 'POST', `${root}/import`, { notes }));
    const copy = await find('写し');
    expect(copy?.kind).toBe('class');
    // 本文に書いてある「名前:: 値」の行も、欄に入る。
    expect(copy && readNoteFile(await fileOf(copy))).toEqual({
      title: '写し',
      kind,
      facts: {
        ...facts,
        properties: [...facts.properties, { name: '出版社', values: ['[[会社]]'] }],
      },
      rest,
    });
  });

  it('50件を超えても、全部入る', async () => {
    const notes = Array.from({ length: 100 }, (_, n) => ({ title: `p${n}`, markdown: `${n}` }));
    await ok(call(alice, 'POST', `${root}/import`, { notes }));
    await ok(call(alice, 'POST', `${root}/import`, { notes: [{ title: 'last', markdown: 'x' }] }));
    const files = await exportFiles();
    expect(Object.keys(files)).toHaveLength(102);
    expect(files['index.md']?.match(/^- /gm)).toHaveLength(101);
  });
});

describe('ユーザー名', () => {
  const change = (who: Person, username: string) =>
    call<Me>(who, 'PATCH', '/account', { username });

  it('最初は本名とは関係のない名前で、変えても、前の名前は自分のもののまま', async () => {
    const first = me.username;
    expect(first).toMatch(/^user-[a-z0-9]{6}$/);
    expect(await ok(change(alice, 'alice'))).toMatchObject({ username: 'alice' });
    expect(await ok(change(alice, 'ありす'))).toMatchObject({ username: 'ありす' });
    const members = await ok(call<Member[]>(alice, 'GET', `${root}/members`));
    expect(members[0]?.usernames).toEqual(['ありす', 'alice', first]);
    expect(await ok(change(alice, 'Alice'))).toMatchObject({ username: 'Alice' });

    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
    await ok(call(bob, 'POST', '/invites/accept', { token }));
    // 使ったことのある名前も、大文字や全角が違うだけの名前も、ほかの人には渡さない。
    for (const username of ['ありす', 'alice', 'ＡＬＩＣＥ']) {
      await expectError(change(bob, username), 409, 'username_taken');
    }
  });

  it('運営する人や、全員への呼びかけに見える名前は、運営する人しか使えない', async () => {
    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
    await ok(call(bob, 'POST', '/invites/accept', { token }));
    const reserved = ['admin', 'ＡＤＭＩＮ', '_ad-min_', 'Brainoid', 'brainoid-support', 'ádmin'];
    for (const username of [
      ...reserved,
      '運営',
      '運営事務局',
      '公式アカウント',
      '管理者',
      '全員',
    ]) {
      await expectError(change(bob, username), 400, 'bad_request');
    }
    for (const username of ['badminton', '管理栄養士', 'allison']) await ok(change(bob, username));
    expect(await ok(change(alice, '運営'))).toMatchObject({ username: '運営' });
  });
});
