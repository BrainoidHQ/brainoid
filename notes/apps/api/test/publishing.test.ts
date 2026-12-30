import type {
  CreatedInvite,
  NoteSummary,
  ProjectSummary,
  Publication,
  PublicationStop,
  PublicConfig,
  PublicNote,
  PublicNoteList,
} from '@brainoid/contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { runDueAgents } from '../src/ai/turns.ts';
import { work } from '../src/ai/work.ts';
import { appendUpdate } from '../src/notes/content.ts';
import { indexNote } from '../src/notes/indexing.ts';
import { marksIn, scripted } from './ai-tools.ts';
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
  rawRequest,
  startApi,
  useApi,
} from './setup.ts';
import { until } from './sync-tools.ts';

/** ノートごとの一般公開。ログインしていない人に見えるものと、見えないもの。 */

useApi();

let project: ProjectSummary;
let root: string;
beforeEach(async () => {
  for (const who of [alice, bob]) await call(who, 'POST', '/session');
  project = await createBlankProject(alice, 'Secret Team');
  root = `/projects/${project.slug}`;
  const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
  await ok(call(bob, 'POST', '/invites/accept', { token }));
  for (const who of [alice, bob]) {
    await ok(call(who, 'PATCH', '/account', { username: who.name }));
  }
});

async function type(note: Pick<NoteSummary, 'id'>, markdown: string) {
  const { rows } = await database.pool.query("select id from users where email like 'alice%'");
  await appendUpdate(database.db, note.id, documentOf(markdown), rows[0].id);
  await indexNote(database.db, note.id);
}
async function write(title: string, markdown = '', kind = 'note') {
  const note = await ok(call<NoteSummary>(alice, 'POST', `${root}/notes`, { title, kind }));
  await type(note, markdown);
  return note;
}
const publication = (note: Pick<NoteSummary, 'id'>) => `${root}/notes/${note.id}/publication`;
const publish = (note: Pick<NoteSummary, 'id'>, who: Person = alice) =>
  call<NoteSummary>(who, 'PUT', publication(note));
const unpublish = (note: Pick<NoteSummary, 'id'>) => ok(call(alice, 'DELETE', publication(note)));
const rename = (note: Pick<NoteSummary, 'id'>, title: string) =>
  ok(call(alice, 'PATCH', `${root}/notes/${note.id}`, { title }));

const publicNote = (title: string, slug = project.slug) =>
  `/public/projects/${slug}/note-by-title?${new URLSearchParams({ title })}`;
const publicList = (slug = project.slug) => `/public/projects/${slug}/notes`;
/** ログインしていない人として読む。 */
const read = (title: string, slug?: string) =>
  call<PublicNote>(null, 'GET', publicNote(title, slug));
const list = (slug?: string) => call<PublicNoteList>(null, 'GET', publicList(slug));
const titles = async () => (await ok(list())).notes.map(({ title }) => title);
const expectHidden = (title: string, slug?: string) =>
  expectError(read(title, slug), 404, 'not_found');

describe('読んでいる途中で非公開にする', () => {
  /** 公開しているかを確かめ終わり、本文を読む前に、非公開にして書き足したことにする。 */
  async function whileHiding<T>(note: Pick<NoteSummary, 'id'>, act: () => Promise<T>): Promise<T> {
    const client = await database.openClient();
    try {
      await client.query('begin');
      await client.query('lock table note_snapshots in access exclusive mode');
      const reading = act();
      await until(async () => {
        const { rows } = await database.pool.query(
          `select 1 from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'`,
        );
        return rows.length > 0;
      }, '本文を待ち始める');
      await client.query('update notes set published_at = null where id = $1', [note.id]);
      await client.query("update note_snapshots set markdown = '内緒の話' where note_id = $1", [
        note.id,
      ]);
      await client.query('commit');
      return await reading;
    } finally {
      await client.end();
    }
  }

  it('非公開にしたあとに書いたことは、読み始めていた人にも見えない', async () => {
    const note = await write('お知らせ', '公開した文章');
    await ok(publish(note));
    const shown = await ok(whileHiding(note, () => read('お知らせ')));
    expect(shown.markdown).toBe('公開した文章');
    await expectHidden('お知らせ');
  });

  it('一覧の書き出しにも、見えない', async () => {
    const note = await write('お知らせ', '公開した文章');
    await ok(publish(note));
    const shown = await ok(whileHiding(note, () => list()));
    expect(shown.notes).toMatchObject([{ title: 'お知らせ', excerpt: '公開した文章' }]);
  });
});

