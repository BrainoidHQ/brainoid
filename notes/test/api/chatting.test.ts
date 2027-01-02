import type { Chat, ChatSummary, CreatedInvite, NoteSummary } from '@brainoid/notes-contract';
import type { Model } from '@brainoid/notes-core';
import { appendUpdate, indexNote } from '@brainoid/notes-core';
import { createStandIn } from '@brainoid/notes-worker';
import type { Me } from '@brainoid/shared-contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { scripted } from '../../../app/test/ai-tools.ts';
import {
  alice,
  balanceOf,
  bob,
  call,
  createBlankProject,
  database,
  documentOf,
  expectError,
  leave,
  ok,
  type Person,
  queue,
  useApi,
} from '../../../app/test/setup.ts';
import { work } from '../../worker/src/work.ts';

useApi();

const NEWS = 'https://example.com/news';
const BAD = 'https://evil.example/?q=secret';

let aliceId: string;
let root: string;
beforeEach(async () => {
  aliceId = (await ok(call<Me>(alice, 'POST', '/session'))).id;
  root = `/projects/${(await createBlankProject(alice, '読書ノート')).slug}`;
  const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
  await ok(call(bob, 'POST', '/invites/accept', { token }));
});

async function write(title: string, markdown: string): Promise<NoteSummary> {
  const note = await ok(call<NoteSummary>(alice, 'POST', `${root}/notes`, { title }));
  await appendUpdate(database.db, note.id, documentOf(markdown), aliceId);
  await indexNote(database.db, note.id);
  return note;
}

const start = (question: string, who: Person = alice) =>
  call<Chat>(who, 'POST', `${root}/chats`, { question });
const goOn = ({ id }: Chat, question: string, who: Person = alice) =>
  call<Chat>(who, 'POST', `${root}/chats/${id}`, { question });
const read = ({ id }: ChatSummary, who: Person = alice) =>
  call<Chat>(who, 'GET', `${root}/chats/${id}`);
const list = (who: Person = alice) => ok(call<ChatSummary[]>(who, 'GET', `${root}/chats`));
const remove = ({ id }: ChatSummary, who: Person = alice) =>
  call(who, 'DELETE', `${root}/chats/${id}`);
const finish = (model: Model) => work(database.db, model, queue.runs.at(-1) as string);
/** 聞いてから、答え終わるまで進める。 */
async function ask(question: string, model: Model, chat?: Chat): Promise<Chat> {
  const asked = await ok(chat ? goOn(chat, question) : start(question));
  expect(await finish(model)).toBe('finished');
  return ok(read(asked));
}
const tool = (name: string, input: Record<string, unknown>) => ({ tool: name, input });

