import type { Pausable, Pause } from '@brainoid/account-contract';
import { pausedError } from '@brainoid/account-core';
import type { SignedOut } from '@brainoid/admin-contract';
import {
  CLOSE,
  type CreatedInvite,
  DOCUMENT_FORMAT,
  type NoteSummary,
  type ProjectSummary,
  type PublicNote,
} from '@brainoid/notes-contract';
import { appendUpdate, indexNote } from '@brainoid/notes-core';
import type { PublicConfig } from '@brainoid/shared-contract';
import { log } from '@brainoid/shared-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PauseBoard } from '../../../account/core/src/guard/pauses.ts';
import { runDueAgents } from '../../../notes/worker/src/turns.ts';
import { work } from '../../../notes/worker/src/work.ts';
import { scripted } from '../ai-tools.ts';
import { allow, connect, knock, listConnections } from '../outside-tools.ts';
import {
  alice,
  asking,
  bob,
  call,
  carol,
  createBlankProject,
  database,
  documentOf,
  expectError,
  manage,
  ok,
  type Person,
  queue,
  signToken,
  useApi,
} from '../setup.ts';
import { Line, until } from '../sync-tools.ts';

/** 管理画面の「緊急」。だれが使えるかは、admin.test.tsで確かめる。 */

useApi();

let project: ProjectSummary;
let root: string;
let note: NoteSummary;
const alarms = vi.spyOn(log, 'error');

beforeEach(async () => {
  await ok(call(alice, 'POST', '/session'));
  project = await createBlankProject(alice, '読書会');
  root = `/projects/${project.slug}`;
  await join(bob);
  note = await ok(call<NoteSummary>(alice, 'POST', `${root}/notes`, { title: '感想' }));
  await ok(call(alice, 'PUT', `${root}/notes/${note.id}/publication`));
  alarms.mockClear();
});
afterEach(() => alarms.mockClear());

const invite = () => ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
async function join(who: Person) {
  const { token } = await invite();
  return ok(call(who, 'POST', '/invites/accept', { token }));
}
const pause = (what: Pausable) => ok(manage('PUT', `/pauses/${what}`));
const resume = (what: Pausable) => ok(manage('DELETE', `/pauses/${what}`));
const paused = async () => (await ok(manage<Pause[]>('GET', '/pauses'))).map(({ what }) => what);
const askAi = (who = bob) => call(who, 'POST', `${root}/chats`, { question: '何が書いてある？' });
const readPublic = () =>
  call<PublicNote>(null, 'GET', `/public${root}/note-by-title?title=${encodeURIComponent('感想')}`);

