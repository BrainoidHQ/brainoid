import { ensureAccount } from '@brainoid/account-core';
import type { CreatedInvite, NoteSummary, NoteVersions } from '@brainoid/notes-contract';
import type { Me } from '@brainoid/shared-contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { purgeExpired } from '../../../app/src/parts/purging.ts';
import {
  alice,
  asking,
  bob,
  call,
  createBlankProject,
  database,
  expectError,
  ok,
  type Person,
  purge,
  useApi,
} from '../../../app/test/setup.ts';

useApi();

/** Plusの終わりを、いまからの時間で決める。 */
async function usePlus(who: Person, interval: string) {
  const { id } = await ok(call<Me>(who, 'POST', '/session'));
  await ensureAccount(database.db, asking.env, id);
  await database.pool.query(
    'update account.accounts set plus_until = now() + $2::interval where person_id = $1',
    [id, interval],
  );
}

describe('前の版を残す日数', () => {
  let slug: string;
  beforeEach(async () => {
    await ok(call(alice, 'POST', '/session'));
    slug = (await createBlankProject(alice, 'Notes')).slug;
    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `/projects/${slug}/invites`));
    await ok(call(bob, 'POST', '/invites/accept', { token }));
  });

  /** 今の本文の前に、何日か前の版があるノート。 */
  async function createOld(title: string, ...days: number[]): Promise<NoteSummary> {
    await ok(
      call(alice, 'POST', `/projects/${slug}/import`, { notes: [{ title, markdown: '今の本文' }] }),
    );
    const note = (await ok(
      call<NoteSummary | null>(alice, 'GET', `/projects/${slug}/note-by-title?title=${title}`),
    )) as NoteSummary;
    // 前の版を入れる番号を、先に空けておく。
    for (const query of [
      'update note_updates set seq = 1000 where note_id = $1',
      'update notes set indexed_seq = 1000, last_seq = 1000 where id = $1',
      `update note_snapshots set seq = 1000, saved_at = now() - interval '900 days' where note_id = $1`,
    ]) {
      await database.pool.query(query, [note.id]);
    }
    await database.pool.query(
      `insert into note_snapshots (id, note_id, seq, state, facts, markdown, user_ids, saved_at)
       select gen_random_uuid(), $1, 1000 - days, 'x', '{"type":null,"properties":[]}',
         days || '日前', '{}', now() - make_interval(days => days)
       from unnest($2::int[]) as days`,
      [note.id, days],
    );
    return note;
  }
  const history = async ({ id }: NoteSummary, query = '') =>
    ok(call<NoteVersions>(alice, 'GET', `/projects/${slug}/notes/${id}/versions${query}`));
  const daysOf = async (note: NoteSummary) => {
    const { rows } = await database.pool.query<{ markdown: string }>(
      'select markdown from note_snapshots where note_id = $1 order by seq desc',
      [note.id],
    );
    return rows.map(({ markdown }) => markdown);
  };

  it('持ち主がPlusなら、1年残る。ほかは30日で消え、今の本文はいつまでも残る', async () => {
    const note = await createOld('ノート', 20, 100, 364, 366);
    expect((await history(note)).days).toBe(30);
    await usePlus(alice, '1 month');
    expect((await history(note)).days).toBe(365);

    expect(await purge()).toMatchObject({ versions: 1 });
    expect(await daysOf(note)).toEqual(['今の本文', '20日前', '100日前', '364日前']);
    const { versions } = await history(note);
    const path = `/projects/${slug}/notes/${note.id}/versions/${versions[3]?.id}`;
    await ok(call(alice, 'POST', `${path}/restore`));
    expect((await history(note)).versions).toHaveLength(5);

    await usePlus(alice, '-31 days');
    expect((await history(note)).days).toBe(30);
    await purge();
    expect(await daysOf(note)).toEqual(['364日前', '20日前']);
  });

  it('長く残す版は、読むのに要る文字だけになる。今の本文は、そのまま開ける', async () => {
    const note = await createOld('ノート', 20, 100);
    await usePlus(alice, '1 month');
    await purge();
    const { rows } = await database.pool.query(
      'select octet_length(state) > 0 as has_state from note_snapshots where note_id = $1 order by seq desc',
      [note.id],
    );
    expect(rows.map((row) => row.has_state)).toEqual([true, true, false]);
  });

  it('終わっても、30日の間は消さない。払い直せば、そのまま残る', async () => {
    const note = await createOld('ノート', 100);
    await usePlus(alice, '1 month');
    await usePlus(alice, '-29 days');
    expect((await history(note)).days).toBe(30);
    expect(await purge()).toMatchObject({ versions: 0 });
    await usePlus(alice, '1 month');
    expect((await history(note)).days).toBe(365);
  });

  it('参加者だけがPlusでも、残らない。持ち主になれば残る', async () => {
    await usePlus(bob, '1 month');
    const note = await createOld('ノート', 100);
    expect((await history(note)).days).toBe(30);
    const { rows } = await database.pool.query(
      `select user_id from project_members where role <> 'owner'`,
    );
    await ok(
      call(alice, 'PATCH', `/projects/${slug}/members/${rows[0].user_id}`, { role: 'owner' }),
    );
    expect((await history(note)).days).toBe(365);
    expect(await purge()).toMatchObject({ versions: 0 });
  });

  it('Plusのないサーバーと、日数を決めたサーバーでは、その日数で消える', async () => {
    await usePlus(alice, '1 month');
    await createOld('ノート', 50, 100);
    const env = { ...asking.env, HISTORY_DAYS: 90 };
    const without = { ...env, STORAGE_GB_WITH_PLUS: undefined };
    expect(await purgeExpired(database.db, env)).toMatchObject({ versions: 0 });
    expect(await purgeExpired(database.db, without)).toMatchObject({ versions: 1 });
  });

  it('たくさんあれば、続きから読める', async () => {
    const note = await createOld('ノート', ...Array.from({ length: 450 }, (_, n) => n + 1));
    const first = await history(note);
    const second = await history(note, `?before=${first.next}`);
    const third = await history(note, `?before=${second.next}`);
    const pages = [first, second, third];
    expect(pages.map(({ versions }) => versions.length)).toEqual([200, 200, 51]);
    expect(third.next).toBeNull();
    expect(new Set(pages.flatMap(({ versions }) => versions.map(({ id }) => id))).size).toBe(451);
    await expectError(
      call(alice, 'GET', `/projects/${slug}/notes/${note.id}/versions?before=x`),
      400,
      'bad_request',
    );
  });
});