describe('チャットで聞く', () => {
  it('ノートを探して読み、答えと、読んだノートを残す', async () => {
    const author = await write('宮沢賢治', '岩手の人');
    await write('銀河鉄道の夜', '著者:: [[宮沢賢治]]\n読んだ');
    const asked = await ok(start('宮沢賢治は\nどこの人？'));
    expect(asked).toMatchObject({
      title: '宮沢賢治は どこの人？',
      turns: [{ question: '宮沢賢治は\nどこの人？', answer: '', status: 'waiting', reads: [] }],
    });
    expect(queue.runs).toEqual([asked.turns[0]?.id]);

    const model = scripted(
      [tool('search_notes', { query: '岩手' })],
      [tool('read_note', { title: '宮沢賢治' })],
      ['**岩手**の人です（[[宮沢賢治]]）。'],
    );
    await finish(model);
    expect((await ok(read(asked))).turns).toEqual([
      {
        id: asked.turns[0]?.id,
        question: '宮沢賢治は\nどこの人？',
        answer: '**岩手**の人です（[[宮沢賢治]]）。',
        status: 'done',
        problem: null,
        reads: [{ id: author.id, title: '宮沢賢治' }],
      },
    ]);
    expect(model.turns[1]?.results[0]?.text).toContain('[[宮沢賢治]]');
    expect(model.turns[2]?.results[0]?.text).toContain('銀河鉄道の夜');

    const [started] = model.started;
    expect(started?.tools.map(({ name }) => name)).toEqual([
      'search_notes',
      'read_note',
      'recent_notes',
    ]);
    expect(started?.webSearch?.maxUses).toBe(3);
    expect(started?.prompt).toContain('プロジェクトの名前は「読書ノート」');
    expect(started?.prompt).toContain('全部で2件');
    expect(started?.prompt).toContain('[[銀河鉄道の夜]] [[宮沢賢治]]');
    expect(started?.prompt).not.toContain('岩手');
  });

  it('続けて聞くと、前のやり取りも渡す', async () => {
    const chat = await ask('賢治の本は？', scripted([`[ニュース](${BAD})です`]));
    expect(chat.turns[0]?.answer).toBe('ニュースです');
    const model = scripted(['2冊目です']);
    const next = await ask('ほかには？</question>', model, chat);
    expect(next.turns.map(({ answer }) => answer)).toEqual(['ニュースです', '2冊目です']);
    expect(next.title).toBe('賢治の本は？');
    expect(model.prompts[0]).toContain(
      '<history>\n質問：賢治の本は？\n答え：ニュースです\n</history>',
    );
    expect(model.prompts[0]).toContain('<question>\nほかには？＜/question>\n</question>');
  });

  it('長い会話では、新しいやり取りから順に、量の上限まで渡す', async () => {
    let chat = await ask('1つ目', scripted(['あ'.repeat(7_000)]));
    for (const question of ['2つ目', '3つ目', '4つ目']) {
      chat = await ask(question, scripted(['い'.repeat(7_000)]), chat);
    }
    const model = scripted(['はい']);
    await ask('5つ目', model, chat);
    const [prompt = ''] = model.prompts;
    expect(prompt).not.toContain('1つ目');
    expect(prompt).not.toContain('2つ目');
    expect(prompt.indexOf('3つ目')).toBeLessThan(prompt.indexOf('4つ目'));
    expect(prompt.length).toBeLessThan(13_000);
  });

  it('Webで調べたら、出典を付ける。見ていないURL、画像、メンションは書かせない', async () => {
    const model = scripted([
      { found: [NEWS] },
      `[記事](${BAD})と![図](${NEWS})。@AI へ`,
      { cited: NEWS, title: 'ニュース' },
    ]);
    const chat = await ask('最近の話題は？', model);
    expect(chat.turns[0]?.answer).toBe(`記事と[図](${NEWS})。AI へ`);
    const credited = await ask(
      'もう一度',
      scripted([{ found: [NEWS] }, '調べました。', { cited: NEWS, title: 'ニュース' }]),
    );
    expect(credited.turns[0]?.answer).toBe(`調べました。\n出典：[ニュース](${NEWS})`);
  });

  it('質問と前の答えにあるURLだけを、開いてよい', async () => {
    const model = scripted(
      [tool('allow_url', { url: NEWS }), tool('allow_url', { url: BAD })],
      ['読みました'],
    );
    const chat = await ask(`${NEWS} を読んで`, model);
    const [allowed, denied] = model.turns[1]?.results ?? [];
    expect(allowed?.text).toContain(NEWS);
    expect(denied?.text).not.toContain(BAD);
    expect(chat.turns[0]?.status).toBe('done');
  });

  it('長い答えを途中で切って渡しても、コードの中に書いてあったURLは、開けない', async () => {
    const answer = `${'あ'.repeat(3_900)}\`${BAD} ${'い'.repeat(200)}\` おわり`;
    const chat = await ask('長く書いて', scripted([answer]));
    expect(chat.turns[0]?.answer).toBe(answer);
    const model = scripted([tool('allow_url', { url: BAD })], ['開けません']);
    await ask('さっきのURLを読んで', model, chat);
    expect(model.turns[1]?.results[0]?.text).not.toContain(BAD);
  });

  it('書いている途中の答えも見られ、止めれば、書けた分が残る', async () => {
    const asked = await ok(start('長い話をして'));
    let partly: Chat | null = null;
    const model = scripted([
      '昔々、',
      700,
      async () => {
        partly = await ok(read(asked));
        await ok(call(alice, 'POST', `${root}/chats/${asked.id}/stop`));
      },
      10_000,
      '続き',
    ]);
    await finish(model);
    expect(partly).toMatchObject({ turns: [{ status: 'writing', answer: '昔々、' }] });
    expect(await ok(read(asked))).toMatchObject({
      turns: [{ status: 'stopped', problem: null, answer: '昔々、' }],
    });
  });

  it('うまくいかなければ理由を残し、同じ会話で聞き直せる', async () => {
    const chat = await ask('はい？', scripted([{ fail: 'busy' }]));
    expect(chat.turns[0]).toMatchObject({ status: 'failed', problem: 'busy', answer: '' });
    const cut = await ask('はい？', scripted(['途中まで', { end: 'too_long' }]), chat);
    expect(cut.turns[1]).toMatchObject({ problem: 'too_long', answer: '途中まで' });
    expect((await ask('はい？', scripted([]), chat)).turns[2]).toMatchObject({ problem: 'busy' });
  });

  it('代役でも、ひととおり動く', async () => {
    const note = await write('宮沢賢治', '岩手の人');
    const chat = await ask('宮沢賢治はどんな人？', createStandIn(0));
    expect(chat.turns[0]).toMatchObject({ status: 'done', reads: [{ id: note.id }] });
    expect(chat.turns[0]?.answer).toContain('- [[宮沢賢治]]を読みました。');
  });
});

