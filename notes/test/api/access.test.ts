import type {
  CreatedInvite,
  NoteKind,
  NoteSummary,
  ProjectSummary,
  Reply as ReplyNote,
} from '@brainoid/notes-contract';
import {
  appendUpdate,
  claimRun,
  exportProject,
  indexNote,
  loadDocument,
  renewRun,
} from '@brainoid/notes-core';
import { formatFacts } from '@brainoid/notes-document';
import { readDocument } from '@brainoid/notes-document/server';
import type { Me } from '@brainoid/shared-contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { marksIn, scripted } from '../../../app/test/ai-tools.ts';
import {
  alice,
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
  type Reply,
  useApi,
} from '../../../app/test/setup.ts';
import { until } from '../../../app/test/sync-tools.ts';
import { work } from '../../worker/src/work.ts';

/** 操作の途中で、外されたり、所有者でなくなったりした人のこと。外したあとに、その人のしたことが残らないようにする。 */

useApi();

let aliceId: string;
let bobId: string;
let project: ProjectSummary;
let root: string;
const query = async <T>(sql: string, values: unknown[] = []) =>
  (await database.pool.query(sql, values)).rows as T[];

const enter = async (who: Person) => (await ok(call<Me>(who, 'POST', '/session'))).id;
const invite = (who: Person) => ok(call<CreatedInvite>(who, 'POST', `${root}/invites`));
const accept = (who: Person, { token }: { token: string }) =>
  call(who, 'POST', '/invites/accept', { token });
const setRole = (userId: string, role: 'owner' | 'member') =>
  ok(call(alice, 'PATCH', `${root}/members/${userId}`, { role }));

beforeEach(async () => {
  aliceId = await enter(alice);
  project = await createBlankProject(alice, '読書会');
  root = `/projects/${project.slug}`;
  await ok(accept(bob, await invite(alice)));
  bobId = await enter(bob);
});

async function write(title: string, markdown: string, kind: NoteKind = 'note') {
  const note = await ok(call<NoteSummary>(alice, 'POST', `${root}/notes`, { title, kind }));
  await appendUpdate(database.db, note.id, documentOf(markdown), aliceId);
  await indexNote(database.db, note.id);
  return note;
}
async function read({ id }: { id: string }): Promise<string> {
  const { document } = await loadDocument(database.db, id);
  const text = formatFacts(document.facts(), readDocument(document.encode()));
  document.destroy();
  return text;
}

const isWaiting = async () =>
  (
    await query(
      `select 1 from pg_stat_activity
       where datname = current_database() and wait_event_type = 'Lock'`,
    )
  ).length > 0;

/** ほかの人が変えている途中に、操作が届いたことにする。操作が待ち始めるか、終わったら、変えた分を確定する。 */
async function during<T>(change: string, values: unknown[], act: () => Promise<T>): Promise<T> {
  const client = await database.openClient();
  try {
    await client.query('begin');
    await client.query('select 1 from projects where id = $1 for update', [project.id]);
    await client.query(change, values);
    let isDone = false;
    const acting = act().finally(() => {
      isDone = true;
    });
    await until(async () => isDone || (await isWaiting()), '待ち始める');
    await client.query('commit');
    return await acting;
  } finally {
    await client.end();
  }
}
const whileRemoving = <T>(act: () => Promise<T>) =>
  during('delete from project_members where user_id = $1', [bobId], act);
const whileDemoting = <T>(act: () => Promise<T>) =>
  during("update project_members set role = 'member' where user_id = $1", [bobId], act);

/** ノートと、その書き換えの記録。 */
const contents = () =>
  query(
    `select id, title, kind, is_provisional, deleted_at, published_at,
       (select count(*)::int from note_updates where note_id = notes.id) as updates,
       (select count(*)::int from note_aliases where note_id = notes.id) as aliases
     from notes order by id`,
  );

