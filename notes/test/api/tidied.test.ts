import type {
  CreatedInvite,
  NoteKind,
  NoteSummary,
  NoteVersions,
  ProjectSummary,
  TidiedField,
} from '@brainoid/notes-contract';
import type { AskingDependencies, AskingEnv } from '@brainoid/notes-core';
import { appendUpdate, indexNote, loadDocument } from '@brainoid/notes-core';
import { type FactsStore, formatFacts, parseMarkdown } from '@brainoid/notes-document';
import { $setLines, readDocument } from '@brainoid/notes-document/server';
import type { Me, PublicConfig } from '@brainoid/shared-contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { marksIn, type ScriptedModel, scripted } from '../../../app/test/ai-tools.ts';
import {
  alice,
  asking,
  balanceOf,
  bob,
  call,
  createBlankProject,
  database,
  documentOf,
  expectError,
  leave,
  ok,
  queue,
  startApi,
  useApi,
} from '../../../app/test/setup.ts';
import { editNote } from '../../core/src/notes/edit.ts';
import { runDueAgents } from '../../worker/src/turns.ts';
import { work } from '../../worker/src/work.ts';

/** 人が書いたノートを、自動で整えること。人が書いた値を守ることと、元に戻せること。 */

useApi();

let aliceId: string;
let bobId: string;
let root: string;
let project: ProjectSummary;
/** 自動で整える機能を出しているサーバー。ほかの試験と同じ設定では、止まっている。 */
let api: ReturnType<typeof startApi>;
let open: AskingDependencies;

beforeEach(async () => {
  api = startApi({}, { AI_TIDYING: 'on' });
  open = { ...asking, env: { ...asking.env, AI_TIDYING: 'on' } };
  aliceId = (await ok(call<Me>(alice, 'POST', '/session'))).id;
  project = await createBlankProject(alice, 'Notes');
  root = `/projects/${project.slug}`;
  const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
  await ok(call(bob, 'POST', '/invites/accept', { token }));
  bobId = (await ok(call<Me>(bob, 'POST', '/session'))).id;
  await turn(true);
});

const turn = (tidies: boolean, who = alice) =>
  ok(call<ProjectSummary>(who, 'PATCH', root, { tidies }, api));

type Ref = Pick<NoteSummary, 'id'>;
async function type(note: Ref, markdown: string, userId: string | null = bobId) {
  await appendUpdate(database.db, note.id, documentOf(markdown), userId);
  await indexNote(database.db, note.id);
}
async function write(title: string, markdown: string, kind: NoteKind = 'note') {
  const note = await ok(call<NoteSummary>(bob, 'POST', `${root}/notes`, { title, kind }));
  await type(note, markdown);
  return note;
}
const rewrite = (note: Ref, markdown: string) =>
  editNote(database.db, note.id, bobId, () => $setLines(parseMarkdown(markdown)));
const edit = (note: Ref, change: (facts: FactsStore) => void, userId = bobId) =>
  editNote(database.db, note.id, userId, () => {}, change);
async function read(note: Ref): Promise<string> {
  const { document } = await loadDocument(database.db, note.id);
  const text = formatFacts(document.facts(), readDocument(document.encode()));
  document.destroy();
  return text;
}
/** 欄だけを読む。 */
const factsOf = async (note: Ref) => (await read(note)).split('\n\n')[0]?.split('\n');

interface Answer {
  type?: [title: string, quote: string];
  /** 名前、値、よりどころの文。 */
  values?: [name: string, value: string, quote: string][];
  topics?: string[];
}
const answerOf = ({ type = ['', ''], values = [], topics = [] }: Answer) =>
  JSON.stringify({
    type: type[0],
    type_quote: type[1],
    properties: values.map(([name, value, quote]) => ({ name, values: [value], quote })),
    topics,
  });
const reader = (...answers: Answer[]) => scripted(...answers.map((answer) => [answerOf(answer)]));

/** 時間がたったことにする。 */
const pass = (time: string) =>
  database.pool.query(
    `update note_tidying set due_at = due_at - $1::interval, tidied_at = tidied_at - $1::interval`,
    [time],
  );