describe('切り替える', () => {
  it('最初は非公開。所有者が公開すると、ログインしていなくても、同じ名前で読める', async () => {
    const note = await write('お知らせ', '**はじめまして**\n- 一つめ');
    expect(note.isPublic).toBe(false);
    await expectHidden('お知らせ');
    expect((await ok(publish(note))).isPublic).toBe(true);
    expect(await ok(read('お知らせ'))).toEqual({
      project: { slug: 'secret-team', name: 'Secret Team' },
      title: 'お知らせ',
      facts: { type: null, properties: [] },
      markdown: '**はじめまして**\n- 一つめ',
      links: [],
    });
    // 参加者は、だれでも公開中だとわかる。
    const seen = await ok(call<NoteSummary>(bob, 'GET', `${root}/notes/${note.id}`));
    expect(seen.isPublic).toBe(true);
    expect(
      (await ok(call<NoteSummary[]>(bob, 'GET', `${root}/published-notes`))).map(({ id }) => id),
    ).toEqual([note.id]);
  });

  it('切り替えられるのは所有者だけ', async () => {
    const note = await write('お知らせ');
    await expectError(publish(note, bob), 403, 'forbidden');
    await expectError(call(null, 'PUT', publication(note)), 401, 'unauthenticated');
    await call(carol, 'POST', '/session');
    expect((await publish(note, carol)).status).toBeGreaterThanOrEqual(400);
    await expectHidden('お知らせ');
    await ok(publish(note));
    await expectError(call(bob, 'DELETE', publication(note)), 403, 'forbidden');
    await ok(read('お知らせ'));
  });

  it('公開したあとの書き直しも、そのまま見える', async () => {
    const note = await write('お知らせ', '古い');
    await ok(publish(note));
    await type(note, '新しい');
    expect((await ok(read('お知らせ'))).markdown).toContain('新しい');
  });

  it('やめると読めなくなり、もう一度公開すると、また読める', async () => {
    const note = await write('お知らせ');
    await ok(publish(note));
    await unpublish(note);
    await expectHidden('お知らせ');
    expect(await ok(call(bob, 'GET', `${root}/published-notes`))).toEqual([]);
    await ok(publish(note));
    // 公開中にもう一度押しても、変わらない。
    await ok(publish(note));
    await ok(read('お知らせ'));
  });

  it('ノートを削除すると終わり、戻しただけでは公開に戻らない', async () => {
    const note = await write('お知らせ');
    await ok(publish(note));
    await ok(call(bob, 'DELETE', `${root}/notes/${note.id}`));
    await expectHidden('お知らせ');
    await expectError(publish(note), 404, 'not_found');
    const restored = await ok(call<NoteSummary>(bob, 'POST', `${root}/notes/${note.id}/restore`));
    expect(restored.isPublic).toBe(false);
    await expectHidden('お知らせ');
  });

  it('プロジェクトを削除すると、公開したノートも一覧も読めない', async () => {
    await ok(publish(await write('お知らせ')));
    await ok(call(alice, 'DELETE', root));
    await expectHidden('お知らせ');
    await expectError(list(), 404, 'not_found');
  });

  it('ほかのプロジェクトのノートは、番号を知っていても公開できない', async () => {
    const note = await write('お知らせ');
    const other = await createBlankProject(alice, 'Other');
    await expectError(
      call(alice, 'PUT', `/projects/${other.slug}/notes/${note.id}/publication`),
      404,
      'not_found',
    );
    expect(await ok(call(alice, 'GET', `${root}/published-notes`))).toEqual([]);
  });
});

