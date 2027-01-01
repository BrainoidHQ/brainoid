import {
  type Agent,
  CLOSE,
  type CreatedInvite,
  DOCUMENT_FORMAT,
  type Me,
  type NoteKind,
  type NoteSummary,
  type PeopleView,
  type PersonUsage,
  type ProjectSummary,
  type PublicNote,
  USAGE_DAYS,
} from '@brainoid/contract';
import { formatFacts } from '@brainoid/document';
import { readDocument } from '@brainoid/document/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { runDueAgents } from '../src/ai/turns.ts';
import { work } from '../src/ai/work.ts';
import { Refusals } from '../src/limits/refusals.ts';
import { recordWriting } from '../src/limits/writing.ts';
import { appendUpdate, loadDocument } from '../src/notes/content.ts';
import { indexNote } from '../src/notes/indexing.ts';
import { purgeExpired } from '../src/purge.ts';
import { scripted } from './ai-tools.ts';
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
  ok,
  type Person,
  queue,
  signToken,
  startApi,
  useApi,
  viaGitHub,
} from './setup.ts';
import { Line, until } from './sync-tools.ts';

useApi();

let aliceId: string;
let bobId: string;
/** aliceとbobが、どちらも所有者として使っているプロジェクト。 */
let project: ProjectSummary;
let root: string;

const enter = async (who: Person) => (await ok(call<Me>(who, 'POST', '/session'))).id;
async function join(who: Person): Promise<string> {
  const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
  await ok(call(who, 'POST', '/invites/accept', { token }));
  return enter(who);
}
beforeEach(async () => {
  aliceId = await enter(alice);
  project = await createBlankProject(alice, '読書会');
  root = `/projects/${project.slug}`;
  bobId = await join(bob);
  await ok(call(alice, 'PATCH', `${root}/members/${bobId}`, { role: 'owner' }));
  await database.pool.query('delete from daily_writing');
});

const find = (view: PeopleView = 'ai', query = '') =>
  ok(call<PersonUsage[]>(alice, 'POST', '/admin/people/find', { view, query }));
const names = async (view?: PeopleView, query?: string) =>
  (await find(view, query)).map(({ displayName }) => displayName);
const stop = (userId: string, reason = 'AIの使いすぎ', who = alice) =>
  call(who, 'PUT', `/admin/people/${userId}/stop`, { reason });
const restore = (userId: string, who = alice) =>
  call(who, 'DELETE', `/admin/people/${userId}/stop`);

async function write(who: Person, title: string, text: string, kind: NoteKind = 'note') {
  const note = await ok(call<NoteSummary>(who, 'POST', `${root}/notes`, { title, kind }));
  await appendUpdate(database.db, note.id, documentOf(text), who === bob ? bobId : aliceId);
  await indexNote(database.db, note.id);
  return note;
}
const spend = (payer: string, dollars: number, { when = 'now()', status = 'done' } = {}) =>
  database.pool.query(
    `insert into agent_runs (id, project_id, question, status, cost, payer_id, created_at)
     values (gen_random_uuid(), $1, '', $2, $3, $4, ${when})`,
    [project.id, status, dollars * 1_000_000, payer],
  );
const count = async (table: string) =>
  Number((await database.pool.query(`select count(*) from ${table}`)).rows[0].count);

