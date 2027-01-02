import {
  type CreatedInvite,
  type Invite,
  type InvitePreview,
  type Member,
  type NoteList,
  PROJECT_SLUGS_MAX,
  type ProjectSummary,
} from '@brainoid/notes-contract';
import type { Me } from '@brainoid/shared-contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { purgeExpired } from '../../../app/src/parts/purging.ts';
import {
  alice,
  bob,
  call,
  carol,
  database,
  expectError,
  ok,
  type Person,
  useApi,
} from '../../../app/test/setup.ts';
import { GUIDE_TITLE, guideText } from '../../core/src/projects/guide.ts';

useApi();
beforeEach(() => ok(call(alice, 'POST', '/session')));

const create = (name: string, who = alice) =>
  ok(call<ProjectSummary>(who, 'POST', '/projects', { name }));
const invite = (slug: string, who = alice) =>
  ok(call<CreatedInvite>(who, 'POST', `/projects/${slug}/invites`));
const accept = (who: Person, token: string) =>
  call<{ slug: string }>(who, 'POST', '/invites/accept', { token });
const list = (who: Person) => ok(call<ProjectSummary[]>(who, 'GET', '/projects'));
it('新しいプロジェクトには、書き換えて試せる使い方のノートが入っている', async () => {
  const { slug } = await create('Notes');
  const { notes } = await ok(call<NoteList>(alice, 'GET', `/projects/${slug}/notes`));
  expect(notes.map((note) => note.title)).toEqual([GUIDE_TITLE]);
  const { rows } = await database.pool.query('select markdown from note_snapshots');
  // 書いたとおりの行になり、見本の記号が、意図せずリンクや書式にならない。
  expect(rows).toEqual([{ markdown: guideText(true) }]);
  expect(guideText(false)).not.toContain('AI');
});

const idOf = async (who: Person) => (await ok(call<Me>(who, 'POST', '/session'))).id;

async function join(slug: string, who: Person): Promise<string> {
  await ok(accept(who, (await invite(slug)).token));
  return idOf(who);
}

describe('プロジェクト', () => {
  it('名前だけで作れて、作った人が所有者になる', async () => {
    const project = await create('Reading Notes');
    expect(project).toMatchObject({
      slug: 'reading-notes',
      name: 'Reading Notes',
      role: 'owner',
      memberCount: 1,
      purgeAt: null,
    });
    expect(await list(alice)).toEqual([project]);
    // 所有者は替われるので、作った人は別に残しておく。
    const { rows } = await database.pool.query('select created_by from projects');
    expect(rows).toEqual([{ created_by: await idOf(alice) }]);
  });

  it('日本語の名前や、使えない名前でも、URLの名前が決まる', async () => {
    for (const name of ['読書メモ', 'a', '---']) {
      expect((await create(name)).slug).toMatch(/^[a-z0-9]{10}$/);
    }
  });

  it('ほかの画面と同じ名前も、そのままURLに使える', async () => {
    expect((await create('Admin')).slug).toBe('admin');
  });

  it('同じ名前でも作れる。同時に作っても失敗しない', async () => {
    const made = await Promise.all(Array.from({ length: 4 }, () => create('Notes')));
    expect(new Set(made.map((project) => project.slug)).size).toBe(4);
  });

  it('名前とURLの名前を変えられる。使用中の名前は断る', async () => {
    const { slug } = await create('First');
    await create('Second');
    const renamed = await ok(
      call<ProjectSummary>(alice, 'PATCH', `/projects/${slug}`, {
        name: '一番目',
        slug: 'ichiban',
      }),
    );
    expect(renamed).toMatchObject({ name: '一番目', slug: 'ichiban' });
    await expectError(
      call(alice, 'PATCH', '/projects/ichiban', { slug: 'second' }),
      409,
      'slug_taken',
    );
    await expectError(
      call(alice, 'PATCH', '/projects/ichiban', { slug: 'API' }),
      400,
      'bad_request',
    );
  });

  it('前のURLの名前でも、同じプロジェクトに着く。ほかのプロジェクトは使えない', async () => {
    const { slug: before, id } = await create('First');
    const { slug: other } = await create('Second');
    const rename = (from: string, slug: string) =>
      call<ProjectSummary>(alice, 'PATCH', `/projects/${from}`, { slug });
    await ok(rename(before, 'ichiban'));

    expect(await ok(call(alice, 'GET', `/projects/${before}`))).toMatchObject({
      id,
      slug: 'ichiban',
    });
    // 参加していない人には、前の名前を使っていたことも伝えない。
    await join(other, bob);
    await expectError(call(bob, 'GET', `/projects/${before}`), 404, 'not_found');

    await expectError(rename(other, before), 409, 'slug_taken');
    expect((await create('First')).slug).toMatch(/^first-[a-z0-9]{6}$/);
    // 断られた変更は、何も残さない。
    expect(await ok(call(alice, 'GET', `/projects/${other}`))).toMatchObject({ slug: other });

    // 使っていたプロジェクトは、元の名前に戻せる。そのあとも、両方の名前で着く。
    expect(await ok(rename('ichiban', before))).toMatchObject({ slug: before });
    expect(await ok(call(alice, 'GET', '/projects/ichiban'))).toMatchObject({ id, slug: before });
  });

  it('URLの名前は、いくつも持てない。前の名前には、いつでも戻せる', async () => {
    const { slug } = await create('First');
    const rename = (to: string) =>
      call<ProjectSummary>(alice, 'PATCH', `/projects/${slug}`, { slug: to });
    for (let n = 2; n <= PROJECT_SLUGS_MAX; n++) await ok(rename(`name-${n}`));
    await expectError(rename('one-more'), 400, 'bad_request');
    expect(await ok(rename('name-2'))).toMatchObject({ slug: 'name-2' });
    await expectError(call(alice, 'GET', '/projects/one-more'), 404, 'not_found');
  });
});