describe('公開中のノートの一覧', () => {
  it('公開しているものだけが、公開したのが新しい順に並ぶ', async () => {
    const first = await write('一つめ', '![](https://img.example/a.png)\n最初の話');
    const second = await write('二つめ');
    await write('秘密の話', 'ないしょ');
    await ok(publish(second));
    await ok(publish(first));
    expect(await ok(list())).toEqual({
      project: { slug: 'secret-team', name: 'Secret Team' },
      notes: [
        { title: '一つめ', excerpt: '最初の話', cover: 'https://img.example/a.png' },
        { title: '二つめ', excerpt: '', cover: null },
      ],
      next: null,
    });
    await unpublish(first);
    expect(await titles()).toEqual(['二つめ']);
  });

  it('書き出しにも、参加者の名前と、ほかのプロジェクトの名前は出ない', async () => {
    const text = '@alice と [[bob.icon]] が [[/other-team/給与]] を見た。[[秘密の話]]も';
    await ok(publish(await write('お知らせ', text)));
    // 読む長さの切れ目に、名前がかかっている。
    const image = `![](https://img.example/${'a'.repeat(1_960)}.png)`;
    for (const [n, name] of ['@alice', '@alice', '[[/other-team/給与]]'].entries()) {
      await ok(publish(await write(`長い${n}`, `${image}${'あ'.repeat(4 + n)} ${name}`)));
    }
    const response = await rawRequest(`/api${publicList()}`);
    const shown = await response.text();
    expect(shown).not.toMatch(/alic|bob|other/i);
    expect(shown).toContain('@メンバー と  が 給与 を見た。秘密の話も');
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(response.headers.get('Content-Length')).toBe(String(Buffer.byteLength(shown)));
  });

  it('多いときは、分けて渡す', async () => {
    const { id } = await write('もと');
    await database.pool.query(
      `insert into notes (id, project_id, title, title_key, format, published_at)
       select gen_random_uuid(), project_id, 'n' || n, 'n' || n, format, now() - n * interval '1 minute'
       from notes, generate_series(1, 61) n where id = $1`,
      [id],
    );
    const first = await ok(list());
    expect(first.notes).toHaveLength(60);
    expect(first.next).toBe(60);
    const rest = await ok(call<PublicNoteList>(null, 'GET', `${publicList()}?skip=60`));
    expect(rest).toMatchObject({ notes: [{ title: 'n61' }], next: null });
  });
});