/** 手が止まってから、整え終わるまで進める。整えたノートの数を返す。 */
async function tidy(model: ScriptedModel, env: Partial<AskingEnv> = {}): Promise<number> {
  await pass('2 hours');
  queue.runs = [];
  const started = await runDueAgents({ ...open, env: { ...open.env, ...env } });
  for (const id of queue.runs) await work(database.db, model, id);
  return started;
}
const tidiedPath = (note: Ref) => `${root}/notes/${note.id}/tidied`;
const marksOf = (note: Ref) => ok(call<TidiedField[]>(bob, 'GET', tidiedPath(note)));
const undo = (note: Ref) => ok(call(bob, 'POST', `${tidiedPath(note)}/undo`));
const confirm = (note: Ref, name: string) =>
  ok(call(bob, 'POST', `${tidiedPath(note)}/confirm`, { name }));
const runs = async () =>
  (
    await database.pool.query(
      `select status, problem, cost::int, payer_id, note_id from agent_runs
       where purpose = 'tidy' order by created_at`,
    )
  ).rows;

const BODY = '友人に借りた宮沢賢治の童話を、2026年12月30日に読み終えた。評価は★4つ。';
const BOOK: Answer = {
  type: ['本', '宮沢賢治の童話を'],
  values: [
    ['著者', '[[宮沢賢治]]', '宮沢賢治の童話を'],
    ['読んだ日', '2026-12-30', '2026年12月30日に読み終えた'],
    ['評価', '4', '評価は★4つ'],
  ],
};
const FILLED = ['型:: [[本]]', '著者:: [[宮沢賢治]]', '読んだ日:: 2026-12-30', '評価:: 4'];

describe('オンとオフ', () => {
  it('機能を出していなければ、オンにできず、オンにしてあっても動かない', async () => {
    expect((await ok(call<PublicConfig>(null, 'GET', '/config'))).tidying).toBe(false);
    await expectError(call(alice, 'PATCH', root, { tidies: true }), 400, 'bad_request');
    await write('銀河鉄道の夜', BODY);
    await pass('2 hours');
    expect(await runDueAgents(asking)).toBe(0);
  });

  it('所有者だけが切り替えられ、オンにした人が払う', async () => {
    expect((await ok(call<PublicConfig>(null, 'GET', '/config', undefined, api))).tidying).toBe(
      true,
    );
    await expectError(call(bob, 'PATCH', root, { tidies: false }, api), 403, 'forbidden');
    await ok(call(alice, 'PATCH', `${root}/members/${bobId}`, { role: 'owner' }));
    // もうオンなら、ほかの所有者が押しても、払う人は変わらない。
    expect((await turn(true, bob)).tidyBy).toBe(aliceId);
    expect((await turn(false, bob)).tidyBy).toBeNull();
    expect((await turn(true, bob)).tidyBy).toBe(bobId);
    // 名前だけを変えても、オンのまま。
    expect(await ok(call(alice, 'PATCH', root, { name: '改名' }))).toMatchObject({ tidyBy: bobId });
    await ok(call(alice, 'PATCH', `${root}/members/${bobId}`, { role: 'member' }));
    expect(await ok(call(alice, 'GET', root))).toMatchObject({ tidyBy: null });
  });

  it('オフのプロジェクトでは、動かない', async () => {
    await turn(false);
    await write('銀河鉄道の夜', BODY);
    expect(await tidy(reader(BOOK))).toBe(0);
  });

  it('整えている途中でオフにしたら、何も入れない', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    await tidy(scripted([() => turn(false), answerOf(BOOK)]));
    expect(await factsOf(note)).toEqual([BODY]);
  });

  it('プロジェクトでAIを使わないことにしたら、動かない', async () => {
    await write('銀河鉄道の夜', BODY);
    await ok(call(alice, 'PATCH', root, { ai: false }));
    expect(await tidy(reader(BOOK))).toBe(0);
  });
});

