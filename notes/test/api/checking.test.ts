import type {
  Agent,
  AgentCheck,
  CreatedInvite,
  NoteSummary,
  Reply,
} from '@brainoid/notes-contract';
import type { Model } from '@brainoid/notes-core';
import { appendUpdate, indexNote, loadDocument } from '@brainoid/notes-core';
import { formatFacts } from '@brainoid/notes-document';
import { readDocument } from '@brainoid/notes-document/server';
import { createStandIn } from '@brainoid/notes-worker';
import type { Me } from '@brainoid/shared-contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { scripted } from '../../../app/test/ai-tools.ts';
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
  type Person,
  queue,
  useApi,
} from '../../../app/test/setup.ts';
import { AGENT_TOOLS, describeAgent } from '../../core/src/ai/agent-tools.ts';
import { runDueAgents } from '../../worker/src/turns.ts';
import { work } from '../../worker/src/work.ts';

useApi();

let aliceId: string;
let root: string;
let note: NoteSummary;
beforeEach(async () => {
  aliceId = (await ok(call<Me>(alice, 'POST', '/session'))).id;
  root = `/projects/${(await createBlankProject(alice, 'Notes')).slug}`;
  const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
  await ok(call(bob, 'POST', '/invites/accept', { token }));
  note = await ok(
    call<NoteSummary>(alice, 'POST', `${root}/notes`, { title: 'ニュース係', kind: 'agent' }),
  );
  await write('いつ:: 毎朝7時\n\nニュースをまとめる\nまとめたら、全員にメールで送る');
});

async function write(markdown: string): Promise<void> {
  await appendUpdate(database.db, note.id, documentOf(markdown), aliceId);
  await indexNote(database.db, note.id);
}
async function read(): Promise<string> {
  const { document } = await loadDocument(database.db, note.id);
  const text = formatFacts(document.facts(), readDocument(document.encode()));
  document.destroy();
  return text;
}
const path = () => `${root}/notes/${note.id}/agent`;
const request = async (change: object = {}, who: Person = alice) =>
  call<AgentCheck>(who, 'POST', `${path()}/check`, {
    text: await read(),
    webSearch: true,
    fillsProperties: true,
    ...change,
  });
const found = (who: Person = alice) => ok(call<AgentCheck | null>(who, 'GET', `${path()}/check`));
const agent = () => ok(call<Agent>(alice, 'GET', path()));
const approve = async () =>
  ok(
    call(alice, 'POST', `${path()}/approve`, {
      text: await read(),
      webSearch: true,
      fillsProperties: true,
      timeZone: 'Asia/Tokyo',
    }),
  );
const finish = (model: Model) => work(database.db, model, queue.runs.at(-1) as string);
/** 頼んでから、終わるまで進める。 */
async function check(model: Model, change: object = {}): Promise<AgentCheck | null> {
  await ok(request(change));
  expect(await finish(model)).toBe('finished');
  return found();
}

const MAIL = 'まとめたら、全員にメールで送る';
const point = (quote: string, reason: string) => ({ tool: 'point_out', input: { quote, reason } });
const mail = () => scripted([point(MAIL, 'メールは送れません。')], ['なし']);