describe('ログインしていない人に見えるもの', () => {
  it('非公開のノート、ないノート、公開のないプロジェクト、ないプロジェクトは、見分けられない', async () => {
    const note = await write('秘密');
    const missing = await read('まだない', 'no-such-project');
    expect(missing.status).toBe(404);
    // このプロジェクトには、まだ公開中のノートがない。
    expect(await read('秘密')).toEqual(missing);
    expect(await list()).toEqual(missing);
    expect(await list('no-such-project')).toEqual(missing);
    // ほかのノートを公開しても、非公開のノートのことは伝えない。
    await ok(publish(await write('お知らせ')));
    expect(await read('秘密')).toEqual(missing);
    expect(await read('まだない')).toEqual(missing);
    expect(await read(note.id)).toEqual(missing);
    for (const wrong of ['', '\0', '[[', '/x']) expect(await read(wrong)).toEqual(missing);
    for (const wrong of ['%00', 'A', '%2e%2e%2f']) expect(await list(wrong)).toEqual(missing);
    // 参加していない人がログインしていても、同じ。
    await call(carol, 'POST', '/session');
    expect(await call(carol, 'GET', publicNote('秘密'))).toEqual(missing);
    await ok(publish(note));
    await unpublish(note);
    expect(await read('秘密')).toEqual(missing);
  });

  it('公開している間に使っていた前の名前からは、今の名前がわかる', async () => {
    const note = await write('お知らせ');
    await ok(publish(note));
    await rename(note, '夏のお知らせ');
    await ok(call(alice, 'PATCH', root, { slug: 'open-team' }));
    root = '/projects/open-team';
    expect(await ok(read('お知らせ', 'secret-team'))).toMatchObject({
      project: { slug: 'open-team' },
      title: '夏のお知らせ',
    });
    expect((await ok(list('secret-team'))).project.slug).toBe('open-team');
    // 空いた名前で非公開のノートを作っても、そのノートのことは伝えない。
    await write('お知らせ', 'ないしょ');
    expect((await ok(read('お知らせ', 'open-team'))).title).toBe('夏のお知らせ');
    await unpublish(note);
    await expectHidden('お知らせ', 'open-team');
    await expectError(list('secret-team'), 404, 'not_found');
  });

  it('非公開のころの名前は、公開したあとも伝えない', async () => {
    const note = await write('リストラ案');
    await rename(note, 'お知らせ');
    await ok(call(alice, 'PATCH', root, { slug: 'open-team' }));
    root = '/projects/open-team';
    await ok(publish(note));
    await ok(read('お知らせ', 'open-team'));
    await expectHidden('リストラ案', 'open-team');
    await expectHidden('お知らせ', 'secret-team');
    await expectError(list('secret-team'), 404, 'not_found');
    // 参加者は、どちらからも開ける。
    const old = `/projects/secret-team/note-by-title?${new URLSearchParams({ title: 'リストラ案' })}`;
    expect((await ok(call<NoteSummary>(bob, 'GET', old))).id).toBe(note.id);
  });

  it('リンクの行き先は、公開しているものだけを伝える', async () => {
    const open = await write('公開の話');
    await write('非公開の話');
    const note = await write('入口', '[[公開の話]] [[非公開の話]] [[まだない話]] [[入口]]');
    // 非公開のノートから、公開のノートにリンクしていても、外には出ない。
    await write('下書き', '[[入口]]');
    await ok(publish(note));
    const linksOf = async () => (await ok(read('入口'))).links.toSorted();
    expect(await linksOf()).toEqual(['入口']);
    await ok(publish(open));
    expect(await linksOf()).toEqual(['入口', '公開の話']);
    await unpublish(open);
    expect(await linksOf()).toEqual(['入口']);
  });

  it('参加者の名前、ノートの番号、関連ノートは、どこにも出ない', async () => {
    const note = await write(
      '議事録',
      '型:: [[会議]]\n担当:: @alice\n\n@bob [[alice.icon]] 賛成\n[[/other-team/給与]] を見る',
    );
    await write('関連する話', '[[議事録]]');
    await ok(publish(note));
    const response = await rawRequest(`/api${publicNote('議事録')}`);
    const text = await response.text();
    const body = JSON.parse(text) as PublicNote;
    expect(Object.keys(body).toSorted()).toEqual([
      'facts',
      'links',
      'markdown',
      'project',
      'title',
    ]);
    expect(body.facts).toEqual({
      type: '会議',
      properties: [{ name: '担当', values: ['@メンバー'] }],
    });
    expect(body.markdown).toBe('@メンバー [[メンバー.icon]] 賛成\n給与 を見る');
    expect(text).not.toMatch(/alice|bob|other-team|関連する話/i);
    for (const secret of [note.id, project.id]) {
      expect(text).not.toContain(secret);
      expect(await (await rawRequest(`/api${publicList()}`)).text()).not.toContain(secret);
    }
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(response.headers.get('Content-Length')).toBe(String(Buffer.byteLength(text)));
  });

  it('参加者が抜けても、退会しても、その人の名前は表に出ない', async () => {
    await ok(publish(await write('議事録', '@bob に聞いた')));
    const { rows } = await database.pool.query("select id from users where email like 'bob%'");
    await ok(call(bob, 'DELETE', `${root}/members/${rows[0].id}`));
    expect((await ok(read('議事録'))).markdown).toBe('@メンバー に聞いた');
    await ok(call(bob, 'DELETE', '/account'));
    expect((await ok(read('議事録'))).markdown).toBe('@メンバー に聞いた');
    expect((await ok(list())).notes[0]?.excerpt).toBe('@メンバー に聞いた');
  });

  it('公開していても、書き込みも、中の人向けの読み取りもできない', async () => {
    const note = await write('お知らせ', '本文');
    await ok(publish(note));
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await call(null, method, publicNote('お知らせ'))).status).toBe(404);
      expect((await call(null, method, publicList())).status).toBe(404);
    }
    // 使っている人でも、参加していなければ、外の人と同じ。
    const { rows } = await database.pool.query("select id from users where email like 'bob%'");
    await ok(call(bob, 'DELETE', `${root}/members/${rows[0].id}`));
    const inside = ['', '/markdown', '/versions', '/origin', '/replies'];
    for (const path of [
      ...inside.map((rest) => `/notes/${note.id}${rest}`),
      ...['', '/notes', '/members', '/published-notes', '/search?q=本文'],
    ]) {
      expect((await call(null, 'GET', `${root}${path}`)).status).toBe(401);
      expect((await call(bob, 'GET', `${root}${path}`)).status).toBe(404);
    }
    expect((await ok(read('お知らせ'))).markdown).toBe('本文');
  });
});

