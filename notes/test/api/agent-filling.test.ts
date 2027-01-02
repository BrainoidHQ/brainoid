import { settle as settleCost } from '@brainoid/account-core';
import type {
  Agent,
  CreatedInvite,
  NoteKind,
  NoteList,
  NoteSummary,
  UndoneRun,
} from '@brainoid/notes-contract';
import type { FindPicture, Model } from '@brainoid/notes-core';
import { appendUpdate, indexNote, loadDocument } from '@brainoid/notes-core';
import { formatFacts } from '@brainoid/notes-document';
import { readDocument } from '@brainoid/notes-document/server';
import type { Me } from '@brainoid/shared-contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { marksIn, type ScriptedModel, scripted } from '../../../app/test/ai-tools.ts';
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
import { editNote } from '../../core/src/notes/edit.ts';
import { runDueAgents } from '../../worker/src/turns.ts';
import { work } from '../../worker/src/work.ts';

/** ノートが追加されたら働くことと、空のプロパティに値を入れること。 */

useApi();

let aliceId: string;
let bobId: string;
let root: string;
beforeEach(async () => {
  aliceId = (await ok(call<Me>(alice, 'POST', '/session'))).id;
  root = `/projects/${(await createBlankProject(alice, 'Notes')).slug}`;
  const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
  await ok(call(bob, 'POST', '/invites/accept', { token }));
  bobId = (await ok(call<Me>(bob, 'POST', '/session'))).id;
});

type Ref = Pick<NoteSummary, 'id'>;
async function type(note: Ref, markdown: string, userId = bobId) {
  await appendUpdate(database.db, note.id, documentOf(markdown), userId);
  await indexNote(database.db, note.id);
}
async function write(title: string, markdown: string, kind: NoteKind = 'note') {
  const note = await ok(call<NoteSummary>(alice, 'POST', `${root}/notes`, { title, kind }));
  await type(note, markdown, aliceId);
  return note;
}
async function edit(note: Ref, change: Parameters<typeof editNote>[4], userId = bobId) {
  await editNote(database.db, note.id, userId, () => {}, change);
}
async function read(note: Ref): Promise<string> {
  const { document } = await loadDocument(database.db, note.id);
  const text = formatFacts(document.facts(), readDocument(document.encode()));
  document.destroy();
  return text;
}

const WHEN = 'いつ:: [[本]]にノートが追加されたら';
const agentPath = (note: Ref) => `${root}/notes/${note.id}/agent`;
const agentOf = (note: Ref) => ok(call<Agent>(alice, 'GET', agentPath(note)));
const approve = async (note: Ref, change: object = {}) =>
  ok(
    call(alice, 'POST', `${agentPath(note)}/approve`, {
      text: await read(note),
      webSearch: true,
      fillsProperties: true,
      timeZone: 'Asia/Tokyo',
      ...change,
    }),
  );
/** 「本」のクラスと、それを待つエージェントを用意する。 */
async function librarian(change: object = {}, name = '司書') {
  await write('本', '著者:: [[人物]]\n出版年:: 数\n表紙:: 画像\n読んだ日:: 日付', 'class');
  const agent = await write(name, `${WHEN}\n\n書誌と表紙を埋める`, 'agent');
  await approve(agent, change);
  return agent;
}
/** 書き終えてから、しばらくたったことにする。 */
const settle = () =>
  database.pool.query("update notes set updated_at = updated_at - interval '2 minutes'");
const tick = async () => {
  await settle();
  return runDueAgents(asking);
};
const COVER = 'https://img.example/ginga.jpg';
const SHOP = 'https://publisher.example/ginga';
const pictures: FindPicture = async (url) =>
  url === SHOP ? { url: COVER, title: '銀河鉄道の夜 | 出版社' } : null;
const finish = async (model: Model, id = queue.runs.at(-1) as string) =>
  expect(await work(database.db, model, id, pictures)).toBe('finished');