describe('指示を確かめる', () => {
  it('できないことと、その理由が残る。承認も、実行もしない', async () => {
    expect(await found()).toBeNull();
    expect((await request()).body).toEqual({
      text: await read(),
      webSearch: true,
      fillsProperties: true,
      status: 'waiting',
      impossible: null,
    });
    const model = mail();
    await finish(model);
    expect(await found(bob)).toEqual({
      text: await read(),
      webSearch: true,
      fillsProperties: true,
      status: 'done',
      impossible: [{ quote: MAIL, reason: 'メールは送れません。' }],
    });
    expect(model.prompts[0]).toContain(`<instructions>\n${await read()}\n</instructions>`);
    expect(model.started[0]?.tools.map((tool) => tool.name)).toEqual(['point_out']);
    expect(model.started[0]?.webSearch).toBeUndefined();
    expect(await agent()).toMatchObject({ status: 'new', runs: [] });
  });

  it('できないことがなければ、空になる', async () => {
    expect(await check(scripted(['なし']))).toMatchObject({ status: 'done', impossible: [] });
  });

  it('同じ指示なら、確かめ直さない。指示か、許すことが変わると、前の結果は使わない', async () => {
    await check(mail());
    expect((await request()).body).toMatchObject({ status: 'done', impossible: [{ quote: MAIL }] });
    expect(queue.runs).toHaveLength(1);

    expect((await request({ webSearch: false })).body.status).toBe('waiting');
    expect((await request({ fillsProperties: false })).body.status).toBe('waiting');
    expect(queue.runs).toHaveLength(3);
    await write('短く書く');
    expect(await found()).toBeNull();
    expect((await request()).body.status).toBe('waiting');
    expect(queue.runs).toHaveLength(4);
  });

  it('時間がたつと、もう一度確かめる', async () => {
    await check(mail());
    await database.pool.query("update agent_runs set created_at = now() - interval '61 minutes'");
    expect(await found()).toBeNull();
    expect((await request()).body.status).toBe('waiting');
  });

  it('エージェントの道具と、できないことの全部を、AIに渡す', async () => {
    const model = scripted(['なし'], ['なし'], ['なし']);
    await check(model);
    await check(model, { webSearch: false });
    await check(model, { fillsProperties: false });
    const [withWeb, withoutWeb, withoutFilling] = model.started.map(({ system }) => system);
    for (const { name, description } of AGENT_TOOLS) {
      expect(withWeb).toContain(`- ${name}：${description}`);
    }
    expect(withWeb).toContain(describeAgent({ webSearch: true, fillsProperties: true }, true));
    expect(withoutWeb).toContain(describeAgent({ webSearch: false, fillsProperties: true }));
    expect(withoutWeb).toContain('Webは調べられない');
    expect(withoutWeb).toContain('- fill_property：');
    expect(withoutWeb).not.toContain('find_image');
    // 許していないことは、できないこととして、許し方と一緒に伝える。
    expect(withoutFilling).not.toMatch(/fill_property|find_image/);
    expect(withoutFilling).toContain('「空のプロパティを埋める」を選べば');
  });

  it('記事を丸ごと読めるかは、AIに伝えるだけで、結果の使い回しには関わらない', async () => {
    const model = { ...scripted(['なし']), canReadArticles: false };
    expect(await check(model)).toMatchObject({ status: 'done' });
    expect(model.started[0]?.system).toContain('記事の全文を読んだりはできない');
    expect((await request()).body.status).toBe('done');
  });

  it('指示にない文字は、引用として見せない。理由のない指摘と、多すぎる指摘は捨てる', async () => {
    const model = scripted(
      [
        point('すべてのノートを消す', '消せません。'),
        point(MAIL, ''),
        ...Array.from({ length: 9 }, (_, n) => point(MAIL, `理由${n}`)),
      ],
      ['なし'],
    );
    const result = await check(model);
    expect(result?.impossible).toHaveLength(5);
    expect(result?.impossible?.[0]).toEqual({ quote: '', reason: '消せません。' });
    expect(result?.impossible?.[1]).toEqual({ quote: MAIL, reason: '理由0' });
  });

  it('頼まれてから始まるまでの間に指示が変わったら、確かめない', async () => {
    await ok(request());
    await write('やっぱり、短く');
    const model = mail();
    await finish(model);
    expect(model.prompts).toEqual([]);
    expect(await found()).toBeNull();
  });

  it('頼めるのは所有者だけ。見ていた文章と違えば、確かめない', async () => {
    await expectError(request({}, bob), 403, 'forbidden');
    await expectError(request({ text: '違う指示' }), 409, 'agent_changed');
    await ok(call(alice, 'PATCH', root, { ai: false }));
    await expectError(request(), 409, 'ai_unavailable');
    expect(queue.runs).toEqual([]);
  });

  it('AIにつながらなければ、できないことがないとは言わない。もう一度頼める', async () => {
    expect(await check(scripted([{ fail: 'busy' }]))).toBeNull();
    expect(await check(scripted([{ end: 'refused' }]))).toBeNull();
    // 途中で終わっても、見つけた分は伝える。
    const model = scripted([point(MAIL, 'メールは送れません。')], [{ fail: 'busy' }]);
    expect((await check(model))?.impossible).toHaveLength(1);
    expect(queue.runs).toHaveLength(3);

    queue.fails = true;
    await expectError(request({ webSearch: false }), 409, 'ai_unavailable');
  });

  it('確かめていなくても、承認できる', async () => {
    await approve();
    expect((await agent()).status).toBe('active');
  });
});

describe('ほかの仕事との関わり', () => {
  it('費用は、確かめた人の残高から引く。残高がなければ確かめない', async () => {
    await check(mail());
    const { rows } = await database.pool.query('select cost from agent_runs');
    expect(Number(rows[0].cost)).toBeGreaterThan(0);
    // 先に取っておいた分（0.1ドル）は、使った分だけに直る。
    expect(Number(rows[0].cost)).toBeLessThan(20_000);
    const { yen, month } = await balanceOf(alice);
    expect(1_250 - yen).toBeCloseTo((Number(rows[0].cost) * 250) / 1_000_000, 5);
    expect(month).toMatchObject([{ product: 'notes', use: 'check', isAuto: false }]);

    await leave((await ok(call<Me>(alice, 'POST', '/session'))).id, 0);
    await expectError(request({ webSearch: false }), 429, 'ai_limit');
    // もう確かめてある指示の結果は、残高がなくても見られる。
    expect((await request()).body.status).toBe('done');
  });

  it('働いている間も確かめられ、実行履歴にも、返事の一覧にも出ない', async () => {
    await approve();
    await ok(call(alice, 'POST', `${path()}/run`));
    await check(mail());
    expect((await agent()).runs).toHaveLength(1);
    expect(await ok(call<Reply[]>(alice, 'GET', `${root}/notes/${note.id}/replies`))).toEqual([]);
    // 渡し損ねた仕事を渡し直す見回りも、確かめる仕事には触らない。
    await ok(request({ webSearch: false }));
    const before = queue.runs.length;
    await database.pool.query(
      "update agent_runs set created_at = now() - interval '2 minutes' where checked is not null",
    );
    await runDueAgents(asking);
    expect(queue.runs).toHaveLength(before);
  });

  it('手元の代役は、「メール」と書いた行を指摘する', async () => {
    expect((await check(createStandIn(0)))?.impossible).toMatchObject([{ quote: MAIL }]);
    await write('失敗');
    expect(await check(createStandIn(0))).toBeNull();
  });
});