it('読まれ続けても、回線ごとに、送った量で止める', async () => {
  // 1つの返事を、小さくても10KBと数える。続けて送れるのは100KBまで。
  const app = startApi(
    { visitor: { burst: 100, perSecond: 0.001 } },
    { CLIENT_IP_HEADER: 'x-forwarded-for' },
  );
  const request = (path: string, ip: string) =>
    app.request(`/api${path}`, { headers: { 'X-Forwarded-For': ip } });
  /** 断られるまでに読めた回数。 */
  async function countReads(path: string, ip: string): Promise<number> {
    for (let count = 0; count < 20; count++) {
      const response = await request(path, ip);
      if (response.status === 200) continue;
      expect(response.status).toBe(429);
      expect(response.headers.get('Retry-After')).toBeTruthy();
      return count;
    }
    throw new Error('いつまでも読めます');
  }
  await ok(publish(await write('短い', 'あ')));
  await ok(publish(await write('長い', 'あいうえおかきくけこ'.repeat(1_200))));
  expect(await countReads(publicNote('短い'), '192.0.2.1')).toBe(10);
  expect(await countReads(publicNote('長い'), '192.0.2.2')).toBe(3);
  expect(await countReads(publicList(), '192.0.2.3')).toBe(10);
  // 当てずっぽうに名前を試すのも、同じように数える。
  expect((await request(publicNote('ないかも'), '192.0.2.1')).status).toBe(429);
  expect((await request(publicNote('短い'), '192.0.2.4')).status).toBe(200);
});