describe('利用者の一覧', () => {
  it(`この${USAGE_DAYS}日に使った量を、多い順に見せる。何を書いたかは見せない`, async () => {
    const carolId = await join(carol);
    await spend(aliceId, 0.5);
    await spend(bobId, 1);
    await spend(bobId, 2, { when: "now() - interval '29 days'" });
    await spend(carolId, 90, { when: "now() - interval '31 days'" });
    // 働いている途中のものは、先に取った上限の分なので、まだ数えない。
    await spend(carolId, 9, { status: 'writing' });
    await recordWriting(
      database.db,
      new Map([
        [aliceId, 3_000],
        [carolId, 7_000],
      ]),
    );
    await database.pool.query(
      `insert into daily_writing (user_id, day, bytes)
       select user_id, day - 29, 500 from daily_writing union all
       select user_id, day - 30, 1000000 from daily_writing`,
    );

    expect(await names('ai')).toEqual(['bob', 'alice', 'carol']);
    expect(await names('writing')).toEqual(['carol', 'alice', 'bob']);
    const [first] = await find('ai');
    expect(first).toEqual({
      id: bobId,
      displayName: 'bob',
      username: expect.stringMatching(/^user-/),
      email: bob.email,
      photoUrl: null,
      balanceYen: 0,
      isAdmin: false,
      aiDollars: 3,
      writtenBytes: 0,
      refusedMinutes: 0,
      stopped: null,
    });
    expect((await find('writing')).map(({ writtenBytes }) => writtenBytes)).toEqual([
      7_500, 3_500, 0,
    ]);
    expect((await find('writing')).map(({ isAdmin }) => isAdmin)).toEqual([false, true, false]);
  });

  it('残高は、期限の過ぎていないものだけを合わせる。1人ずつ足せる', async () => {
    const add = (userId: string, yen: number, who = alice) =>
      call(who, 'POST', `/admin/people/${userId}/balance`, { yen });
    const balances = async () =>
      Object.fromEntries((await find()).map(({ id, balanceYen }) => [id, balanceYen]));
    expect(await balances()).toEqual({ [aliceId]: 0, [bobId]: 0 });
    await ok(add(bobId, 1_000));
    // お試しの1,250円も、はじめて残高に触れたときに入る。
    expect(await balances()).toEqual({ [aliceId]: 0, [bobId]: 2_250 });
    await database.pool.query(
      "update account.credits set expires_at = now() - interval '1 second' where kind = 'trial'",
    );
    expect(await balances()).toEqual({ [aliceId]: 0, [bobId]: 1_000 });

    await expectError(add(bobId, 1_000, bob), 403, 'forbidden');
    for (const yen of [0, 10_001, 1.5]) await expectError(add(bobId, yen), 400, 'bad_request');
    await expectError(add(crypto.randomUUID(), 1_000), 404, 'not_found');
  });

  it('名前、メールアドレス、ユーザー名の一部か、ログに残った番号で探せる', async () => {
    for (const username of ['robert', 'kenji']) {
      await ok(call(bob, 'PATCH', '/account', { username }));
    }
    for (const query of ['BO', 'bob@Example', '@Kenji', '@robert', bob.uid, bobId]) {
      expect(await names('ai', query), query).toEqual(['bob']);
    }
    // 「%」や「_」は、ただの文字として探す。
    for (const query of ['%', '_', 'だれか', bobId.slice(0, 8)]) {
      expect(await names('ai', query), query).toEqual([]);
    }
    expect(await names('ai', ' ')).toHaveLength(2);
  });

  it('運営する人だけが使える', async () => {
    const forbidden = [
      call(bob, 'POST', '/admin/people/find', { view: 'ai', query: '' }),
      stop(aliceId, '仕返し', bob),
      restore(bobId, bob),
    ];
    for (const reply of forbidden) await expectError(reply, 403, 'forbidden');
    await expectError(
      call(null, 'POST', '/admin/people/find', { view: 'ai', query: '' }),
      401,
      'unauthenticated',
    );
    expect(await names('stopped')).toEqual([]);
  });
});

describe('上限に届いた時間', () => {
  const minutes = async () => (await find('refusals')).map((it) => [it.id, it.refusedMinutes]);

  it('1分の間に何度断っても1と数え、次の分からは足していく', async () => {
    const refusals = new Refusals(database.db);
    for (let n = 0; n < 5; n++) refusals.add({ userId: bobId });
    await until(async () => (await minutes())[0]?.[1] === 1, '数える');
    // 別のサーバーが断った分も、同じところに足す。
    new Refusals(database.db).add({ uid: bob.uid });
    await until(async () => (await minutes())[0]?.[1] === 2, '足す');
    expect(await minutes()).toEqual([
      [bobId, 2],
      [aliceId, 0],
    ]);
  });

  it('APIが断った人が載る。登録していない人は、何も残さない', async () => {
    const api = startApi({ request: { burst: 0.5, perSecond: 0.001 } });
    const request = async (who: Person) =>
      api.request('/api/projects', {
        headers: { Authorization: `Bearer ${await signToken(who)}` },
      });
    for (const who of [carol, bob]) {
      await request(who);
      expect((await request(who)).status).toBe(429);
    }
    await until(async () => (await count('daily_refusals')) > 0, '数える');
    expect((await minutes())[0]).toEqual([bobId, 1]);
    expect(await count('daily_refusals')).toBe(1);
  });
});