describe('止めて、元に戻す', () => {
  it('止めたものだけが並び、2度止めても、2度戻しても、困らない', async () => {
    expect(await paused()).toEqual([]);
    await pause('public');
    await pause('ai');
    await pause('ai');
    expect(await paused()).toEqual(['ai', 'public']);
    await resume('ai');
    await resume('ai');
    expect(await paused()).toEqual(['public']);
    await expectError(manage('PUT', '/pauses/everything'), 404, 'not_found');
  });

  it('したことは、だれがしたかと一緒に、1度ずつ知らせる', async () => {
    await pause('ai');
    await pause('ai');
    await resume('ai');
    expect(alarms.mock.calls).toEqual([
      [
        { operatorId: expect.any(String), alarm: 'emergency' },
        expect.stringContaining('AIを停止しました'),
      ],
      [
        { operatorId: expect.any(String), alarm: 'emergency' },
        expect.stringContaining('AIを再開しました'),
      ],
    ]);
  });

  it('外部のAIとの連携を止めると、読めず、新しく連携もできない。設定は残り、本人が解除することもできる', async () => {
    const app = await connect(alice, [project]);
    await pause('outside');
    expect((await knock(app.access_token)).status).toBe(503);
    await expect(allow(alice, [project])).rejects.toThrow();
    expect((await listConnections(alice)).connections).toHaveLength(1);
    await ok(askAi());
    await resume('outside');
    expect((await knock(app.access_token)).status).toBe(200);
    await pause('outside');
    await ok(call(alice, 'DELETE', `/account/connections/${app.id}`));
    expect((await listConnections(alice)).connections).toEqual([]);
  });

  it('AIを止めると、新しく頼めず、頼んであった仕事も始まらない。ノートは書ける', async () => {
    await ok(askAi());
    const [run] = queue.runs as [string];
    await pause('ai');
    await expectError(askAi(), 503, 'paused');
    await ok(call(bob, 'POST', `${root}/notes`, { title: '書ける' }));
    const model = scripted(['答え']);
    await work(database.db, model, run);
    expect(model.prompts).toEqual([]);
    await resume('ai');
    await ok(askAi());
  });

  it('書いている途中のAIも、止まる', async () => {
    await ok(askAi());
    const [run] = queue.runs as [string];
    const model = scripted([() => pause('ai'), 10_000, '止めたあとの文章']);
    const startedAt = Date.now();
    await work(database.db, model, run);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    const { rows } = await database.pool.query('select status from agent_runs');
    expect(rows).toEqual([{ status: 'stopped' }]);
  });

  it('自動で動くエージェントは、止めている間は待ち、戻すと、その番から働く', async () => {
    const agent = await ok(
      call<NoteSummary>(alice, 'POST', `${root}/notes`, { title: 'ニュース係', kind: 'agent' }),
    );
    const { rows } = await database.pool.query('select id from users where email = $1', [
      alice.email,
    ]);
    const text = 'いつ:: 毎朝7時\n\nまとめる';
    await appendUpdate(database.db, agent.id, documentOf(text), rows[0].id);
    await indexNote(database.db, agent.id);
    await ok(
      call(alice, 'POST', `${root}/notes/${agent.id}/agent/approve`, {
        text,
        webSearch: false,
        fillsProperties: false,
        timeZone: 'Asia/Tokyo',
      }),
    );
    await database.pool.query("update agents set next_run_at = now() - interval '1 second'");
    await pause('ai');
    expect(await runDueAgents(asking)).toBe(0);
    await resume('ai');
    expect(await runDueAgents(asking)).toBe(1);
  });

  it('新しい登録を止めると、招待があっても登録できない。もう使っている人は使える', async () => {
    const { token } = await invite();
    await pause('signup');
    await expectError(call(carol, 'POST', '/invites/accept', { token }), 503, 'paused');
    await ok(call(bob, 'POST', '/session'));
    await ok(call(bob, 'POST', '/invites/accept', { token }));
    await resume('signup');
    await ok(call(carol, 'POST', '/invites/accept', { token }));
  });

  it('ファイルの追加を止めると、画像も録音も入れられない', async () => {
    await pause('files');
    await expectError(call(alice, 'POST', `${root}/images`, {}), 503, 'paused');
    await expectError(call(alice, 'POST', '/files', {}), 503, 'paused');
    const recordings = `${root}/notes/${note.id}/recordings`;
    await expectError(call(alice, 'POST', recordings, {}), 503, 'paused');
    await ok(call(alice, 'GET', '/files'));
    await resume('files');
    await expectError(call(alice, 'POST', `${root}/images`, {}), 400, 'bad_request');
    await expectError(call(alice, 'POST', '/files', {}), 400, 'bad_request');
  });

  it('カードでの支払いを止めると、申し込みも購入もできない。解約の画面は開ける', async () => {
    const pay = (path: string, input = {}) =>
      call(alice, 'POST', `/account/payments/${path}`, input);
    await pause('payments');
    await expectError(pay('plus'), 503, 'paused');
    await expectError(pay('deposit', { yen: 1000 }), 503, 'paused');
    await expectError(pay('open', { to: 'cancel' }), 503, 'payment_unavailable');
    await resume('payments');
    await expectError(pay('plus'), 503, 'payment_unavailable');
  });

  it('公開ノートを止めると、外部の人には読めない。公開の設定は変わらない', async () => {
    await ok(readPublic());
    await pause('public');
    await expectError(readPublic(), 503, 'paused');
    await expectError(call(null, 'GET', `/public${root}/notes`), 503, 'paused');
    await ok(call(alice, 'GET', `${root}/notes/${note.id}`));
    await resume('public');
    await ok(readPublic());
  });

  it('サービス全体を止めると、だれも何もできない。管理画面と、動いているかの確認は答える', async () => {
    await pause('service');
    for (const [who, path] of [
      [alice, '/projects'],
      [null, '/config'],
      [null, '/login'],
      [alice, '/account/balance'],
    ] as const) {
      await expectError(call(who, 'GET', path), 503, 'paused');
    }
    await expectError(readPublic(), 503, 'paused');
    expect((await knock(null)).status).toBe(503);
    await ok(call(null, 'GET', '/ready'));
    await resume('service');
    await ok(call<PublicConfig>(null, 'GET', '/config'));
    await ok(call(alice, 'GET', '/projects'));
  });
});