describe('参加していない人', () => {
  it('何をしても「見つからない」になり、存在を知られない', async () => {
    const { slug } = await create('Secret');
    await join((await create('Other')).slug, bob);
    const aliceId = await idOf(alice);
    const attempts: [string, string, unknown?][] = [
      ['GET', `/projects/${slug}`],
      ['PATCH', `/projects/${slug}`, { name: 'x' }],
      ['DELETE', `/projects/${slug}`],
      ['POST', `/projects/${slug}/restore`],
      ['GET', `/projects/${slug}/members`],
      ['PATCH', `/projects/${slug}/members/${aliceId}`, { role: 'member' }],
      ['DELETE', `/projects/${slug}/members/${aliceId}`],
      ['GET', `/projects/${slug}/invites`],
      ['POST', `/projects/${slug}/invites`],
      ['DELETE', `/projects/${slug}/invites/${aliceId}`],
    ];
    const missing = await call(bob, 'GET', '/projects/does-not-exist');
    for (const [method, path, body] of attempts) {
      expect(await call(bob, method, path, body), `${method} ${path}`).toEqual(missing);
    }
  });
});

describe('招待', () => {
  it('リンクを受けた人が登録され、参加者になる', async () => {
    const { slug } = await create('Team');
    const { token } = await invite(slug);
    expect(
      await ok(call<InvitePreview>(null, 'POST', '/invites/preview', { token })),
    ).toMatchObject({ projectName: 'Team', invitedByName: 'alice' });

    expect(await ok(accept(bob, token))).toEqual({ slug });
    expect(await list(bob)).toMatchObject([{ slug, role: 'member', memberCount: 2 }]);
  });

  it('開き直しても、役割は変わらず、人数にも数えない', async () => {
    const { slug } = await create('Team');
    const { token } = await invite(slug);
    await ok(accept(alice, token));
    await ok(accept(bob, token));
    await ok(accept(bob, token));
    expect(await ok(call(alice, 'GET', `/projects/${slug}`))).toMatchObject({ role: 'owner' });
    expect(await ok(call<Invite[]>(alice, 'GET', `/projects/${slug}/invites`))).toMatchObject([
      { useCount: 1 },
    ]);
  });

  it('取り消し、期限切れ、削除済み、でたらめのリンクは使えない', async () => {
    const { slug } = await create('Team');
    const revoked = await invite(slug);
    await ok(call(alice, 'DELETE', `/projects/${slug}/invites/${revoked.id}`));
    await expectError(accept(bob, revoked.token), 410, 'invite_invalid');
    await expectError(
      call(alice, 'DELETE', `/projects/${slug}/invites/${revoked.id}`),
      404,
      'not_found',
    );

    const expired = await invite(slug);
    await database.pool.query(
      "update project_invites set expires_at = now() - interval '1 second'",
    );
    await expectError(accept(bob, expired.token), 410, 'invite_invalid');

    const orphaned = await invite(slug);
    await ok(call(alice, 'DELETE', `/projects/${slug}`));
    await expectError(accept(bob, orphaned.token), 410, 'invite_invalid');
    await expectError(accept(bob, 'nonsense'), 410, 'invite_invalid');
    await expectError(call(bob, 'POST', '/session'), 403, 'invite_required');
  });

  it('トークンそのものは、データベースにも一覧にも残らない', async () => {
    const { slug } = await create('Team');
    const { token } = await invite(slug);
    const { rows } = await database.pool.query('select * from project_invites');
    expect(JSON.stringify(rows)).not.toContain(token);
    const invites = await ok(call(alice, 'GET', `/projects/${slug}/invites`));
    expect(JSON.stringify(invites)).not.toContain(token);
  });

  it('参加者は招待を扱えない', async () => {
    const { slug } = await create('Team');
    await join(slug, bob);
    await expectError(call(bob, 'POST', `/projects/${slug}/invites`), 403, 'forbidden');
    await expectError(call(bob, 'GET', `/projects/${slug}/invites`), 403, 'forbidden');
  });

  it('停止された人は、招待を受けても戻れない', async () => {
    const { slug } = await create('Team');
    await join(slug, bob);
    await database.pool.query("update users set disabled_at = now() where auth_uid = 'uid-bob'");
    await expectError(accept(bob, (await invite(slug)).token), 403, 'account_disabled');
  });
});