describe('外されている途中に届いた操作は、残らない', () => {
  type Act = (note: NoteSummary) => Promise<Reply<unknown>>;
  const acts: [string, Act][] = [
    ['ノートを作る', () => call(bob, 'POST', `${root}/notes`, { title: '新しいノート' })],
    [
      '取り込む',
      () => call(bob, 'POST', `${root}/import`, { notes: [{ title: '外から', markdown: '文' }] }),
    ],
    ['用意されたクラスを足す', () => call(bob, 'POST', `${root}/preset-classes`, { title: '本' })],
    ['改名する', ({ id }) => call(bob, 'PATCH', `${root}/notes/${id}`, { title: '別の名前' })],
    ['種類を変える', ({ id }) => call(bob, 'PATCH', `${root}/notes/${id}`, { kind: 'class' })],
    ['削除する', ({ id }) => call(bob, 'DELETE', `${root}/notes/${id}`)],
    ['使うと決める', ({ id }) => call(bob, 'POST', `${root}/notes/${id}/keep`)],
  ];
  it.each(acts)('%s', async (_, act) => {
    const note = await write('ノート', '本文');
    await query('update notes set is_provisional = true');
    const before = await contents();
    await expectError(
      whileRemoving(() => act(note)),
      404,
      'not_found',
    );
    expect(await contents()).toEqual(before);
  });

  it('元に戻す', async () => {
    const note = await write('ノート', '本文');
    await ok(call(alice, 'DELETE', `${root}/notes/${note.id}`));
    const before = await contents();
    const restore = () => call(bob, 'POST', `${root}/notes/${note.id}/restore`);
    await expectError(whileRemoving(restore), 404, 'not_found');
    expect(await contents()).toEqual(before);
  });

  it('書いた本文', async () => {
    const note = await write('ノート', '本文');
    const before = await contents();
    const save = () => appendUpdate(database.db, note.id, documentOf('続き'), bobId);
    expect(await whileRemoving(save)).toBeNull();
    expect(await contents()).toEqual(before);
    expect(await query('select disabled_at from users where id = $1', [bobId])).toHaveLength(1);
  });

  it('AIに頼む', async () => {
    const note = await write('ノート', 'これは？ @AI');
    const question = (await marksIn(note)).find(({ text }) => text === '@AI')?.id;
    const ask = () => call(bob, 'POST', `${root}/notes/${note.id}/replies`, { question });
    await expectError(whileRemoving(ask), 404, 'not_found');
    const chat = () => call(bob, 'POST', `${root}/chats`, { question: '何がある？' });
    await query('insert into project_members (project_id, user_id, role) values ($1, $2, $3)', [
      project.id,
      bobId,
      'member',
    ]);
    await expectError(whileRemoving(chat), 404, 'not_found');
    expect(await query('select id from agent_runs')).toEqual([]);
  });

  it('AIの返事を止める。頼んだ人だけの変更案は、ほかの人には止められない', async () => {
    const note = await write('ノート', 'これは？ @AI');
    const question = (await marksIn(note)).find(({ text }) => text === '@AI')?.id;
    const path = `${root}/notes/${note.id}`;
    const { id } = await ok(call<ReplyNote>(alice, 'POST', `${path}/replies`, { question }));
    const rewrite = await ok(
      call<{ id: string }>(alice, 'POST', `${path}/rewrites`, {
        order: { action: 'clarify' },
        text: 'これは？',
        isPart: true,
      }),
    );
    const isStopped = async (runId: string) =>
      (await query('select stop_requested as it from agent_runs where id = $1', [runId]))[0];

    await expectError(call(bob, 'POST', `${path}/replies/${rewrite.id}/stop`), 404, 'not_found');
    expect(await isStopped(rewrite.id)).toEqual({ it: false });
    const stop = () => call(bob, 'POST', `${path}/replies/${id}/stop`);
    await expectError(whileRemoving(stop), 404, 'not_found');
    expect(await isStopped(id)).toEqual({ it: false });
  });

  it('AIの提案を決める', async () => {
    const note = await write('ノート', '本文');
    const [run] = await query<{ id: string }>(
      `insert into agent_runs (id, project_id, question, status, cost)
       values (gen_random_uuid(), $1, '', 'done', 0) returning id`,
      [project.id],
    );
    const [suggestion] = await query<{ id: string }>(
      `insert into link_suggestions
         (id, note_id, run_id, relation_key, relation_name, target_key, target_title)
       values (gen_random_uuid(), $1, $2, '著者', '著者', '賢治', '賢治') returning id`,
      [note.id, run?.id],
    );
    const path = `${root}/notes/${note.id}/suggestions/${suggestion?.id}`;
    const decide = () => call(bob, 'POST', path, { accept: true });
    await expectError(whileRemoving(decide), 404, 'not_found');
    expect(await query('select status from link_suggestions')).toEqual([{ status: 'open' }]);
  });

  it('エージェントの回を取り消す', async () => {
    const agent = await write('係', '働く', 'agent');
    const written = await write('AIのノート', '本文');
    const filled = await write('本', '読んだ日:: 2026-01-31\n\n本文');
    const [run] = await query<{ id: string }>(
      `insert into agent_runs
         (id, project_id, note_id, agent_id, question, status, cost, writes, fills)
       values (gen_random_uuid(), $1, $2, $3, '', 'done', 0, array[$4::uuid],
         '[{"name":"読んだ日","values":["2026-01-31"]}]') returning id`,
      [project.id, filled.id, agent.id, written.id],
    );
    await query('update notes set is_provisional = true where id = $1', [written.id]);
    const before = await contents();
    const undo = () => call(bob, 'POST', `${root}/runs/${run?.id}/undo`);
    await expectError(whileRemoving(undo), 404, 'not_found');
    expect(await contents()).toEqual(before);
    expect(await query('select undone_at from agent_runs')).toEqual([{ undone_at: null }]);
  });
});