describe('書いたあとに整える', () => {
  it('手が2分止まったら、型と値を入れ、印と、よりどころの文を残す', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    expect(await runDueAgents(open)).toBe(0);
    await pass('90 seconds');
    expect(await runDueAgents(open)).toBe(0);
    await pass('31 seconds');
    expect(await runDueAgents(open)).toBe(1);

    const model = reader(BOOK);
    await work(database.db, model, queue.runs[0] as string);
    expect(await factsOf(note)).toEqual(FILLED);
    expect(await read(note)).toContain(BODY);
    expect(await marksOf(note)).toEqual(
      expect.arrayContaining([
        { name: '型', values: [{ value: '本', quote: '宮沢賢治の童話を' }] },
        { name: '著者', values: [{ value: '[[宮沢賢治]]', quote: '宮沢賢治の童話を' }] },
      ]),
    );
    // 用意してあるクラスは、使うときに、ノートになる。
    expect(await ok(call(bob, 'GET', `${root}/class?title=本`))).toMatchObject({ title: '本' });
    // 費用は、書いた人ではなく、オンにした人から引く。
    expect(await runs()).toMatchObject([{ status: 'done', payer_id: aliceId, note_id: note.id }]);
    const { versions } = await ok(
      call<NoteVersions>(bob, 'GET', `${root}/notes/${note.id}/versions`),
    );
    expect(versions[0]?.names).toContain('AI');
  });

  it('同じノートは1時間に1回までで、文章が変わらなければ読ませ直さない', async () => {
    const note = await write('買うもの', `- [ ] ${BODY}`);
    const model = reader(BOOK, BOOK);
    await tidy(model);
    await rewrite(note, `- [ ] ${BODY}\n続きも読みたい`);
    await pass('50 minutes');
    expect(await runDueAgents(open)).toBe(0);
    await pass('11 minutes');
    expect(await runDueAgents(open)).toBe(1);
    await work(database.db, model, queue.runs.at(-1) as string);
    expect(model.prompts).toHaveLength(2);

    // 空白や、やることの印だけを変えても、読ませ直さない。
    await rewrite(note, `- [x] ${BODY}\n続きも 読みたい`);
    expect(await tidy(model)).toBe(1);
    expect(model.prompts).toHaveLength(2);
    expect((await runs()).at(-1)).toMatchObject({ status: 'stopped', cost: 0 });
  });

  it('タイトルを変えたときも、整え直す', async () => {
    const note = await write('無題', BODY);
    const model = reader({}, BOOK);
    await tidy(model);
    await ok(call(bob, 'PATCH', `${root}/notes/${note.id}`, { title: '銀河鉄道の夜' }));
    expect(await tidy(model)).toBe(1);
    expect(await factsOf(note)).toEqual(FILLED);
  });

  it('短いノート、公開したノート、取り込んだノート、AIが書いたノートでは、読ませない', async () => {
    await write('メモ', '牛乳を買う');
    const shown = await write('公開', BODY);
    await ok(call(alice, 'PUT', `${root}/notes/${shown.id}/publication`));
    await ok(
      call(bob, 'POST', `${root}/import`, { notes: [{ title: '取り込み', markdown: BODY }] }),
    );
    const byAi = await ok(call<NoteSummary>(bob, 'POST', `${root}/notes`, { title: 'AI' }));
    await type(byAi, BODY, null);
    await write('本', '著者:: [[人物]]', 'class');
    const model = reader(BOOK);
    await tidy(model);
    expect(model.prompts).toEqual([]);
  });

  it('日付のノートには、話題だけを付ける', async () => {
    await write('東都システム', '取引先');
    const note = await write('2027-01-05', `東都システムのことを考えた。${BODY}`);
    await tidy(reader({ ...BOOK, topics: ['東都システム'] }));
    expect(await factsOf(note)).toEqual(['話題:: [[東都システム]]']);
  });

  it('AIの返事に書いてあることは、よりどころにしない', async () => {
    const note = await write(
      '銀河鉄道の夜',
      '友人に借りた童話を、2026年12月30日に読み終えた。評価は★4つ。\n@AI だれが書いたの？',
    );
    const question = (await marksIn(note)).find(({ text }) => text === '@AI')?.id;
    await ok(call(bob, 'POST', `${root}/notes/${note.id}/replies`, { question }));
    const reply = scripted(['宮沢賢治の童話です。\n- 1934年に出ました。']);
    await work(database.db, reply, queue.runs[0] as string);
    expect(await read(note)).toContain('宮沢賢治の童話です');

    const model = reader({ ...BOOK, type: ['本', '友人に借りた童話を'] });
    await tidy(model);
    expect(model.prompts[0]).toContain('だれが書いたの？');
    expect(model.prompts[0]).not.toMatch(/宮沢賢治|1934/);
    expect(await factsOf(note)).toEqual(['型:: [[本]]', '読んだ日:: 2026-12-30', '評価:: 4']);
  });

  it('混み合っていたら、1時間後にもう一度試す', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    await tidy(scripted([{ fail: 'busy' }]));
    expect(await runs()).toMatchObject([{ status: 'failed', problem: 'busy' }]);
    expect(await tidy(reader(BOOK))).toBe(1);
    expect(await factsOf(note)).toEqual(FILLED);
  });
});

