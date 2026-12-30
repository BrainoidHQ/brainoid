import type { NoteCollection, NoteList, NoteSummary } from '@brainoid/contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { findUnsearchable, indexNote } from '../src/notes/indexing.ts';
import { alice, call, createBlankProject, database, ok, useApi } from './setup.ts';

useApi();

let root: string;
beforeEach(async () => {
  await ok(call(alice, 'POST', '/session'));
  root = `/projects/${(await createBlankProject(alice, 'Notes')).slug}`;
});

const add = (notes: Record<string, string>) =>
  ok(
    call(alice, 'POST', `${root}/import`, {
      notes: Object.entries(notes).map(([title, markdown]) => ({ title, markdown })),
    }),
  );
async function setKind(title: string, kind: string) {
  const query = new URLSearchParams({ title });
  const note = await ok(call<NoteSummary>(alice, 'GET', `${root}/note-by-title?${query}`));
  await ok(call(alice, 'PATCH', `${root}/notes/${note.id}`, { kind }));
}
const covers = async () => {
  const { notes } = await ok(call<NoteList>(alice, 'GET', `${root}/notes`));
  return Object.fromEntries(notes.map((note) => [note.title, note.cover]));
};
const image = (name: string) => `https://img.example/${name}`;

describe('カバー画像', () => {
  it('クラスで上に決めた画像の欄、ほかの画像の欄、本文の最初の画像の順に選ぶ', async () => {
    await add({
      本: '表紙:: 画像\n帯:: 画像\n著者:: [[人物]]',
      // 書いた順は、クラスの順と違う。
      両方: `型:: [[本]]\n帯:: ![](${image('band.png')})\n表紙:: ![](${image('cover?id=1')})`,
      帯だけ: `型:: [[本]]\n挿絵:: ![](${image('inside.png')})\n帯:: ![](${image('band.png')})`,
      欄にない: `型:: [[本]]\n著者:: [[宮沢賢治]]\n\n文\n図は![](${image('a.png')})と![](${image('b.png')})`,
      型がない: `写真:: ![](${image('photo.png')})\n\n![](${image('a.png')})`,
      画像がない: '型:: [[本]]\n\n文',
    });
    await setKind('本', 'class');
    expect(await covers()).toEqual({
      本: null,
      両方: image('cover?id=1'),
      帯だけ: image('band.png'),
      欄にない: image('a.png'),
      型がない: image('photo.png'),
      画像がない: null,
    });
  });

  it('型のノートの一覧にも、まとめ方に関わらず付く', async () => {
    await add({
      本: '表紙:: 画像\n著者:: [[人物]]',
      画像がない: '型:: [[本]]\n著者:: [[宮沢賢治]]',
      表紙がある: `型:: [[本]]\n表紙:: ![](${image('cover')})\n著者:: [[宮沢賢治]] [[藤原嘉藤治]]`,
    });
    await setKind('本', 'class');
    const collect = async (title: string, by = '') => {
      const query = new URLSearchParams({ title, by });
      const found = await ok(call<NoteCollection>(alice, 'GET', `${root}/collection?${query}`));
      return found.groups.map((group) => [
        group.title,
        Object.fromEntries(group.notes.map((note) => [note.title, note.cover])),
      ]);
    };
    const both = { 表紙がある: image('cover'), 画像がない: null };
    const byAuthor = [
      ['宮沢賢治', both],
      ['藤原嘉藤治', { 表紙がある: image('cover') }],
    ];
    expect(await collect('本')).toEqual([[null, both]]);
    expect(await collect('本', '著者')).toEqual(byAuthor);
    expect(await collect('著者')).toEqual(byAuthor);
  });

  it('リンク、コードの中、httpの画像は、カバーにしない', async () => {
    await add({
      リンク: `表紙:: ${image('a.png')}\n\n[図](${image('b.png')}) ${image('c.png')}`,
      コード: `\`![](${image('a.png')})\`\n\`\`\`\n![](${image('a.png')})\n\`\`\``,
      http: '表紙:: ![](http://img.example/a.png)\n\n![](http://img.example/b.png)',
      文の中: `表紙:: 青い![](${image('a.png')})`,
    });
    expect(await covers()).toEqual({ リンク: null, コード: null, http: null, 文の中: null });
  });

  it('画像だけの欄は、書き出しに名前だけを残さない', async () => {
    await add({ こころ: `型:: [[本]]\n表紙:: ![](${image('a.png')})\n著者:: [[夏目漱石]]` });
    const { notes } = await ok(call<NoteList>(alice, 'GET', `${root}/notes`));
    expect(notes[0]?.excerpt).toBe('型:: 本 著者:: 夏目漱石');
  });

  it('前からあるノートは、起動したときの作り直しで入る', async () => {
    await add({ 前から: `![](${image('a.png')})`, 画像がない: '文' });
    await database.pool.query('update notes set image = null');
    await database.pool.query(
      `update note_search set seq = -1 where body like '%https://%'`, // 0007_covers.sqlと同じ
    );
    const ids = await findUnsearchable(database.db);
    expect(ids).toHaveLength(1);
    for (const id of ids) await indexNote(database.db, id);
    expect(await findUnsearchable(database.db)).toEqual([]);
    expect(await covers()).toEqual({ 前から: image('a.png'), 画像がない: null });
  });
});