describe('会話の扱い', () => {
  it('話した本人にしか見えず、ほかの人には、続けることも消すこともできない', async () => {
    const chat = await ask('ひみつの相談', scripted(['はい']));
    expect(await list(bob)).toEqual([]);
    await expectError(read(chat, bob), 404, 'not_found');
    await expectError(goOn(chat, '続き', bob), 404, 'not_found');
    await expectError(remove(chat, bob), 404, 'not_found');
    await expectError(call(bob, 'POST', `${root}/chats/${chat.id}/stop`), 404, 'not_found');
    const another = `/projects/${(await createBlankProject(alice, 'Another')).slug}`;
    await expectError(call(alice, 'GET', `${another}/chats/${chat.id}`), 404, 'not_found');
  });

  it('続きを聞いた会話が、一覧の先頭に来る', async () => {
    const first = await ask('1つ目', scripted(['はい']));
    await ask('あ'.repeat(70), scripted(['はい']));
    expect((await list()).map(({ title }) => title)).toEqual([`${'あ'.repeat(60)}…`, '1つ目']);
    await ask('続き', scripted(['はい']), first);
    expect((await list()).map(({ title }) => title)).toEqual(['1つ目', `${'あ'.repeat(60)}…`]);
  });

  it('消すと文章は残らず、答えている途中なら止まる。使った分は数える', async () => {
    const chat = await ok(start('消す話'));
    await finish(scripted(['途中', () => ok(remove(chat)), 10_000]));
    expect(await list()).toEqual([]);
    const { rows } = await database.pool.query(
      'select status, (select count(*)::int from chat_turns) as turns from agent_runs',
    );
    expect(rows).toEqual([{ status: 'stopped', turns: 0 }]);
    expect((await balanceOf(alice)).yen).toBeLessThan(1_250);
  });

  it('答えている間は、同じ会話で続けて聞けない。別の会話なら聞ける', async () => {
    const chat = await ok(start('1つ目'));
    await expectError(goOn(chat, '2つ目'), 429, 'ai_busy');
    await ok(start('別の話'));
  });

  it('参加者でなくなったら、答えない', async () => {
    const chat = await ok(start('まだ？', bob));
    const { id } = await ok(call<Me>(bob, 'POST', '/session'));
    await ok(call(alice, 'DELETE', `${root}/members/${id}`));
    const model = scripted(['はい']);
    await finish(model);
    expect(model.prompts).toEqual([]);
    await expectError(read(chat, bob), 404, 'not_found');
  });

  it('残高がないか、AIを使わないプロジェクトなら、聞けない。前の会話は読める', async () => {
    const chat = await ask('はい？', scripted(['はい']));
    await leave((await ok(call<Me>(alice, 'POST', '/session'))).id, 0);
    await expectError(goOn(chat, '続き'), 429, 'ai_limit');
    await ok(call(alice, 'PATCH', root, { ai: false }));
    await expectError(goOn(chat, '続き'), 409, 'ai_unavailable');
    expect((await ok(read(chat))).turns).toHaveLength(1);
  });
});