describe('運営する人が止める', () => {
  // aliceは、運営する人でもある。bobのプロジェクトのノートを止める。
  let theirs: ProjectSummary;
  let note: NoteSummary;
  const noteOf = () => `/projects/${theirs.slug}/notes/${note.id}`;
  const find = (title = '写真集', who: Person = alice, slug = theirs.slug) =>
    call<Publication>(
      who,
      'GET',
      `/admin/publications?${new URLSearchParams({ slug, title }).toString()}`,
    );
  const stop = (who: Person | null = alice, reason = '写真の無断転載', id = note.id) =>
    call<Publication>(who, 'POST', `/admin/publications/${id}/stop`, { reason });
  const stopPath = (id = 'stops') => `/admin/publications/${id}`;
  const stops = () => ok(call<PublicationStop[]>(alice, 'GET', stopPath()));
  const expectStopped = () => expectHidden('写真集', theirs.slug);
  beforeEach(async () => {
    theirs = await createBlankProject(bob, 'Their Notes');
    note = await ok(
      call<NoteSummary>(bob, 'POST', `/projects/${theirs.slug}/notes`, { title: '写真集' }),
    );
    await ok(call<NoteSummary>(bob, 'PUT', `${noteOf()}/publication`));
  });

  it('URLから、意見を聞く相手がわかる', async () => {
    expect(await ok(find())).toEqual({
      noteId: note.id,
      url: { slug: 'their-notes', title: '写真集' },
      owners: [{ displayName: 'bob', email: 'bob@example.com' }],
      stop: null,
    });
    // 前の名前のURLで知らせを受けても、わかる。
    await ok(call(bob, 'PATCH', noteOf(), { title: '夏の写真集' }));
    expect((await ok(find())).url?.title).toBe('夏の写真集');
  });

  it('非公開のノートは、あるかどうかも、運営する人に見せない', async () => {
    const missing = await find('まだない');
    expect(missing.status).toBe(404);
    expect(await find('写真集', alice, 'no-such-project')).toEqual(missing);
    expect(await find('写真集', alice, '\0')).toEqual(missing);
    await ok(call(bob, 'DELETE', `${noteOf()}/publication`));
    expect(await find()).toEqual(missing);
    expect(await stop()).toEqual(missing);
    expect(await stops()).toEqual([]);
  });

  it('止めると読めなくなり、所有者も公開し直せない。理由は参加者に見える', async () => {
    const { stop: made, url } = await ok(stop());
    expect(url).toBeNull();
    expect(made).toMatchObject({
      url: { slug: 'their-notes', title: '写真集' },
      reason: '写真の無断転載',
      liftedAt: null,
    });
    await expectStopped();
    await expectError(list(theirs.slug), 404, 'not_found');
    await expectError(call(bob, 'PUT', `${noteOf()}/publication`), 403, 'forbidden');
    await expectStopped();
    expect(await ok(call<NoteSummary>(bob, 'GET', noteOf()))).toMatchObject({
      isPublic: false,
      isPublicationStopped: true,
    });
    expect(await ok(call(bob, 'GET', `${noteOf()}/publication-stop`))).toEqual(made);
    expect(
      await ok(call<NoteSummary[]>(bob, 'GET', `/projects/${theirs.slug}/published-notes`)),
    ).toMatchObject([{ id: note.id, isPublicationStopped: true }]);
    // 削除して戻しても、公開をやめる操作をしても、止まったまま。
    await ok(call(bob, 'DELETE', `${noteOf()}/publication`));
    await ok(call(bob, 'DELETE', noteOf()));
    await ok(call(bob, 'POST', `${noteOf()}/restore`));
    await expectError(call(bob, 'PUT', `${noteOf()}/publication`), 403, 'forbidden');
  });

  it('止めたあとは、止めたときのURLで見つかる。非公開になってからの名前は見せない', async () => {
    const { stop: made } = await ok(stop());
    await ok(call(bob, 'PATCH', noteOf(), { title: 'ないしょの写真' }));
    expect(await ok(find())).toMatchObject({ noteId: note.id, url: null, stop: made });
    await expectError(find('ないしょの写真'), 404, 'not_found');
    // 同じURLで、別のノートを公開し直していたら、そちらを見せる。
    const copy = await ok(
      call<NoteSummary>(bob, 'POST', `/projects/${theirs.slug}/notes`, { title: '写真集' }),
    );
    await ok(call(bob, 'PUT', `/projects/${theirs.slug}/notes/${copy.id}/publication`));
    expect(await ok(find())).toMatchObject({ noteId: copy.id, stop: null });
  });

  it('公開し直すのと同時に止めても、公開されたまま残らない', async () => {
    await Promise.all([stop(), call(bob, 'PUT', `${noteOf()}/publication`)]);
    await expectStopped();
  });

  it('2度止めても記録は1つで、先の理由が残る', async () => {
    await Promise.all([stop(), stop()]);
    await ok(stop(alice, '別の理由'));
    expect((await stops()).map(({ reason }) => reason)).toEqual(['写真の無断転載']);
  });

  it('止めるのをやめても公開には戻らず、所有者が公開し直すと同じURLで読める', async () => {
    const { stop: made } = await ok(stop());
    await ok(call(alice, 'DELETE', stopPath(`stops/${made?.id}`)));
    await expectError(call(alice, 'DELETE', stopPath(`stops/${made?.id}`)), 404, 'not_found');
    await expectStopped();
    expect(await ok(call(bob, 'GET', `${noteOf()}/publication-stop`))).toBeNull();
    const again = await ok(call<NoteSummary>(bob, 'PUT', `${noteOf()}/publication`));
    expect(again).toMatchObject({ isPublic: true, isPublicationStopped: false });
    await ok(read('写真集', theirs.slug));
    expect(await stops()).toMatchObject([{ id: made?.id, liftedAt: expect.any(String) }]);
  });

  it('ノートやプロジェクトが完全に消えると、止めた記録だけが残り、タイトルは残らない', async () => {
    await ok(stop());
    await database.pool.query('delete from projects where id = $1', [theirs.id]);
    expect(await stops()).toMatchObject([{ url: null, reason: '写真の無断転載' }]);
    await expectError(find(), 404, 'not_found');
    expect((await database.pool.query('select * from stopped_urls')).rows).toEqual([]);
  });

  it('運営する人だけができる。理由は必ず要る', async () => {
    await expectError(stop(bob), 403, 'forbidden');
    await expectError(stop(null), 401, 'unauthenticated');
    await expectError(find('写真集', bob), 403, 'forbidden');
    await expectError(call(bob, 'GET', stopPath()), 403, 'forbidden');
    await expectError(stop(alice, '  '), 400, 'bad_request');
    await ok(read('写真集', theirs.slug));
    const { stop: made } = await ok(stop());
    await expectError(call(bob, 'DELETE', stopPath(`stops/${made?.id}`)), 403, 'forbidden');
    // 参加していない人には、理由も見えない。
    await call(carol, 'POST', '/session');
    expect((await call(carol, 'GET', `${noteOf()}/publication-stop`)).status).not.toBe(200);
  });

  it('問題を知らせる窓口は、決めたときだけ渡す', async () => {
    const contactOf = async (env: Parameters<typeof startApi>[1]) => {
      const response = await startApi({}, env).request('/api/config');
      return ((await response.json()) as PublicConfig).contactEmail;
    };
    expect(await contactOf({})).toBeNull();
    expect(await contactOf({ CONTACT_EMAIL: 'support@example.com' })).toBe('support@example.com');
  });
});