/** 2人がノートを開いているところで、actをする。切れた番号を返す。 */
async function closedBy(act: () => Promise<unknown>): Promise<[string, number][]> {
  const line = new Line();
  await line.start();
  try {
    const opened = new Set<string>();
    const closed: [string, number][] = [];
    for (const who of [alice, bob]) {
      // つなぐ前に用意する。待っている間につながると、onopenを取りこぼす。
      const token = await signToken(who);
      const socket = new WebSocket(line.url);
      const open = { type: 'open', token, noteId: note.id, format: DOCUMENT_FORMAT, since: null };
      socket.onopen = () => socket.send(JSON.stringify(open));
      socket.onmessage = () => opened.add(who.name);
      socket.onclose = ({ code }) => closed.push([who.name, code]);
    }
    await until(() => opened.size === 2, '開く');
    await act();
    await until(() => closed.length === 2, '切れる');
    return closed.sort();
  } finally {
    await line.close();
  }
}

describe('開いている画面', () => {
  it('サービス全体を止めると切れ、あとでつなぎ直すように伝える', async () => {
    expect(await closedBy(() => pause('service'))).toEqual([
      ['alice', CLOSE.tryAgain],
      ['bob', CLOSE.tryAgain],
    ]);
  });

  it('全員をログアウトさせると切れ、ログインし直すように伝える', async () => {
    const answers: SignedOut[] = [];
    const app = await connect(alice, [project]);
    const closed = await closedBy(async () => {
      answers.push(await ok(manage<SignedOut>('DELETE', '/logins')));
    });
    expect(closed).toEqual([
      ['alice', CLOSE.unauthenticated],
      ['bob', CLOSE.unauthenticated],
    ]);
    const { rows } = await database.pool.query(
      `select (select count(*) from account.logins)::int as logins,
        (select count(*) from account.sessions)::int as sessions, (select count(*) from users)::int as users`,
    );
    expect(rows).toEqual([{ logins: 0, sessions: 0, users: 2 }]);
    expect(answers[0]?.count).toBeGreaterThanOrEqual(2);
    expect((await knock(app.access_token)).status).toBe(401);
    expect(alarms.mock.calls.at(-1)?.[1]).toContain('全員をログアウトさせ、');
  });
});

it('止めているかは、数秒の間、覚えておく。読めなかったことは覚えない', async () => {
  const board = new PauseBoard(database.db, 60_000);
  await board.require('ai');
  await pause('ai');
  await board.require('ai');

  const broken = new PauseBoard(
    { select: () => ({ from: () => Promise.reject(new Error('切れた')) }) } as never,
    60_000,
  );
  await expect(broken.require('ai')).rejects.toThrow('切れた');
  await expect(new PauseBoard(database.db, 0).require('ai')).rejects.toEqual(pausedError('ai'));
});