describe('所有者でなくされている途中に届いた、所有者だけの操作は、残らない', () => {
  beforeEach(() => setRole(bobId, 'owner'));

  type Act = (note: NoteSummary) => Promise<Reply<unknown>>;
  const permission = { webSearch: true, fillsProperties: false };
  const approval = { text: '働く', timeZone: 'Asia/Tokyo', ...permission };
  const acts: [string, Act][] = [
    ['一般公開する', ({ id }) => call(bob, 'PUT', `${root}/notes/${id}/publication`)],
    ['公開を終了', ({ id }) => call(bob, 'DELETE', `${root}/notes/${id}/publication`)],
    ['招待を作る', () => call(bob, 'POST', `${root}/invites`)],
    ['プロジェクトの名前を変える', () => call(bob, 'PATCH', root, { name: '別の名前' })],
    ['プロジェクトを削除する', () => call(bob, 'DELETE', root)],
    ['承認する', ({ id }) => call(bob, 'POST', `${root}/notes/${id}/agent/approve`, approval)],
    ['エージェントを止める', ({ id }) => call(bob, 'POST', `${root}/notes/${id}/agent/stop`)],
    ['今すぐ実行する', ({ id }) => call(bob, 'POST', `${root}/notes/${id}/agent/run`)],
    [
      '指示を確かめる',
      ({ id }) =>
        call(bob, 'POST', `${root}/notes/${id}/agent/check`, { text: '働く', ...permission }),
    ],
  ];
  it.each(acts)('%s', async (_, act) => {
    const note = await write('係', '働く', 'agent');
    await ok(call(alice, 'POST', `${root}/notes/${note.id}/agent/approve`, approval));
    const everything = async () => ({
      notes: await contents(),
      projects: await query('select name, deleted_at from projects'),
      invites: await query('select id from project_invites'),
      agents: await query('select approved_by, approved_at, is_stopped from agents'),
      runs: await query('select id from agent_runs'),
    });
    const before = await everything();
    await expectError(
      whileDemoting(() => act(note)),
      403,
      'forbidden',
    );
    expect(await everything()).toEqual(before);
  });

  it('参加者は、削除されていないプロジェクトを、元に戻す操作も使えない', async () => {
    await setRole(bobId, 'member');
    await expectError(call(bob, 'POST', `${root}/restore`), 403, 'forbidden');
    await ok(call(alice, 'DELETE', root));
    await expectError(call(bob, 'POST', `${root}/restore`), 404, 'not_found');
    await ok(call(alice, 'POST', `${root}/restore`));
  });
});