describe('人が書いた値を変えない', () => {
  it('人が書いた型と値は、そのまま残る', async () => {
    const note = await write('銀河鉄道の夜', `型:: [[童話]]\n著者:: 賢治\n\n${BODY}`);
    await write('童話', '著者:: [[人物]]\n評価:: 数', 'class');
    await tidy(reader(BOOK));
    expect(await factsOf(note)).toEqual(['型:: [[童話]]', '著者:: 賢治', '評価:: 4']);
  });

  it('AIが読んでいる間に人が書いた値も、そのまま残る', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    const writes = () => edit(note, (facts) => facts.add('著者', ['[[賢治]]']));
    await tidy(scripted([writes, answerOf(BOOK)]));
    expect(await factsOf(note)).toEqual([
      '型:: [[本]]',
      '著者:: [[賢治]]',
      '読んだ日:: 2026-12-30',
      '評価:: 4',
    ]);
  });

  it('AIが読んでいる間に人が型を決めたら、次の回に読み直す', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    const chooses = () => edit(note, (facts) => facts.setType('童話'));
    await tidy(scripted([chooses, answerOf(BOOK)]));
    expect(await factsOf(note)).toEqual(['型:: [[童話]]']);
    expect(await tidy(reader({}))).toBe(1);
  });

  it('人が値を足した欄は、AIが入れた値も入れ替えない', async () => {
    const note = await write(
      '打ち合わせ',
      '田中太郎と新しい見積もりの進め方について、3階の会議室で話した。',
    );
    const meeting = (who: string, quote: string): Answer => ({
      type: ['会議', '会議室で話した'],
      values: [['参加者', `[[${who}]]`, quote]],
    });
    await tidy(reader(meeting('田中太郎', '田中太郎と')));
    await edit(note, (facts) => facts.add('参加者', ['[[佐藤]]']));
    await type(note, '鈴木花子も来た');
    await tidy(reader(meeting('鈴木花子', '鈴木花子も来た')));
    expect(await factsOf(note)).toEqual(['型:: [[会議]]', '参加者:: [[田中太郎]]、[[佐藤]]']);
  });
});

describe('人が直したものを、入れ直さない', () => {
  it('消した値も、直した値も、外した型も、二度と入れない', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    await tidy(reader(BOOK));
    await edit(note, (facts) => {
      facts.removeValue('著者', '[[宮沢賢治]]');
      facts.changeValue('評価', '4', '5');
    });
    await type(note, 'もう一度読みたい');
    const model = reader(BOOK);
    await tidy(model);
    expect(model.prompts[0]).toMatch(/<decided>\n- (著者\n- 評価|評価\n- 著者)\n<\/decided>/);
    expect(await factsOf(note)).toEqual([
      '型:: [[本]]',
      '著者::',
      '読んだ日:: 2026-12-30',
      '評価:: 5',
    ]);

    await edit(note, (facts) => facts.setType(null));
    await type(note, '来年も読みたい');
    await tidy(reader(BOOK));
    expect((await factsOf(note))?.some((line) => line.startsWith('型'))).toBe(false);
  });

  it('人が書いて自分で消した欄も、埋めない', async () => {
    await ok(call(bob, 'POST', `${root}/preset-classes`, { title: '本' }));
    const note = await write('銀河鉄道の夜', `型:: [[本]]\n著者:: 賢治\n\n${BODY}`);
    await edit(note, (facts) => facts.removeValue('著者', '賢治'));
    await tidy(reader(BOOK));
    expect(await factsOf(note)).toEqual([
      '型:: [[本]]',
      '著者::',
      '読んだ日:: 2026-12-30',
      '評価:: 4',
    ]);
  });

  it('人が消したクラスは、作り直さない', async () => {
    await ok(call(bob, 'POST', `${root}/preset-classes`, { title: '本' }));
    const book = await ok(call<NoteSummary>(bob, 'GET', `${root}/note-by-title?title=本`));
    await ok(call(bob, 'DELETE', `${root}/notes/${book.id}`));
    const note = await write('銀河鉄道の夜', BODY);
    const model = reader(BOOK);
    await tidy(model);
    expect(model.prompts[0]).not.toContain('- 本（');
    expect(model.prompts[0]).toContain('- 人物（');
    expect(await factsOf(note)).toEqual([BODY]);
    expect(await ok(call(bob, 'GET', `${root}/note-by-title?title=本`))).toBeNull();
  });

  it('リンク先の改名は、人が直したことにならない', async () => {
    const author = await write('宮沢賢治', '作家');
    const note = await write('銀河鉄道の夜', BODY);
    await tidy(reader(BOOK));
    await ok(call(bob, 'PATCH', `${root}/notes/${author.id}`, { title: '賢治' }));
    await ok(
      call(
        bob,
        'PATCH',
        `${root}/notes/${(await ok(call<NoteSummary>(bob, 'GET', `${root}/note-by-title?title=本`))).id}`,
        { title: '書籍' },
      ),
    );
    await type(note, '続きを書く');
    expect(await factsOf(note)).toEqual([
      '型:: [[書籍]]',
      '著者:: [[賢治]]',
      '読んだ日:: 2026-12-30',
      '評価:: 4',
    ]);
    expect(await marksOf(note)).toHaveLength(4);
    await undo(note);
    expect(await factsOf(note)).not.toContain('著者:: [[賢治]]');
    expect(await marksOf(note)).toEqual([]);
  });
});