describe('利用を止める', () => {
  it('何もできなくなり、理由がわかる。元に戻すと、そのまま続けられる', async () => {
    const note = await write(bob, '感想', '残しておきたい文章');
    expect((await stop(bobId, '  AIを使いすぎています  ')).status).toBe(204);

    const refused = await call(bob, 'POST', '/session');
    expect(refused).toMatchObject({ status: 403, body: { error: { code: 'account_disabled' } } });
    expect(refused.body.error.message).toBe(
      'このアカウントの利用は、運営者が止めています。\n理由：AIを使いすぎています',
    );
    await expectError(call(bob, 'GET', '/projects'), 403, 'account_disabled');
    await expectError(call(bob, 'DELETE', '/account'), 403, 'account_disabled');
    expect(await appendUpdate(database.db, note.id, documentOf('続き'), bobId)).toBeNull();
    const [stopped] = await find('stopped');
    expect(stopped).toMatchObject({ id: bobId, stopped: { reason: 'AIを使いすぎています' } });
    expect(Date.now() - Date.parse(stopped?.stopped?.at ?? '')).toBeLessThan(60_000);
    // ほかの参加者は、変わらず使える。
    expect(await ok(call<ProjectSummary[]>(alice, 'GET', '/projects'))).toHaveLength(1);

    expect((await restore(bobId)).status).toBe(204);
    expect(await names('stopped')).toEqual([]);
    const markdown = await database.pool.query('select markdown from note_snapshots');
    expect(markdown.rows).toEqual([{ markdown: '残しておきたい文章' }]);
    expect(await ok(call<ProjectSummary[]>(bob, 'GET', '/projects'))).toMatchObject([
      { slug: project.slug, role: 'owner' },
    ]);
  });

  it('運営する人と同じメールアドレスでも、確かめられていなければ、止められる', async () => {
    const octo = viaGitHub(alice);
    const octoId = await join(octo);
    expect(await find('ai', 'alice')).toMatchObject([
      { id: octoId, email: null, isAdmin: false },
      { id: aliceId, email: alice.email, isAdmin: true },
    ]);
    // メールアドレスのない人は、メールアドレスで探しても出てこない。
    expect((await find('ai', 'example.com')).map(({ id }) => id)).not.toContain(octoId);
    expect((await stop(octoId)).status).toBe(204);
    await expectError(call(octo, 'POST', '/session'), 403, 'account_disabled');
  });

  it('理由がなければ止めない。運営する人と、いない人も止めない', async () => {
    await expectError(stop(bobId, ' '), 400, 'bad_request');
    await expectError(stop(bobId, 'あ'.repeat(501)), 400, 'bad_request');
    await expectError(stop(aliceId), 403, 'forbidden');
    const nobody = '00000000-0000-7000-8000-000000000000';
    await expectError(stop(nobody), 404, 'not_found');
    await expectError(restore(nobody), 404, 'not_found');
    expect(await names('stopped')).toEqual([]);
  });

  it('続けて止めても、先の理由が残る', async () => {
    await ok(stop(bobId, '1つ目'));
    await ok(stop(bobId, '2つ目'));
    expect((await find('stopped'))[0]?.stopped?.reason).toBe('1つ目');
  });

  it('開いている画面は、その場で切れる。ほかの人の画面は切れない', async () => {
    const note = await write(alice, '共同のノート', '本文');
    const line = new Line();
    await line.start();
    try {
      const opened: string[] = [];
      const closed: [string, number][] = [];
      for (const who of [alice, bob]) {
        const socket = new WebSocket(line.url);
        const token = await signToken(who);
        socket.onopen = () =>
          socket.send(
            JSON.stringify({
              type: 'open',
              token,
              noteId: note.id,
              format: DOCUMENT_FORMAT,
              since: null,
            }),
          );
        socket.onmessage = () => opened.push(who.name);
        socket.onclose = ({ code }) => closed.push([who.name, code]);
      }
      await until(() => new Set(opened).size === 2, '開く');
      await ok(stop(bobId));
      await until(() => closed.length > 0, '切れる');
      expect(closed).toEqual([['bob', CLOSE.gone]]);
    } finally {
      await line.close();
    }
  });

  it('頼んであったAIの仕事は、始まらない。止める前に頼んだ分も、止まる', async () => {
    await ok(call(bob, 'POST', `${root}/chats`, { question: '何が書いてある？' }));
    const [run] = queue.runs as [string];
    await ok(stop(bobId));
    const { rows } = await database.pool.query('select stop_requested from agent_runs');
    expect(rows).toEqual([{ stop_requested: true }]);

    // 止めるのと同時に頼まれて、印が付かなかった場合。
    await database.pool.query('update agent_runs set stop_requested = false');
    const model = scripted(['答え']);
    await work(database.db, model, run);
    expect(model.prompts).toEqual([]);
  });

  it('承認したエージェントは休み、元に戻すと、また働く', async () => {
    const note = await write(bob, 'ニュース係', 'いつ:: 毎朝7時\n\nまとめる', 'agent');
    const path = `${root}/notes/${note.id}/agent`;
    const { document } = await loadDocument(database.db, note.id);
    await ok(
      call(bob, 'POST', `${path}/approve`, {
        text: formatFacts(document.facts(), readDocument(document.encode())),
        webSearch: false,
        fillsProperties: false,
        timeZone: 'Asia/Tokyo',
      }),
    );
    const status = async () => (await ok(call<Agent>(alice, 'GET', path))).status;
    const due = async () => {
      await database.pool.query("update agents set next_run_at = now() - interval '1 second'");
      return runDueAgents(asking);
    };
    expect(await status()).toBe('active');
    await ok(stop(bobId));
    expect(await status()).toBe('orphaned');
    expect(await due()).toBe(0);
    await ok(restore(bobId));
    expect(await status()).toBe('active');
    expect(await due()).toBe(1);
  });

  it('一般公開したノートは、そのまま読める', async () => {
    const note = await write(bob, '公開した感想', '本文');
    await ok(call<NoteSummary>(bob, 'PUT', `${root}/notes/${note.id}/publication`));
    await ok(stop(bobId));
    const path = `/public${root}/note-by-title?${new URLSearchParams({ title: '公開した感想' })}`;
    const shown = await ok(call<PublicNote>(null, 'GET', path));
    expect(shown.title).toBe('公開した感想');
  });
});