describe('読んでいる途中に外された人には、読めたものを渡さない', () => {
  /** 索引を作り終えるのを待たせている間に、外す。 */
  async function removedWhile(note: NoteSummary, act: () => Promise<Reply<unknown>>) {
    await appendUpdate(database.db, note.id, documentOf('秘密の続き'), bobId);
    const client = await database.openClient();
    try {
      await client.query('begin');
      await client.query('select 1 from notes where id = $1 for update', [note.id]);
      const reading = act();
      await until(isWaiting, '待ち始める');
      await ok(call(alice, 'DELETE', `${root}/members/${bobId}`));
      await client.query('commit');
      return await reading;
    } finally {
      await client.end();
    }
  }

  it.each([
    ['検索', () => '/search?q=秘密'],
    ['関連', () => `/related?title=${encodeURIComponent('ノート')}`],
    ['履歴', ({ id }: NoteSummary) => `/notes/${id}/versions`],
    ['Markdown', ({ id }: NoteSummary) => `/notes/${id}/markdown`],
  ])('%s', async (_, path) => {
    const note = await write('ノート', '本文');
    await expectError(
      removedWhile(note, () => call(bob, 'GET', root + path(note))),
      404,
      'not_found',
    );
  });

  it('すべてのノートの書き出しは、外したところで打ち切る', async () => {
    const notes = Array.from({ length: 100 }, (_, n) => ({ title: `ノート${n}`, markdown: '文' }));
    await ok(call(alice, 'POST', `${root}/import`, { notes }));
    let isEnded = false;
    const zip = await exportProject({ db: database.db, drive: null }, project, bobId, () => {
      isEnded = true;
    });
    const reader = zip.getReader();
    expect((await reader.read()).done).toBe(false);
    await ok(call(alice, 'DELETE', `${root}/members/${bobId}`));
    const rest = async () => {
      while (!(await reader.read()).done);
    };
    await expect(rest()).rejects.toMatchObject({ code: 'not_found' });
    expect(isEnded).toBe(true);
  });
});

describe('招待', () => {
  const preview = ({ token }: { token: string }) =>
    call(null, 'POST', '/invites/preview', { token });
  const members = () => query('select user_id from project_members');

  it.each([
    ['外す', () => call(alice, 'DELETE', `${root}/members/${bobId}`)],
    ['所有者でなくす', () => call(alice, 'PATCH', `${root}/members/${bobId}`, { role: 'member' })],
  ])('招待した人を%sと、使えなくなる。また所有者になっても戻らない', async (_, change) => {
    await setRole(bobId, 'owner');
    const invited = await invite(bob);
    expect(await ok(preview(invited))).toMatchObject({ projectName: '読書会' });
    await ok(change());

    await expectError(preview(invited), 410, 'invite_invalid');
    await expectError(accept(carol, invited), 410, 'invite_invalid');
    expect(await ok(call(alice, 'GET', `${root}/invites`))).toHaveLength(1);

    await query(
      `insert into project_members (project_id, user_id, role) values ($1, $2, 'owner')
       on conflict (project_id, user_id) do update set role = 'owner'`,
      [project.id, bobId],
    );
    await expectError(accept(carol, invited), 410, 'invite_invalid');
  });

  it('外す前からあった古い招待も、作った人がもう所有者でなければ使えない', async () => {
    await setRole(bobId, 'owner');
    const invited = await invite(bob);
    await query("update project_members set role = 'member' where user_id = $1", [bobId]);
    await expectError(preview(invited), 410, 'invite_invalid');
    await expectError(accept(carol, invited), 410, 'invite_invalid');
    // 利用を止められている間も、同じように使えない。
    await setRole(bobId, 'owner');
    await query('update users set disabled_at = now() where id = $1', [bobId]);
    await expectError(accept(carol, invited), 410, 'invite_invalid');
    await query('update users set disabled_at = null');
    await ok(accept(carol, invited));
  });

  it('参加している途中に、招待した人が外されるか、招待が取り消されたら、参加できない', async () => {
    await setRole(bobId, 'owner');
    const invited = await invite(bob);
    const before = await members();
    await expectError(
      whileDemoting(() => accept(carol, invited)),
      410,
      'invite_invalid',
    );
    await setRole(bobId, 'owner');
    const again = await invite(bob);
    const revoke = 'update project_invites set revoked_at = now() where id = $1';
    await expectError(
      during(revoke, [again.id], () => accept(carol, again)),
      410,
      'invite_invalid',
    );
    expect(await members()).toEqual(before);
    // 参加できなかった人のことは、何も残さない。
    expect(await query('select id from users where auth_uid = $1', [carol.uid])).toEqual([]);
  });
});

