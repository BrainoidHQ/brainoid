import {
  type CreatedInvite,
  MEMO_MAX,
  type NoteKind,
  type NoteSummary,
  type SavedPage,
} from '@brainoid/notes-contract';
import { appendUpdate, indexNote } from '@brainoid/notes-core';
import type { Me } from '@brainoid/shared-contract';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  alice,
  asking,
  bob,
  call,
  createBlankProject,
  database,
  documentOf,
  expectError,
  ok,
  type Person,
  queue,
  useApi,
} from '../../../app/test/setup.ts';
import { runDueAgents } from '../../worker/src/turns.ts';

/** Webのページを、「Web記事」のノートとして保存する。 */

useApi();

let root: string;
let me: Me;
beforeEach(async () => {
  me = await ok(call<Me>(alice, 'POST', '/session'));
  root = `/projects/${(await createBlankProject(alice, 'Notes')).slug}`;
});

const URL_A = 'https://example.com/a';
const save = (page: object = {}, who: Person = alice) =>
  call<SavedPage>(who, 'POST', `${root}/pages`, { url: URL_A, title: '題名', memo: '', ...page });
const look = (url: string) =>
  ok(call<NoteSummary | null>(alice, 'GET', `${root}/pages?${new URLSearchParams({ url })}`));

async function write(title: string, markdown = '', kind: NoteKind = 'note') {
  const note = await ok(call<NoteSummary>(alice, 'POST', `${root}/notes`, { title, kind }));
  if (markdown) await appendUpdate(database.db, note.id, documentOf(markdown), me.id);
  return note;
}
const titles = async () =>
  (
    await database.pool.query<{ title: string }>(
      'select title from notes where deleted_at is null order by created_at, title',
    )
  ).rows.map(({ title }) => title);
/** 型と欄も含めた、いまの中身。 */
async function read({ id }: Pick<NoteSummary, 'id'>) {
  await indexNote(database.db, id);
  const { rows } = await database.pool.query(
    'select facts, markdown from note_snapshots where note_id = $1 order by seq desc limit 1',
    [id],
  );
  return rows[0];
}

describe('新しく保存する', () => {
  it('型が「Web記事」、URLの欄が埋まったノートになり、ひとことは本文に入る', async () => {
    const { note, isNew } = await ok(
      save({ url: `${URL_A}?utm_source=x`, memo: '  あとで読む\n- [ ] 2章を試す  ' }),
    );
    expect(isNew).toBe(true);
    expect(note).toMatchObject({ title: '題名', kind: 'note', isProvisional: false });
    expect(await read(note)).toEqual({
      facts: { type: 'Web記事', properties: [{ name: 'URL', values: [URL_A] }] },
      markdown: 'あとで読む\n- [ ] 2章を試す',
    });
    // クラスのノートも、選んだときと同じに用意する。
    expect(await titles()).toEqual(['Web記事', '題名']);
    const { rows } = await database.pool.query(
      "select user_ids from note_snapshots s join notes n on n.id = s.note_id where n.title = '題名'",
    );
    expect(rows).toEqual([{ user_ids: [me.id] }]);
  });

  it('ひとことがなければ、本文は空のまま', async () => {
    const { note } = await ok(save());
    expect((await read(note)).markdown).toBe('');
  });

  it('クラスの名前を変えてあれば、その名前を型にする。型の名前だけを使っていれば、クラスは作らない', async () => {
    await ok(call(alice, 'POST', `${root}/preset-classes`, { title: 'Web記事' }));
    const [{ id }] = (await database.pool.query('select id from notes')).rows;
    await ok(call(alice, 'PATCH', `${root}/notes/${id}`, { title: '記事' }));
    expect((await read((await ok(save())).note)).facts.type).toBe('記事');
    expect(await titles()).toEqual(['記事', '題名']);

    root = `/projects/${(await createBlankProject(alice, 'Other')).slug}`;
    await indexNote(database.db, (await write('前の記事', '型:: [[Web記事]]')).id);
    await ok(save({ title: '別の題名' }));
    expect(await titles()).not.toContain('Web記事');
  });

  it('使えない文字は直し、ほかのノートと重なれば、後ろにサイトの名前を付ける', async () => {
    const saveAs = async (title: string, path: string) =>
      (await ok(save({ title, url: `https://www.example.com/${path}` }))).note.title;
    await write('（速報） 本');
    expect(await saveAs('[速報] 本', '1')).toBe('（速報） 本（example.com）');
    expect(await saveAs('[速報] 本', '2')).toBe('（速報） 本（example.com 2）');
    // 改名したノートの、前の名前も避ける。
    const old = await write('前の名前');
    await ok(call(alice, 'PATCH', `${root}/notes/${old.id}`, { title: '今の名前' }));
    expect(await saveAs('前の名前', '3')).toBe('前の名前（example.com）');
    // 今日のノートなどの場所は、空いていても使わない。
    expect(await saveAs('2027年1月5日', '4')).toBe('2027年1月5日（example.com）');
    expect(await saveAs('やること', '5')).toBe('やること（example.com）');
    expect(await saveAs('Web記事', '6')).toBe('Web記事（example.com）');
  });

  it('「Web記事」にノートが追加されたら働くエージェントを、動かす', async () => {
    const text = 'いつ:: [[Web記事]]にノートが追加されたら\n\n著者を埋める';
    const agent = await write('司書', text, 'agent');
    await indexNote(database.db, agent.id);
    await ok(
      call(alice, 'POST', `${root}/notes/${agent.id}/agent/approve`, {
        text,
        webSearch: false,
        fillsProperties: true,
        timeZone: 'Asia/Tokyo',
      }),
    );
    await ok(save());
    await database.pool.query("update notes set updated_at = updated_at - interval '1 day'");
    expect(await runDueAgents(asking)).toBe(1);
    expect(queue.runs).toHaveLength(1);
  });
});