describe('使った量の片付け', () => {
  it(`${USAGE_DAYS}日を過ぎた分と、退会した人の分を消す`, async () => {
    const carolId = await join(carol);
    for (const table of ['daily_writing', 'daily_refusals']) {
      const amount = table === 'daily_writing' ? 'bytes' : 'minutes';
      await database.pool.query(`delete from ${table}`);
      await database.pool.query(
        `insert into ${table} (user_id, day, ${amount})
         select id, (now() at time zone 'Asia/Tokyo')::date - ago, ago + 1
         from unnest($1::uuid[]) as id, unnest(array[0, 29, 30]) as ago`,
        [[bobId, carolId]],
      );
    }
    await ok(call(carol, 'DELETE', '/account'));
    await purgeExpired(database.db);
    const left = async (query: string) => (await database.pool.query(query)).rows;
    const writing = () =>
      left(`select user_id = '${bobId}' as is_bob, bytes::int from daily_writing
        where user_id <> '${carolId}' order by bytes, is_bob`);
    // 退会した人の今日の分だけは、登録し直したときに数えるので、だれのものかわからない形で、明日まで残す。
    expect(await writing()).toEqual([
      { is_bob: false, bytes: 1 },
      { is_bob: true, bytes: 1 },
      { is_bob: true, bytes: 30 },
    ]);
    expect(await left(`select 1 from daily_writing where user_id = '${carolId}'`)).toEqual([]);
    await database.pool.query('update daily_writing set day = day - 1 where bytes = 1');
    await purgeExpired(database.db);
    expect(await writing()).toEqual([
      { is_bob: true, bytes: 1 },
      { is_bob: true, bytes: 30 },
    ]);
    expect(await left('select user_id, minutes from daily_refusals order by minutes')).toEqual([
      { user_id: bobId, minutes: 1 },
      { user_id: bobId, minutes: 30 },
    ]);
  });
});