describe('AIの仕事は、頼んだ人や承認した人が外れたら止まる', () => {
  const remove = () => ok(call(alice, 'DELETE', `${root}/members/${bobId}`));

  it('外された人が頼んだ返事は、そこから先を書かない', async () => {
    const note = await write('ノート', 'これは？ @AI');
    const question = (await marksIn(note)).find(({ text }) => text === '@AI')?.id;
    await ok(call(bob, 'POST', `${root}/notes/${note.id}/replies`, { question }));
    const seen: string[] = [];
    const model = scripted([
      '前半。\n',
      async () => {
        await until(async () => (await read(note)).includes('前半'), '前半が書かれる');
        await remove();
        seen.push(await read(note));
      },
      '後半。\n',
      1_500,
      '最後。',
    ]);
    expect(await work(database.db, model, queue.runs[0] as string)).toBe('finished');
    expect([await read(note)]).toEqual(seen);
    expect(await query('select status, stop_requested as stop from agent_runs')).toEqual([
      { status: 'stopped', stop: expect.any(Boolean) },
    ]);
  });

  it('エージェントは、承認した人が所有者でなくなると、何も書けない', async () => {
    await setRole(bobId, 'owner');
    const note = await write('係', '働く', 'agent');
    const approval = { webSearch: true, fillsProperties: false, timeZone: 'Asia/Tokyo' };
    const path = `${root}/notes/${note.id}/agent`;
    await ok(call(bob, 'POST', `${path}/approve`, { text: '働く', ...approval }));
    await ok(call(bob, 'POST', `${path}/run`));
    const before = await contents();
    const model = scripted([
      () => setRole(bobId, 'member'),
      { tool: 'create_note', input: { title: '知らせ', body: '本文' } },
      { tool: 'suggest_link', input: { note: '係', relation: '著者', target: '賢治' } },
    ]);
    expect(await work(database.db, model, queue.runs[0] as string)).toBe('finished');
    expect(await contents()).toEqual(before);
    expect(await query('select id from link_suggestions')).toEqual([]);
    expect(await query('select status from agent_runs')).toEqual([{ status: 'stopped' }]);
  });

  it('生きていると知らせるたびに、続けてよいかを確かめる', async () => {
    await ok(call(bob, 'POST', `${root}/chats`, { question: '何がある？' }));
    const id = queue.runs[0] as string;
    await claimRun(database.db, id);
    expect(await renewRun(database.db, id)).toEqual({ stopRequested: false });
    await ok(call(alice, 'PATCH', root, { ai: false }));
    expect(await renewRun(database.db, id)).toEqual({ stopRequested: true });
    await query('update agent_runs set stop_requested = false');
    await ok(call(alice, 'PATCH', root, { ai: true }));
    expect(await renewRun(database.db, id)).toEqual({ stopRequested: false });
    await remove();
    expect(await renewRun(database.db, id)).toEqual({ stopRequested: true });
  });
});