describe('同じページを、もう一度保存する', () => {
  it('新しく作らず、ひとことだけを足す。URLの細かい違いは気にしない', async () => {
    const first = await ok(save({ memo: '最初' }));
    const again = { url: 'http://www.example.com/a/?fbclid=1#point', title: '違う題名' };
    expect(await look(again.url)).toMatchObject({ id: first.note.id, title: '題名' });
    expect(await ok(save({ ...again, memo: '次' }))).toMatchObject({
      isNew: false,
      note: { id: first.note.id, title: '題名' },
    });
    expect((await read(first.note)).markdown).toBe('最初\n次');
    // 届いたかわからずに、送り直したとき。
    await ok(save({ ...again, memo: '次' }));
    expect((await read(first.note)).markdown).toBe('最初\n次');
    // ひとことがなければ、何も変わらない。題名がなくてもよい。
    const before = await look(URL_A);
    expect((await ok(save({ title: '' }))).note).toEqual(before);
    expect(await titles()).toEqual(['Web記事', '題名']);
  });

  it('自分でURLの欄に書いたノートも見つける。本文の書きかけは、そのまま残る', async () => {
    const note = await write('手で書いた記事', `url:: [記事](${URL_A})\n本文\n\n`);
    expect(await look(URL_A)).toMatchObject({ id: note.id });
    await ok(save({ memo: '**大事**' }));
    expect(await read(note)).toEqual({
      facts: { type: null, properties: [{ name: 'url', values: [`[記事](${URL_A})`] }] },
      markdown: '本文\n\n**大事**',
    });
  });

  it('違うページ、ほかの欄、削除したノート、ほかのプロジェクトのノートは、同じとみなさない', async () => {
    await ok(save({ url: 'https://example.com/b' }));
    await write('参考', `出典:: ${URL_A}`);
    const { note } = await ok(save({ title: '消す' }));
    await ok(call(alice, 'DELETE', `${root}/notes/${note.id}`));
    expect(await look(URL_A)).toBeNull();
    await ok(save());
    root = `/projects/${(await createBlankProject(alice, 'Other')).slug}`;
    expect(await look(URL_A)).toBeNull();
    expect((await ok(save())).isNew).toBe(true);
  });
});

describe('断るもの', () => {
  it('URLとタイトルとひとことを確かめ、断ったときは、何も作らない', async () => {
    for (const page of [
      { url: 'javascript:alert(1)' },
      { url: '' },
      { title: ' ' },
      { title: '題名.icon' },
      { memo: '長'.repeat(MEMO_MAX + 1) },
    ]) {
      await expectError(save(page), 400, 'bad_request');
    }
    expect(await look('ただの文字')).toBeNull();
    expect(await titles()).toEqual([]);
  });

  it('参加していない人には、見せず、保存もさせない', async () => {
    const other = `/projects/${(await createBlankProject(alice, 'Other')).slug}`;
    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${other}/invites`));
    await ok(call(bob, 'POST', '/invites/accept', { token }));
    await expectError(save({}, bob), 404, 'not_found');
    await expectError(call(bob, 'GET', `${root}/pages?url=${URL_A}`), 404, 'not_found');
    await expectError(call(null, 'POST', `${root}/pages`, {}), 401, 'unauthenticated');
  });
});