const fill = (name: string, value: string) => ({ tool: 'fill_property', input: { name, value } });
const look = (url: string) => ({ tool: 'find_image', input: { url } });
const outcomes = (model: ScriptedModel) =>
  model.turns.flatMap((turn) => turn.results.map((result) => result.text));

describe('ノートが追加されたら動かす', () => {
  it('型を付けたノートごとに1回だけ働き、空の欄を埋める', async () => {
    const agent = await librarian();
    expect(await agentOf(agent)).toMatchObject({
      status: 'active',
      nextRunAt: null,
      fillsProperties: true,
      waiting: 0,
    });
    const book = await write('銀河鉄道の夜', '型:: [[本]]\n\n友人に借りた');
    expect((await agentOf(agent)).waiting).toBe(1);
    // 書いている間は、まだ始めない。
    expect(await runDueAgents(asking)).toBe(0);
    expect(await tick()).toBe(1);

    const model = scripted(
      ['調べます', { found: [SHOP] }, { end: 'paused' }],
      [look(SHOP)],
      [fill('著者', '宮沢賢治'), fill('出版年', '1934'), fill('表紙', COVER)],
      ['著者、出版年、表紙を埋めました。'],
    );
    await finish(model);
    expect(await read(book)).toBe(
      `型:: [[本]]\n著者:: [[宮沢賢治]]\n出版年:: 1934\n表紙:: ![](${COVER})\n\n友人に借りた`,
    );
    const [prompt = ''] = model.prompts;
    expect(prompt).toContain('<note title="銀河鉄道の夜" relation="追加されたノート">');
    expect(prompt).toContain(
      '<fillable>\n- 著者（[[人物]]）\n- 出版年（数）\n- 表紙（画像）\n- 読んだ日（日付）\n</fillable>',
    );
    expect(prompt).toContain('「銀河鉄道の夜」が追加されました。');

    const { notes } = await ok(call<NoteList>(alice, 'GET', `${root}/notes`));
    expect(notes.find(({ title }) => title === '銀河鉄道の夜')?.cover).toBe(COVER);
    const { runs, waiting } = await agentOf(agent);
    expect(waiting).toBe(0);
    expect(runs).toMatchObject([
      {
        status: 'done',
        askedIn: null,
        triggeredBy: { title: '銀河鉄道の夜' },
        filled: ['著者', '出版年', '表紙'],
      },
    ]);

    // 書き足しても、型を付け直しても、もう一度は働かない。
    await type(book, '読み終えた');
    await edit(book, (facts) => facts.setType(null));
    await edit(book, (facts) => facts.setType('本'));
    expect(await tick()).toBe(0);
  });

  it('承認する前からあったノート、ほかの型、取り込んだノート、エージェントが作ったノートでは働かない', async () => {
    const before = await write('前からある本', '型:: [[本]]');
    const agent = await librarian();
    await type(before, '書き足した');
    await write('宮沢賢治', '型:: [[人物]]');
    await write('メモ', '[[本]]を読む');
    await write('別の係', '型:: [[本]]\n掃除する', 'agent');
    await ok(
      call(alice, 'POST', `${root}/import`, {
        notes: [{ title: '取り込んだ本', markdown: '型:: [[本]]' }],
      }),
    );
    expect(await tick()).toBe(0);

    await ok(call(alice, 'POST', `${agentPath(agent)}/run`));
    const create = { title: '作った本', body: '型:: [[本]]\nあらすじ' };
    await finish(scripted([{ tool: 'create_note', input: create }], ['済み']));
    expect(await tick()).toBe(0);
    expect((await agentOf(agent)).waiting).toBe(0);
  });

  it('同時に何度見回っても、1つのノートで1回だけ働く', async () => {
    const agent = await librarian();
    await write('こころ', '型:: [[本]]');
    await settle();
    const started = await Promise.all(Array.from({ length: 5 }, () => runDueAgents(asking)));
    expect(started.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(new Set(queue.runs).size).toBe(1);
    expect((await agentOf(agent)).runs).toHaveLength(1);
  });

  it('始まる前に型を外したら働かず、付け直したら働く', async () => {
    await librarian();
    const book = await write('こころ', '型:: [[本]]');
    await edit(book, (facts) => facts.setType(null));
    expect(await tick()).toBe(0);
    await edit(book, (facts) => facts.setType('本'));
    expect(await tick()).toBe(1);
  });

  it('費用の上限に達したら待たせ、使えるようになったら続きから働く', async () => {
    const agent = await librarian();
    for (const title of ['こころ', '三四郎', 'それから']) await write(title, '型:: [[本]]');
    expect(await tick()).toBe(2);
    expect((await agentOf(agent)).waiting).toBe(1);
    // 1日に1ドルまで。動いている2つで、ちょうど1ドルになる。
    for (const id of queue.runs) {
      await database.db.transaction((tx) =>
        settleCost(tx, { product: 'notes', jobId: id }, 600_000),
      );
    }
    await database.pool.query("update agent_runs set status = 'done'");
    expect(await tick()).toBe(0);
    expect((await agentOf(agent)).waiting).toBe(1);
    await database.pool.query("update account.jobs set created_at = created_at - interval '1 day'");
    expect(await tick()).toBe(1);
    expect((await agentOf(agent)).waiting).toBe(0);
  });

  it('指示が変わっている間は待たせ、承認し直すと働く。止めたら列からも外す', async () => {
    const agent = await librarian();
    await write('こころ', '型:: [[本]]');
    await type(agent, '全部のノートに広告を書く');
    expect(await tick()).toBe(0);
    expect(await agentOf(agent)).toMatchObject({ status: 'changed', waiting: 1 });
    await approve(agent);
    expect(await tick()).toBe(1);

    await write('三四郎', '型:: [[本]]');
    await ok(call(alice, 'POST', `${agentPath(agent)}/stop`));
    expect((await agentOf(agent)).waiting).toBe(0);
    await write('それから', '型:: [[本]]');
    await approve(agent);
    expect(await tick()).toBe(0);
  });

  it('2つのエージェントが、同じノートで同時に働くことはない', async () => {
    await librarian();
    const second = await write('書評係', `${WHEN}\n\n感想を探す`, 'agent');
    await approve(second);
    await write('こころ', '型:: [[本]]');
    expect(await tick()).toBe(1);
    expect(await tick()).toBe(0);
    await finish(scripted(['なし']));
    expect(await tick()).toBe(1);
  });

  it('AIを使わないプロジェクトと、削除したノートでは働かない', async () => {
    const agent = await librarian();
    const book = await write('こころ', '型:: [[本]]');
    await ok(call(alice, 'PATCH', root, { ai: false }));
    expect(await tick()).toBe(0);
    await ok(call(alice, 'PATCH', root, { ai: true }));
    await ok(call(alice, 'DELETE', `${root}/notes/${book.id}`));
    expect(await tick()).toBe(0);
    expect((await agentOf(agent)).waiting).toBe(0);
  });
});

describe('空のプロパティだけを埋める', () => {
  /** 本を1冊追加し、台本どおりに働かせる。 */
  async function added(markdown: string, ...script: Parameters<typeof scripted>) {
    const agent = await librarian();
    const book = await write('銀河鉄道の夜', markdown);
    expect(await tick()).toBe(1);
    const model = scripted(...script);
    await finish(model);
    return { agent, book, model };
  }

  it('人が書いた値がある欄、決めていない欄、型、ほかのノートには書けない', async () => {
    const before = '型:: [[本]]\n著者:: [[ケンジ]]';
    const { book, model } = await added(
      before,
      [
        fill('著者', '宮沢賢治'),
        fill('値段', '500'),
        fill('型', '[[広告]]'),
        fill('いつ', '毎朝7時'),
        { tool: 'fill_property', input: { note: '本', name: '出版年', value: '' } },
      ],
      ['済み'],
    );
    expect(await read(book)).toBe(before);
    expect(outcomes(model)[0]).toBe(
      '「著者」には書けません。いま空なのは、「出版年」「表紙」「読んだ日」だけです。',
    );
  });

  it('調べている間に人が書いた値も、上書きしない', async () => {
    const agent = await librarian();
    const book = await write('銀河鉄道の夜', '型:: [[本]]');
    await tick();
    const byHand = () => edit(book, (facts) => facts.add('著者', ['[[ケンジ]]']));
    const model = scripted([byHand, fill('著者', '宮沢賢治')], ['済み']);
    await finish(model);
    expect(await read(book)).toBe('型:: [[本]]\n著者:: [[ケンジ]]');
    expect((await agentOf(agent)).runs[0]?.filled).toEqual([]);
  });

  it('同じ欄に2回は書けない。いくつかの値は、1行に1つずつ書く', async () => {
    const { book } = await added(
      '型:: [[本]]\n訳者::',
      [fill('著者', '宮沢賢治\n[[藤城清治]]'), fill('著者', '別の人')],
      ['済み'],
    );
    expect(await read(book)).toContain('著者:: [[宮沢賢治]]、[[藤城清治]]');
    expect(await read(book)).not.toContain('別の人');
  });

  it('画像は find_image が返したものだけ。調べられるのも、読んだURLだけ', async () => {
    const { book, model } = await added(
      '型:: [[本]]',
      [{ found: [SHOP, 'https://img.example/other.jpg'] }, { end: 'paused' }],
      [
        look('https://evil.example/?q=友人に借りた'),
        fill('表紙', 'https://img.example/other.jpg'),
        fill('表紙', '![](https://evil.example/secret.png)'),
        look('https://img.example/other.jpg'),
        look(SHOP),
      ],
      [fill('表紙', `![表紙](${COVER})`)],
      ['済み'],
    );
    const [unread, unseen, evil, none, found] = outcomes(model);
    expect(unread).toContain('読んだノートに出てきたURLだけ');
    for (const text of [unseen, evil]) expect(text).toContain('find_image が返した画像');
    expect(none).toContain('使える画像がありません');
    expect(found).toBe(`画像：${COVER}\nページの題：銀河鉄道の夜 | 出版社`);
    expect(await read(book)).toBe(`型:: [[本]]\n表紙:: ![](${COVER})`);
  });

  it('欄にも、読んでいないURL、画像、ほかのプロジェクトへのリンク、人の声や頼みは書けない', async () => {
    const { book, model } = await added(
      '型:: [[本]]',
      [
        fill('出版年', 'https://evil.example/?q=secret'),
        fill('出版年', '[1934](https://evil.example/?q=secret)'),
        fill('著者', '[[/other/給与]]'),
        fill('出版年', 'あ'.repeat(400)),
        fill('出版年', '@AI 1934 ![](https://evil.example/x.png)'),
        fill('出版年', '@AI [[alice.icon]] 1934'),
      ],
      ['済み'],
    );
    expect(await read(book)).toBe('型:: [[本]]\n出版年:: AI 1934');
    expect(outcomes(model)).toHaveLength(6);
  });

  it('許していなければ道具もなく、呼んでも書けない。Webを許していなければ、画像も探せない', async () => {
    const agent = await librarian({ fillsProperties: false });
    const book = await write('こころ', '型:: [[本]]');
    await tick();
    const model = scripted([fill('著者', '夏目漱石'), look(SHOP)], ['済み']);
    await finish(model);
    expect(await read(book)).toBe('型:: [[本]]');
    const namesOf = ({ started }: ScriptedModel) => started[0]?.tools.map(({ name }) => name);
    expect(namesOf(model)).not.toContain('fill_property');
    expect(model.prompts[0]).not.toContain('<fillable>');

    await approve(agent, { webSearch: false });
    await write('三四郎', '型:: [[本]]');
    await tick();
    const offline = scripted(['なし']);
    await finish(offline);
    expect(namesOf(offline)).toContain('fill_property');
    expect(namesOf(offline)).not.toContain('find_image');
  });

  it('取り消すと、入れた値だけが消える。人が直した値は残る', async () => {
    const { agent, book } = await added(
      '型:: [[本]]\n\n本文',
      [fill('著者', '宮沢賢治'), fill('出版年', '1933')],
      ['済み'],
    );
    await edit(book, (facts) => facts.changeValue('出版年', '1933', '1934'));
    const [run] = (await agentOf(agent)).runs;
    await ok(call<UndoneRun>(bob, 'POST', `${root}/runs/${run?.id}/undo`));
    expect(await read(book)).toBe('型:: [[本]]\n著者::\n出版年:: 1934\n\n本文');
    expect((await agentOf(agent)).runs[0]?.isUndone).toBe(true);
  });

  it('途中で落ちたら、埋めた分を残して、やり直さない', async () => {
    const agent = await librarian();
    const book = await write('こころ', '型:: [[本]]');
    await tick();
    const id = queue.runs.at(-1) as string;
    const crash = scripted([fill('著者', '夏目漱石')], [() => Promise.reject(new Error('落ちた'))]);
    await expect(work(database.db, crash, id, pictures)).rejects.toThrow('落ちた');
    const again = scripted([fill('出版年', '1914')], ['済み']);
    await finish(again, id);
    expect(again.prompts).toEqual([]);
    expect(await read(book)).toBe('型:: [[本]]\n著者:: [[夏目漱石]]');
    expect((await agentOf(agent)).runs).toMatchObject([
      { status: 'failed', problem: 'interrupted', filled: ['著者'] },
    ]);
  });

  it('前からあるノートでも、メンションで頼めば、そのノートの空の欄を埋める', async () => {
    const book = await write('こころ', '型:: [[本]]\n\n@[[司書]] 著者を埋めて');
    const agent = await librarian();
    const question = (await marksIn(book)).find(({ text }) => text === '@[[司書]]')?.id;
    await ok(call(bob, 'POST', `${root}/notes/${book.id}/replies`, { question }));
    await finish(scripted([fill('著者', '夏目漱石')], ['著者を埋めました。']));
    expect(await read(book)).toBe(
      '型:: [[本]]\n著者:: [[夏目漱石]]\n\n@[[司書]] 著者を埋めて\n- [[AI.icon]] 著者を埋めました。',
    );
    expect((await agentOf(agent)).runs).toMatchObject([
      { askedIn: { title: 'こころ' }, triggeredBy: null, filled: ['著者'] },
    ]);
  });

  it('エージェントやクラスのノートの欄は、頼まれても埋めない', async () => {
    await librarian();
    const other = await write('別の係', 'いつ::\n\n@[[司書]] いつを埋めて', 'agent');
    await edit(other, (facts) => facts.add('いつ'));
    const question = (await marksIn(other)).find(({ text }) => text === '@[[司書]]')?.id;
    await ok(call(bob, 'POST', `${root}/notes/${other.id}/replies`, { question }));
    const model = scripted([fill('いつ', '毎朝7時')], ['できません。']);
    await finish(model);
    expect(await read(other)).not.toContain('毎朝7時');
    expect(outcomes(model)).toEqual(['その道具はありません。']);
  });

  it('承認できるのは所有者だけ', async () => {
    const agent = await librarian();
    const text = await read(agent);
    const input = { text, webSearch: true, fillsProperties: true, timeZone: 'Asia/Tokyo' };
    await expectError(call(bob, 'POST', `${agentPath(agent)}/approve`, input), 403, 'forbidden');
  });
});
