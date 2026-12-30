import { randomUUID } from 'node:crypto';
import {
  type AccountPlan,
  type Chat,
  CLOSE,
  type CreatedInvite,
  DOCUMENT_FORMAT,
  type Me,
  type Member,
  type NoteSummary,
  type NoteVersion,
  type ProjectSummary,
  type Rewrite,
  WITHDRAWN_NAME,
  type Withdrawal,
} from '@brainoid/contract';
import { describe, expect, it, vi } from 'vitest';
import { createStandIn } from '../src/ai/stand-in.ts';
import { work } from '../src/ai/work.ts';
import { keepWriting, recordWriting, writtenToday } from '../src/limits/writing.ts';
import { appendUpdate } from '../src/notes/content.ts';
import { purgeExpired } from '../src/purge.ts';
import {
  alice,
  bob,
  call,
  callWithToken,
  createBlankProject,
  database,
  documentOf,
  expectError,
  ok,
  type Person,
  queue,
  signToken,
  useApi,
} from './setup.ts';
import { Line, until } from './sync-tools.ts';

/** 次に作る、仮の名前の文字。空なら、いつもどおりに作る。 */
const letters = vi.hoisted((): string[] => []);
vi.mock('../src/random.ts', async (load) => {
  const { randomLetters } = await load<typeof import('../src/random.ts')>();
  return { randomLetters: (length: number) => letters.shift() ?? randomLetters(length) };
});

useApi();

const enter = async (who: Person) => (await ok(call<Me>(who, 'POST', '/session'))).id;
const preview = (who: Person) => ok(call<Withdrawal>(who, 'GET', '/account/withdrawal'));
const withdraw = (who: Person) => call(who, 'DELETE', '/account');
const rename = (who: Person, username: string) => call(who, 'PATCH', '/account', { username });
const count = async (table: string) =>
  Number((await database.pool.query(`select count(*) from ${table}`)).rows[0].count);

async function join(slug: string, who: Person, host = alice): Promise<string> {
  const { token } = await ok(call<CreatedInvite>(host, 'POST', `/projects/${slug}/invites`));
  await ok(call(who, 'POST', '/invites/accept', { token }));
  return enter(who);
}
const promote = (slug: string, userId: string) =>
  ok(call(alice, 'PATCH', `/projects/${slug}/members/${userId}`, { role: 'owner' }));

async function write(slug: string, who: Person, userId: string, text: string) {
  const note = await ok(
    call<NoteSummary>(who, 'POST', `/projects/${slug}/notes`, { title: '共同のノート' }),
  );
  await appendUpdate(database.db, note.id, documentOf(text), userId);
  return note;
}

