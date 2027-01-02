import {
  type NoteClass,
  type NoteList,
  type NoteSummary,
  PRESET_CLASSES,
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
  queue,
  useApi,
} from '../../../app/test/setup.ts';
import { runDueAgents } from '../../worker/src/turns.ts';

useApi();

let root: string;
let me: Me;
beforeEach(async () => {
  me = await ok(call<Me>(alice, 'POST', '/session'));
  root = `/projects/${(await createBlankProject(alice, 'Notes')).slug}`;
});

const TITLES = PRESET_CLASSES.map(({ title }) => title);
const available = () => ok(call<string[]>(alice, 'GET', `${root}/preset-classes`));
const choose = (title: string) =>
  ok(call<NoteClass | null>(alice, 'POST', `${root}/preset-classes`, { title }));
const add = (title: string, markdown: string, kind = 'note') =>
  ok(call(alice, 'POST', `${root}/import`, { notes: [{ title, markdown, kind }] }));
const find = async (title: string) => {
  const query = new URLSearchParams({ title });
  const note = await ok(call<NoteSummary | null>(alice, 'GET', `${root}/note-by-title?${query}`));
  if (!note) throw new Error(`「${title}」がありません`);
  return note;
};
const markdownOf = async (title: string) => {
  const { rows } = await database.pool.query(
    `select markdown from note_snapshots where note_id = $1 order by seq desc limit 1`,
    [(await find(title)).id],
  );
  return rows[0]?.markdown;
};
const listed = async () => {
  const { notes } = await ok(call<NoteList>(alice, 'GET', `${root}/notes`));
  return notes.map(({ title, kind }) => `${title}（${kind}）`);
};

describe('最初から用意してあるクラス', () => {
  it('選ぶまで何も増えず、選んだものだけが、決めたとおりのクラスのノートになる', async () => {
    expect(await available()).toEqual(TITLES);
    expect(await listed()).toEqual([]);

    for (const { title, properties } of PRESET_CLASSES) {
      const added = await choose(title);
      expect(added?.title).toBe(title);
      // 使えない名前や、欄に入らない値が混じっていれば、ここで減る。
      expect(added?.properties.map(({ name, value }) => ({ name, value }))).toEqual(properties);
    }
    expect((await listed()).toSorted()).toEqual(
      TITLES.map((title) => `${title}（class）`).toSorted(),
    );
    expect(await available()).toEqual([]);
    expect(await markdownOf('本')).toContain('型に「本」を選んだノート');
  });

  it('もう一度選んでも、書き換えたあとのクラスを変えない', async () => {
    await choose('本');
    const { id } = await find('本');
    const update = documentOf('ISBN:: 文字\n\n自分で書いた説明');
    await appendUpdate(database.db, id, update, me.id);
    await indexNote(database.db, id);
    const before = await markdownOf('本');
    const again = await choose('本');
    expect(again?.properties.map(({ name }) => name)).toContain('ISBN');
    expect(await markdownOf('本')).toBe(before);
    expect(await listed()).toEqual(['本（class）']);
  });

  it('同じ名前のノートがあれば出さず、選んでも手を付けない', async () => {
    await add('本', '読みたい本のメモ');
    await add('ＷＥＢ記事', '著者:: 文字', 'class');
    expect(await available()).toEqual(['人物', '会議']);
    expect(await choose('本')).toBeNull();
    expect(await choose('Web記事')).toMatchObject({
      title: 'ＷＥＢ記事',
      properties: [{ name: '著者', value: '文字' }],
    });
    expect((await find('本')).kind).toBe('note');
    expect(await markdownOf('本')).toBe('読みたい本のメモ');
  });

  it('改名したら、前の名前では出さない。消したら、また選べる', async () => {
    await choose('本');
    const { id } = await find('本');
    await ok(call(alice, 'PATCH', `${root}/notes/${id}`, { title: '書籍' }));
    expect(await available()).not.toContain('本');
    expect((await choose('本'))?.title).toBe('書籍');
    await ok(call(alice, 'DELETE', `${root}/notes/${id}`));
    expect(await available()).toEqual(TITLES);
  });

  it('型として使われている名前は出さない。ただのリンクなら出す', async () => {
    await add('銀河鉄道の夜', '型:: [[本]]\n著者:: [[人物]]\n[[会議]]で話した');
    expect(await available()).toEqual(['人物', 'Web記事', '会議']);
  });

  it('用意していない名前と、参加していない人は断る', async () => {
    const path = `${root}/preset-classes`;
    await expectError(call(alice, 'POST', path, { title: '映画' }), 400, 'bad_request');
    await expectError(call(null, 'GET', path), 401, 'unauthenticated');
    await expectError(call(bob, 'POST', path, { title: '本' }), 403, 'invite_required');
    expect(await listed()).toEqual([]);
  });

  it('クラスを作っただけでは、AIは働かない', async () => {
    const agent = await ok(
      call<NoteSummary>(alice, 'POST', `${root}/notes`, { title: '司書', kind: 'agent' }),
    );
    const text = 'いつ:: [[本]]にノートが追加されたら\n\n書誌を埋める';
    await appendUpdate(database.db, agent.id, documentOf(text), me.id);
    await indexNote(database.db, agent.id);
    await ok(
      call(alice, 'POST', `${root}/notes/${agent.id}/agent/approve`, {
        text,
        webSearch: false,
        fillsProperties: true,
        timeZone: 'Asia/Tokyo',
      }),
    );
    for (const title of TITLES) await choose(title);
    const tick = async () => {
      await database.pool.query("update notes set updated_at = updated_at - interval '1 day'");
      return runDueAgents(asking);
    };
    expect(await tick()).toBe(0);
    expect(queue.runs).toEqual([]);
    // 型を付けたノートでは、これまでどおり働く。
    const book = await ok(
      call<NoteSummary>(alice, 'POST', `${root}/notes`, { title: '銀河鉄道の夜' }),
    );
    await appendUpdate(database.db, book.id, documentOf('型:: [[本]]'), me.id);
    await indexNote(database.db, book.id);
    expect(await tick()).toBe(1);
  });
});