describe('AIが自分で入れた値を、読み直して直す', () => {
  it('書き足されて読みが変われば入れ替え、よりどころが消えた値は消す', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    await tidy(reader(BOOK));
    await rewrite(note, '宮沢賢治の童話を読んだ。とてもよかったので、評価は★5つにする。');
    await tidy(reader({ values: [['評価', '5', '評価は★5つ']] }));
    // 著者は、新しく見つからなくても、文が残っているので、そのままにする。
    expect(await factsOf(note)).toEqual(['型:: [[本]]', '著者:: [[宮沢賢治]]', '評価:: 5']);
  });

  it('人が型を変えたら、前の型のために入れた欄を片付ける', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    await tidy(reader(BOOK));
    await write('映画', '監督:: [[人物]]\n評価:: 数', 'class');
    await edit(note, (facts) => facts.setType('映画'));
    await tidy(reader({ values: [['評価', '4', '評価は★4つ']] }));
    expect(await factsOf(note)).toEqual(['型:: [[映画]]', '評価:: 4']);
  });
});

describe('元に戻す', () => {
  it('AIが入れたものだけを、1回ですべて消し、そのあとは整えない', async () => {
    const note = await write('銀河鉄道の夜', `感想:: よかった\n\n${BODY}`);
    await tidy(reader({ ...BOOK, values: [...(BOOK.values ?? [])] }));
    await edit(note, (facts) => facts.changeValue('評価', '4', '5'));
    await undo(note);
    expect(await factsOf(note)).toEqual(['感想:: よかった', '評価:: 5']);
    expect(await read(note)).toContain(BODY);
    expect(await marksOf(note)).toEqual([]);

    await type(note, 'もう一度読みたい');
    expect(await tidy(reader(BOOK))).toBe(0);
  });

  it('整えている途中で元に戻したら、そのあとに入れない', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    await tidy(scripted([() => undo(note), answerOf(BOOK)]));
    expect(await factsOf(note)).toEqual([BODY]);
  });

  it('合っていると決めた値は、人が書いたものとして残る', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    await tidy(reader(BOOK));
    await confirm(note, '著者');
    await confirm(note, '型');
    expect((await marksOf(note)).map(({ name }) => name).toSorted()).toEqual(['評価', '読んだ日']);
    await undo(note);
    expect(await factsOf(note)).toEqual(['型:: [[本]]', '著者:: [[宮沢賢治]]']);
  });

  it('参加していない人には、見せず、触らせない', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    await tidy(reader(BOOK));
    await ok(call(alice, 'DELETE', `${root}/members/${bobId}`));
    await expectError(call(bob, 'GET', tidiedPath(note)), 404, 'not_found');
    await expectError(call(bob, 'POST', `${tidiedPath(note)}/undo`), 404, 'not_found');
    expect(await factsOf(note)).toEqual(FILLED);
  });
});

describe('入れた画像', () => {
  it('番号はAIに渡さず、本文の画像と、画像の欄はそのまま残す', async () => {
    const file = `/files/${crypto.randomUUID()}`;
    const body = `${BODY}\n![本の表紙](${file})`;
    const note = await write('銀河鉄道の夜', `写真:: ![棚](${file})\n\n${body}`);
    const model = reader(BOOK);
    await tidy(model);
    expect(model.prompts.join()).toContain('本の表紙');
    expect(model.prompts.join()).not.toContain('/files/');
    const text = await read(note);
    expect(text).toContain('著者:: [[宮沢賢治]]');
    expect(text).toContain(`写真:: ![棚](${file})`);
    expect(text).toContain(`![本の表紙](${file})`);
  });
});

