import {
  type Chat,
  CLOSE,
  type CreatedInvite,
  type Me,
  type Member,
  type PageSummary,
  type PageVersion,
  type ProjectSummary,
  type Rewrite,
  WITHDRAWN_NAME,
  type Withdrawal,
} from '@brainoid/contract';
import { describe, expect, it } from 'vitest';
import { createStandIn } from '../src/ai/stand-in.ts';
import { work } from '../src/ai/work.ts';
import { appendUpdate } from '../src/pages/content.ts';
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
  const page = await ok(
    call<PageSummary>(who, 'POST', `/projects/${slug}/pages`, { title: '共同のページ' }),
  );
  await appendUpdate(database.db, page.id, documentOf(text), userId);
  return page;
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
    });
    expect((await withdraw(alice)).status).toBe(204);
    for (const table of ['users', 'projects', 'pages', 'page_updates', 'chats', 'agent_runs']) {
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
    expect(await preview(bob)).toEqual({ vanishing: [], blocking: [] });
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

  it('共同のページの文章は残り、履歴の名前と、作った招待は消える', async () => {
    const aliceId = await enter(alice);
    const { slug } = await createBlankProject(alice, '読書会');
    await promote(slug, await join(slug, bob));
    const page = await write(slug, alice, aliceId, '最初の感想');
    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `/projects/${slug}/invites`));
    const path = `/projects/${slug}/pages/${page.id}`;
    const history = () => ok(call<PageVersion[]>(bob, 'GET', `${path}/versions`));
    expect(await history()).toMatchObject([{ names: ['alice'] }]);

    await ok(withdraw(alice));
    expect(await history()).toMatchObject([{ names: [WITHDRAWN_NAME] }]);
    const { rows } = await database.pool.query('select markdown from page_snapshots');
    expect(rows).toEqual([{ markdown: '最初の感想' }]);
    const members = await ok(call<Member[]>(bob, 'GET', `/projects/${slug}/members`));
    expect(members.map((member) => member.displayName)).toEqual(['bob']);
    await expectError(call(null, 'POST', '/invites/preview', { token }), 410, 'invite_invalid');
  });

  it('頼んだ人だけのAIの仕事は、途中でも止まり、費用の記録だけが残る', async () => {
    const aliceId = await enter(alice);
    const { slug } = await createBlankProject(alice, '読書会');
    await promote(slug, await join(slug, bob));
    const page = await write(slug, alice, aliceId, '直してほしい文章');
    await ok(call<Chat>(alice, 'POST', `/projects/${slug}/chats`, { question: '秘密の質問' }));
    await ok(
      call<Rewrite>(alice, 'POST', `/projects/${slug}/pages/${page.id}/rewrites`, {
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
    const page = await write(slug, alice, aliceId, '本文');
    const line = new Line();
    await line.start();
    try {
      const codes: number[] = [];
      let opened = false;
      const socket = new WebSocket(line.url);
      socket.onopen = async () => {
        const token = await signToken(alice);
        socket.send(JSON.stringify({ type: 'open', token, pageId: page.id, since: null }));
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

describe('退会したあと', () => {
  it('使っていたユーザー名は、ほかの人も、戻ってきた本人も使えない', async () => {
    await enter(alice);
    const { slug } = await createBlankProject(alice, '読書会');
    await promote(slug, await join(slug, bob));
    await ok(rename(alice, 'kenji'));
    await ok(withdraw(alice));
    for (const name of ['alice', 'kenji']) {
      await expectError(rename(bob, name), 409, 'username_taken');
    }
    const back = await ok(call<Me>(alice, 'POST', '/session'));
    expect(back.username).toBe('alice2');
    // 前のプロジェクトには、招待されるまで戻れない。
    expect(await ok(call(alice, 'GET', '/projects'))).toEqual([]);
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