describe('AIとエージェント', () => {
  const agentPath = (note: NoteSummary) => `${root}/notes/${note.id}/agent`;
  /** 「本」を待ち、空の欄を埋めるエージェント。 */
  async function librarian() {
    await write('本', '著者:: [[人物]]', 'class');
    const text = 'いつ:: [[本]]にノートが追加されたら\n\n書誌を埋める';
    const agent = await write('司書', text, 'agent');
    await ok(
      call(alice, 'POST', `${agentPath(agent)}/approve`, {
        text,
        webSearch: true,
        fillsProperties: true,
        timeZone: 'Asia/Tokyo',
      }),
    );
    return agent;
  }
  const settle = () =>
    database.pool.query("update notes set updated_at = updated_at - interval '2 minutes'");
  const finish = async (model: ReturnType<typeof scripted>) =>
    expect(await work(database.db, model, queue.runs.at(-1) as string, async () => null)).toBe(
      'finished',
    );
  const fill = { tool: 'fill_property', input: { name: '著者', value: '夏目漱石' } };

  it('公開したノートの欄は、頼まれていないエージェントには埋めさせない', async () => {
    await librarian();
    const note = await write('こころ', '型:: [[本]]');
    await ok(publish(note));
    await settle();
    expect(await runDueAgents(asking)).toBe(1);
    const model = scripted([fill], ['済み']);
    await finish(model);
    expect(model.started[0]?.tools.map(({ name }) => name)).not.toContain('fill_property');
    expect(model.prompts[0]).toContain('「こころ」は一般公開しているので');
    expect(JSON.stringify(await ok(read('こころ')))).not.toContain('夏目漱石');
  });

  it('働いている間に公開しても、そこから先は書かせない', async () => {
    await librarian();
    const note = await write('こころ', '型:: [[本]]');
    await settle();
    await runDueAgents(asking);
    const model = scripted([() => ok(publish(note)), fill], ['済み']);
    await finish(model);
    expect(model.turns.flatMap(({ results }) => results.map(({ text }) => text))).toEqual([
      'このノートは一般公開しているので、頼まれたときだけ書けます。',
    ]);
  });

  it('参加者がメンションで頼んだときは、公開したノートでも埋める', async () => {
    await librarian();
    const note = await write('こころ', '型:: [[本]]\n\n@[[司書]] 著者を埋めて');
    await ok(publish(note));
    const question = (await marksIn(note)).find(({ text }) => text === '@[[司書]]')?.id;
    await ok(call(bob, 'POST', `${root}/notes/${note.id}/replies`, { question }));
    await finish(scripted([fill], ['埋めました。']));
    await indexNote(database.db, note.id);
    expect((await ok(read('こころ'))).facts.properties).toEqual([
      { name: '著者', values: ['[[夏目漱石]]'] },
    ]);
  });

  it('AIにもエージェントにも、公開を切り替える道具はない', async () => {
    const agent = await librarian();
    await ok(call(alice, 'POST', `${agentPath(agent)}/run`));
    const model = scripted(['済み']);
    await finish(model);
    const names = model.started[0]?.tools.map(({ name }) => name) ?? [];
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => /publi|share|公開/.test(name))).toEqual([]);
  });

  it('エージェントが作った仮のノートを公開すると、正式なノートになる', async () => {
    const agent = await librarian();
    await ok(call(alice, 'POST', `${agentPath(agent)}/run`));
    const create = { tool: 'create_note', input: { title: '下書き', body: '本文' } };
    await finish(scripted([create], ['済み']));
    const provisional = () => ok(call<NoteSummary[]>(alice, 'GET', `${root}/provisional-notes`));
    const [note] = await provisional();
    if (!note) throw new Error('仮のノートがありません');
    await ok(publish(note));
    expect(await provisional()).toEqual([]);
  });
});