describe('参加者', () => {
  it('メールアドレスは、所有者と本人にだけ見える', async () => {
    const { slug } = await create('Team');
    await join(slug, bob);
    await join(slug, carol);
    const emails = async (who: Person) =>
      (await ok(call<Member[]>(who, 'GET', `/projects/${slug}/members`))).map((m) => m.email);
    expect(await emails(alice)).toEqual([alice.email, bob.email, carol.email]);
    expect(await emails(bob)).toEqual([null, bob.email, null]);
  });

  it('参加者は自分で抜けられるが、ほかの人を外したり役割を変えたりできない', async () => {
    const { slug } = await create('Team');
    const bobId = await join(slug, bob);
    const carolId = await join(slug, carol);
    const member = (id: string) => `/projects/${slug}/members/${id}`;
    await expectError(call(bob, 'DELETE', member(carolId)), 403, 'forbidden');
    await expectError(call(bob, 'PATCH', member(bobId), { role: 'owner' }), 403, 'forbidden');
    await expectError(call(bob, 'DELETE', `/projects/${slug}`), 403, 'forbidden');
    await ok(call(bob, 'DELETE', member(bobId)));
    expect(await list(bob)).toEqual([]);
  });

  it('所有者は1人以上残る', async () => {
    const { slug } = await create('Team');
    const aliceId = await idOf(alice);
    const bobId = await join(slug, bob);
    const member = (id: string) => `/projects/${slug}/members/${id}`;
    await expectError(call(alice, 'DELETE', member(aliceId)), 409, 'last_owner');
    await expectError(call(alice, 'PATCH', member(aliceId), { role: 'member' }), 409, 'last_owner');
    await ok(call(alice, 'PATCH', member(bobId), { role: 'owner' }));
    await ok(call(alice, 'DELETE', member(aliceId)));
    expect(await list(bob)).toMatchObject([{ role: 'owner', memberCount: 1 }]);
  });

  it('2人の所有者が同時に抜けても、片方は残る', async () => {
    const aliceId = await idOf(alice);
    for (let i = 0; i < 10; i++) {
      const { slug } = await create(`Race ${i}`);
      const bobId = await join(slug, bob);
      await ok(call(alice, 'PATCH', `/projects/${slug}/members/${bobId}`, { role: 'owner' }));
      const results = await Promise.all([
        call(alice, 'DELETE', `/projects/${slug}/members/${aliceId}`),
        call(bob, 'DELETE', `/projects/${slug}/members/${bobId}`),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([204, 409]);
    }
  });

  it('番号の形をしていない相手や、参加していない相手は404', async () => {
    const { slug } = await create('Team');
    const unknown = '00000000-0000-7000-8000-000000000000';
    await expectError(call(alice, 'DELETE', `/projects/${slug}/members/xyz`), 404, 'not_found');
    await expectError(
      call(alice, 'DELETE', `/projects/${slug}/members/${unknown}`),
      404,
      'not_found',
    );
  });
});

describe('削除と復元', () => {
  it('削除すると参加者からは消え、所有者は30日以内なら戻せる', async () => {
    const { slug } = await create('Team');
    await join(slug, bob);
    await ok(call(alice, 'DELETE', `/projects/${slug}`));

    expect(await list(bob)).toEqual([]);
    const [deleted] = await list(alice);
    const days = (Date.parse(deleted?.purgeAt ?? '') - Date.now()) / 86_400_000;
    expect(days).toBeCloseTo(30, 1);
    await expectError(call(alice, 'GET', `/projects/${slug}`), 404, 'not_found');
    await expectError(call(bob, 'POST', `/projects/${slug}/restore`), 404, 'not_found');

    await ok(call(alice, 'POST', `/projects/${slug}/restore`));
    expect(await list(bob)).toMatchObject([{ slug, purgeAt: null }]);
  });

  it('30日過ぎたものだけが完全に消える', async () => {
    const old = await create('Old');
    await invite(old.slug);
    const recent = await create('Recent');
    await create('Alive');
    await ok(call(alice, 'DELETE', `/projects/${old.slug}`));
    await ok(call(alice, 'DELETE', `/projects/${recent.slug}`));
    await database.pool.query(
      "update projects set deleted_at = now() - interval '31 days' where slug = $1",
      [old.slug],
    );
    expect(await purgeExpired(database.db)).toMatchObject({ projects: 1, invites: 0 });
    expect((await list(alice)).map((project) => project.slug)).toEqual([recent.slug, 'alive']);
    // 完全に消えたら、URLの名前も空く。元に戻せる間は、空かない。
    expect((await create('Old')).slug).toBe('old');
    expect((await create('Recent')).slug).not.toBe('recent');
  });
});