describe('退会', () => {
  it('自分だけのものは、削除済みのプロジェクトも含めて、すべて消える', async () => {
    const id = await enter(alice);
    const kept = await createBlankProject(alice, 'Notes');
    const deleted = await createBlankProject(alice, 'Old');
    await write(kept.slug, alice, id, 'ひとりごと');
    await ok(call(alice, 'POST', `/projects/${kept.slug}/chats`, { question: '何を書いた？' }));
    await ok(call(alice, 'DELETE', `/projects/${deleted.slug}`));

    expect(await preview(alice)).toEqual({
      vanishing: [
        { slug: kept.slug, name: 'Notes' },
        { slug: deleted.slug, name: 'Old' },
      ],
      blocking: [],
      isPaying: false,
    });
    expect((await withdraw(alice)).status).toBe(204);
    for (const table of ['users', 'projects', 'notes', 'note_updates', 'chats', 'agent_runs']) {
      expect(await count(table), table).toBe(0);
    }
    await expectError(call(alice, 'GET', '/projects'), 403, 'invite_required');
  });

  it('ほかの人がいて、所有者が自分だけなら、何も消さずに断る', async () => {
    await enter(alice);
    const { slug, name } = await createBlankProject(alice, '読書会');
    await createBlankProject(alice, 'Mine');
    const bobId = await join(slug, bob);
    expect((await preview(alice)).blocking).toEqual([{ slug, name }]);
    const refused = await withdraw(alice);
    expect(refused).toMatchObject({ status: 409, body: { error: { code: 'last_owner' } } });
    expect(refused.body.error.message).toContain('「読書会」');
    expect(await count('projects')).toBe(2);

    // 参加しているだけの人は、いつでも退会できる。
    expect(await preview(bob)).toMatchObject({ vanishing: [], blocking: [] });
    await promote(slug, bobId);
    expect((await withdraw(alice)).status).toBe(204);
    expect(await ok(call<ProjectSummary[]>(bob, 'GET', '/projects'))).toMatchObject([
      { slug, memberCount: 1 },
    ]);
  });

  it('削除したプロジェクトなら、ほかの人がいても一緒に消える', async () => {
    await enter(alice);
    const { slug } = await createBlankProject(alice, '読書会');
    await join(slug, bob);
    await ok(call(alice, 'DELETE', `/projects/${slug}`));
    expect(await preview(alice)).toMatchObject({ vanishing: [{ slug }], blocking: [] });
    expect((await withdraw(alice)).status).toBe(204);
    expect(await count('projects')).toBe(0);
  });

  it('共同のノートの文章は残り、履歴の名前と、作った招待は消える', async () => {
    const aliceId = await enter(alice);
    const { slug } = await createBlankProject(alice, '読書会');
    await promote(slug, await join(slug, bob));
    const note = await write(slug, alice, aliceId, '最初の感想');
    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `/projects/${slug}/invites`));
    const path = `/projects/${slug}/notes/${note.id}`;
    const history = () => ok(call<NoteVersion[]>(bob, 'GET', `${path}/versions`));
    expect(await history()).toMatchObject([{ names: ['alice'] }]);

    await ok(withdraw(alice));
    expect(await history()).toMatchObject([{ names: [WITHDRAWN_NAME] }]);
    const { rows } = await database.pool.query('select markdown from note_snapshots');
    expect(rows).toEqual([{ markdown: '最初の感想' }]);
    const members = await ok(call<Member[]>(bob, 'GET', `/projects/${slug}/members`));
    expect(members.map((member) => member.displayName)).toEqual(['bob']);
    await expectError(call(null, 'POST', '/invites/preview', { token }), 410, 'invite_invalid');
  });

  it('頼んだ人だけのAIの仕事は、途中でも止まり、費用の記録だけが残る', async () => {
    const aliceId = await enter(alice);
    const { slug } = await createBlankProject(alice, '読書会');
    await promote(slug, await join(slug, bob));
    const note = await write(slug, alice, aliceId, '直してほしい文章');
    await ok(call<Chat>(alice, 'POST', `/projects/${slug}/chats`, { question: '秘密の質問' }));
    await ok(
      call<Rewrite>(alice, 'POST', `/projects/${slug}/notes/${note.id}/rewrites`, {
        order: { action: 'clarify' },
        text: '直してほしい文章',
        isPart: false,
      }),
    );
    await ok(withdraw(alice));
    expect(await count('chats')).toBe(0);
    expect(await count('chat_turns')).toBe(0);
    expect(await count('rewrites')).toBe(0);

    expect(queue.runs).toHaveLength(2);
    for (const run of queue.runs) {
      expect(await work(database.db, createStandIn(), run)).toBe('finished');
    }
    const { rows } = await database.pool.query(
      'select status, user_id, stop_requested from agent_runs',
    );
    expect(rows).toEqual(
      Array.from({ length: 2 }, () => ({
        status: 'stopped',
        user_id: null,
        stop_requested: true,
      })),
    );
  });

  it('開いている画面は、その場で切れる', async () => {
    const aliceId = await enter(alice);
    const { slug } = await createBlankProject(alice, '読書会');
    await promote(slug, await join(slug, bob));
    const note = await write(slug, alice, aliceId, '本文');
    const line = new Line();
    await line.start();
    try {
      const codes: number[] = [];
      let opened = false;
      const socket = new WebSocket(line.url);
      socket.onopen = async () => {
        const token = await signToken(alice);
        socket.send(
          JSON.stringify({
            type: 'open',
            token,
            noteId: note.id,
            format: DOCUMENT_FORMAT,
            since: null,
          }),
        );
      };
      socket.onmessage = () => {
        opened = true;
      };
      socket.onclose = ({ code }) => codes.push(code);
      await until(() => opened, '開く');
      await ok(withdraw(alice));
      await until(() => codes.length > 0, '切れる');
      expect(codes).toEqual([CLOSE.gone]);
    } finally {
      await line.close();
    }
  });
});