describe('費用', () => {
  const held = async () =>
    (await database.pool.query("select use, is_auto from account.jobs where state = 'held'")).rows;

  it('オンにした人の残高から、自動で動いた分として引く', async () => {
    const before = await Promise.all([balanceOf(alice), balanceOf(bob)]);
    await write('銀河鉄道の夜', BODY);
    await tidy(reader(BOOK));
    const after = await Promise.all([balanceOf(alice), balanceOf(bob)]);
    expect(after[0].yen).toBeLessThan(before[0].yen);
    expect(after[0].month).toMatchObject([{ product: 'notes', use: 'tidy', isAuto: true }]);
    expect(after[1].yen).toBe(before[1].yen);
    expect(await held()).toEqual([]);
  });

  it('本人が決めた月の上限に達したら休み、上限を上げたら、続きを整える', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    await ok(call(alice, 'PUT', '/account/balance/auto-limit', { yen: 0 }));
    expect(await tidy(reader(BOOK))).toBe(0);
    expect(await factsOf(note)).toEqual([BODY]);
    await ok(call(alice, 'PUT', '/account/balance/auto-limit', { yen: 500 }));
    expect(await tidy(reader(BOOK))).toBe(1);
    expect(await factsOf(note)).toEqual(FILLED);
  });

  it('残高が少なければ、人が頼む分を残して休む', async () => {
    await leave(aliceId, 99);
    await write('銀河鉄道の夜', BODY);
    expect(await tidy(reader(BOOK))).toBe(0);
    expect(await held()).toEqual([]);
  });

  it('たくさん並んでいても、人が頼んだことを待たせない', async () => {
    for (const number of [1, 2, 3, 4, 5, 6]) await write(`メモ${number}`, BODY);
    await pass('2 hours');
    expect(await runDueAgents(open)).toBe(6);
    await ok(call(alice, 'POST', `${root}/chats`, { question: 'まとめて' }));
  });

  it('ほかの仕事が働いているノートでは始めず、取り置きも残さない', async () => {
    const note = await write('銀河鉄道の夜', BODY);
    await database.pool.query(
      `insert into agent_runs (id, project_id, note_id, agent_id, user_id, payer_id, question, cost)
       values (gen_random_uuid(), $1, $2, $2, $3, $3, '', 0)`,
      [project.id, note.id, aliceId],
    );
    await pass('2 hours');
    await runDueAgents(open);
    expect(await runs()).toEqual([]);
    expect(await held()).toEqual([]);
  });

  it('1回に、決めた額より多くは使わない', async () => {
    await write('銀河鉄道の夜', BODY);
    const model = reader(BOOK);
    await tidy(model, { AI_TIDY_RUN_USD: 0.01 });
    const [run] = await runs();
    expect(run.cost).toBeLessThanOrEqual(10_000);
  });
});

describe('エージェントとの関わり', () => {
  const approve = async (title: string, when: string) => {
    const agent = await write(title, `いつ:: ${when}\n\n感想をまとめる`, 'agent');
    const text = await read(agent);
    await ok(
      call(alice, 'POST', `${root}/notes/${agent.id}/agent/approve`, {
        text,
        webSearch: false,
        fillsProperties: true,
        timeZone: 'Asia/Tokyo',
      }),
    );
  };
  const waiting = async () =>
    (
      await database.pool.query(
        `select note.title from agent_arrivals join notes note on note.id = agent_id`,
      )
    ).rows.map(({ title }) => title);

  it('AIが型を付けたときも、追加を待つエージェントが1回だけ働く。値の変化を待つものは働かない', async () => {
    await ok(call(bob, 'POST', `${root}/preset-classes`, { title: '本' }));
    await approve('司書', '[[本]]にノートが追加されたら');
    await approve('係', '[[本]]の「評価」が変わったら');
    const note = await write('銀河鉄道の夜', BODY);
    expect(await waiting()).toEqual([]);
    await tidy(reader(BOOK));
    expect(await waiting()).toEqual(['司書']);
    await type(note, '続きを書く');
    expect(await waiting()).toEqual(['司書']);
  });
});