describe('利用を止められる途中', () => {
  it('先に止められていたら、退会できない。登録し直して、使い続けることはできない', async () => {
    await enter(alice);
    const client = await database.openClient();
    try {
      await client.query('begin');
      await client.query("update users set disabled_at = now(), disabled_reason = '荒らし'");
      const leaving = withdraw(alice);
      await until(async () => {
        const { rows } = await database.pool.query(
          `select 1 from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'`,
        );
        return rows.length > 0;
      }, '退会が待ち始める');
      await client.query('commit');
      await expectError(leaving, 403, 'account_disabled');
    } finally {
      await client.end();
    }
    expect(await count('users')).toBe(1);
    await expectError(call(alice, 'POST', '/session'), 403, 'account_disabled');
  });
});

describe('退会したあと', () => {
  it('仮の名前も、次に登録した人の仮の名前にはならない', async () => {
    letters.push('abcdef');
    await enter(alice);
    await ok(withdraw(alice));
    letters.push('abcdef', 'ghijkm');
    const me = await ok(call<Me>(alice, 'POST', '/session'));
    expect(me.username).toBe('user-ghijkm');
  });

  it('登録し直しても、今日書いた量は戻らない', async () => {
    const before = await enter(alice);
    await recordWriting(database.db, new Map([[before, 1_000]]));
    await ok(withdraw(alice));
    expect(await writtenToday(database.db, before)).toBe(0);
    await purgeExpired(database.db);
    // メールアドレスや名前が変わっても、2度は足さない。
    for (const _ of [1, 2]) {
      const id = await enter(alice);
      expect(await writtenToday(database.db, id)).toBe(1_000);
    }
    expect(await count('daily_writing')).toBe(1);
  });

  it('退会と登録し直しがほとんど同時でも、今日書いた量は、足し合わせて残る', async () => {
    const authUid = alice.uid;
    for (const bytes of [1_000, 500]) {
      const id = randomUUID();
      await recordWriting(database.db, new Map([[id, bytes]]));
      await keepWriting(database.db, { id, authUid });
    }
    const id = await enter(alice);
    expect(await writtenToday(database.db, id)).toBe(1_500);
  });

  it('使っていたユーザー名は、ほかの人も、戻ってきた本人も使えない', async () => {
    await enter(alice);
    const { slug } = await createBlankProject(alice, '読書会');
    await promote(slug, await join(slug, bob));
    for (const name of ['高木', 'Kenji']) await ok(rename(alice, name));
    await ok(withdraw(alice));
    for (const name of ['高木', 'kenji']) {
      await expectError(rename(bob, name), 409, 'username_taken');
    }
    await ok(call<Me>(alice, 'POST', '/session'));
    await expectError(rename(alice, 'kenji'), 409, 'username_taken');
    // 名前は、どの表にも残っていない。
    const { rows } = await database.pool.query(
      `select name from usernames union all select name_key from usernames
       union all select name_hash from retired_usernames`,
    );
    expect(rows.map(({ name }) => name).join()).not.toMatch(/高木|kenji/i);
    // 前のプロジェクトには、招待されるまで戻れない。
    expect(await ok(call(alice, 'GET', '/projects'))).toEqual([]);
  });

  it('登録し直しても、今月使ったAIの分は戻らない。月が替わると、記録も消える', async () => {
    const aliceId = await enter(alice);
    const { slug } = await createBlankProject(alice, '自分だけのノート');
    // 無料プランで使えるのは、試験では5ドル。
    await database.pool.query(
      `insert into agent_runs (id, project_id, question, status, cost, payer_id)
       select gen_random_uuid(), id, '聞く', 'done', 5000000, $1 from projects where slug = $2`,
      [aliceId, slug],
    );
    await ok(withdraw(alice));
    expect(await count('agent_runs')).toBe(0);

    await enter(alice);
    const again = await createBlankProject(alice, '2つ目');
    const ask = () =>
      call(alice, 'POST', `/projects/${again.slug}/chats`, { question: 'まとめて' });
    await expectError(ask(), 429, 'ai_limit');
    expect(await ok(call<AccountPlan>(alice, 'GET', '/account/plan'))).toMatchObject({ used: 1 });
    // だれのものかは、番号からしか確かめられない形で残す。
    const { rows } = await database.pool.query('select * from withdrawn_costs');
    expect(rows).toMatchObject([{ cost: '5000000', is_erased: true }]);
    expect(JSON.stringify(rows)).not.toContain(alice.uid);

    await database.pool.query("update withdrawn_costs set created_at = now() - interval '32 days'");
    await ok(ask());
    await purgeExpired(database.db);
    expect(await count('withdrawn_costs')).toBe(0);
  });

  it('退会で消えるプロジェクトで、ほかの人が使った分も、残るプロジェクトの分も、1回だけ数える', async () => {
    const aliceId = await enter(alice);
    const mine = await createBlankProject(alice, '消えるノート');
    const bobId = await join(mine.slug, bob);
    const shared = await createBlankProject(alice, '残るノート');
    await promote(shared.slug, await join(shared.slug, bob));
    await ok(call(alice, 'DELETE', `/projects/${mine.slug}`));
    const spend = (slug: string, payerId: string, cost: number) =>
      database.pool.query(
        `insert into agent_runs (id, project_id, question, status, cost, payer_id)
         select gen_random_uuid(), id, '聞く', 'done', $3, $1 from projects where slug = $2`,
        [payerId, slug, cost],
      );
    await spend(mine.slug, aliceId, 1);
    await spend(mine.slug, bobId, 20);
    await spend(shared.slug, aliceId, 300);
    await spend(shared.slug, bobId, 4_000);
    await ok(withdraw(alice));
    const { rows } = await database.pool.query(
      'select cost::int, is_erased from withdrawn_costs order by cost',
    );
    expect(rows).toEqual([
      { cost: 1, is_erased: true },
      { cost: 20, is_erased: true },
      { cost: 300, is_erased: false },
    ]);
  });

  it('ログインし直したばかりでなければ、退会も登録もできない', async () => {
    const stale = await signToken(alice, { auth_time: Math.floor(Date.now() / 1000) - 600 });
    const refused = { status: 403, body: { error: { code: 'stale_sign_in' } } };
    expect(await callWithToken(stale)).toMatchObject(refused);
    const id = await enter(alice);
    // 登録してあれば、前にログインしたままでも使える。
    expect(await callWithToken(stale)).toMatchObject({ status: 200, body: { id } });
    expect(await callWithToken(stale, '/account', 'DELETE')).toMatchObject(refused);
    expect(await count('users')).toBe(1);
    await ok(withdraw(alice));
    expect(await callWithToken(stale)).toMatchObject(refused);
    expect(await count('users')).toBe(0);
  });

  it('停止された人は、退会して登録し直すことができない', async () => {
    await enter(alice);
    await database.pool.query('update users set disabled_at = now()');
    await expectError(withdraw(alice), 403, 'account_disabled');
  });

  it('退会と参加が重なっても、所有者のいないプロジェクトは残らない', async () => {
    await enter(alice);
    const { slug } = await createBlankProject(alice, '読書会');
    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `/projects/${slug}/invites`));
    const [left] = await Promise.all([
      withdraw(alice),
      call(bob, 'POST', '/invites/accept', { token }),
    ]);
    const { rows } = await database.pool.query(
      `select count(*) filter (where role = 'owner')::int as owners from project_members group by project_id`,
    );
    expect(rows).toEqual(left.status === 204 ? [] : [{ owners: 1 }]);
  });
});
