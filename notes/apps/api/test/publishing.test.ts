import type {
  CreatedInvite,
  NoteSummary,
  ProjectSummary,
  Publication,
  PublicationStop,
  PublicConfig,
  PublicNote,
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
async function publicIdOf(note: Pick<NoteSummary, 'id'>): Promise<string> {
  const { publicId } = await ok(publish(note));
  expect(publicId).toMatch(/^[\w-]{22}$/);
  return publicId as string;
}
/** ログインしていない人として読む。 */
const read = (publicId: string) => call<PublicNote>(null, 'GET', `/public/notes/${publicId}`);
const expectHidden = (publicId: string) => expectError(read(publicId), 404, 'not_found');

describe('切り替える', () => {
  it('最初は非公開。所有者が公開すると、ログインしていなくても読める', async () => {
    const note = await write('お知らせ', '**はじめまして**\n- 一つめ');
    expect(note.publicId).toBeNull();
    const publicId = await publicIdOf(note);
    expect(await ok(read(publicId))).toEqual({
      title: 'お知らせ',
      facts: { type: null, properties: [] },
      markdown: '**はじめまして**\n- 一つめ',
      links: [],
    });
    // 参加者は、だれでも公開中だとわかる。
    const seen = await ok(call<NoteSummary>(bob, 'GET', `${root}/notes/${note.id}`));
    expect(seen.publicId).toBe(publicId);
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
    const publicId = await publicIdOf(note);
    await expectError(call(bob, 'DELETE', publication(note)), 403, 'forbidden');
    await ok(read(publicId));
  });

  it('公開したあとの書き直しも、そのまま見える', async () => {
    const note = await write('お知らせ', '古い');
    const publicId = await publicIdOf(note);
    await type(note, '新しい');
    expect((await ok(read(publicId))).markdown).toContain('新しい');
  });

  it('やめると読めなくなり、もう一度公開すると同じURLに戻る', async () => {
    const note = await write('お知らせ');
    const publicId = await publicIdOf(note);
    expect((await ok(call<NoteSummary>(alice, 'DELETE', publication(note)))).publicId).toBeNull();
    await expectHidden(publicId);
    expect(await ok(call(bob, 'GET', `${root}/published-notes`))).toEqual([]);
    expect(await publicIdOf(note)).toBe(publicId);
    // 公開中にもう一度押しても、変わらない。
    expect(await publicIdOf(note)).toBe(publicId);
    await ok(read(publicId));
  });

  it('ノートを削除すると終わり、戻しただけでは公開に戻らない', async () => {
    const note = await write('お知らせ');
    const publicId = await publicIdOf(note);
    await ok(call(bob, 'DELETE', `${root}/notes/${note.id}`));
    await expectHidden(publicId);
    await expectError(publish(note), 404, 'not_found');
    const restored = await ok(call<NoteSummary>(bob, 'POST', `${root}/notes/${note.id}/restore`));
    expect(restored.publicId).toBeNull();
    await expectHidden(publicId);
  });

  it('プロジェクトを削除すると、公開したノートも読めない', async () => {
    const publicId = await publicIdOf(await write('お知らせ'));
    await ok(call(alice, 'DELETE', root));
    await expectHidden(publicId);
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

describe('ログインしていない人に見えるもの', () => {
  it('非公開のノートと、ないノートは、見分けられない', async () => {
    const note = await write('秘密');
    const hidden = await read(note.id);
    const missing = await read('AAAAAAAAAAAAAAAAAAAAAA');
    expect(hidden.status).toBe(404);
    expect(hidden).toEqual(missing);
    expect(await read('%00')).toEqual(missing);
    const publicId = await publicIdOf(note);
    await ok(call(alice, 'DELETE', publication(note)));
    expect(await read(publicId)).toEqual(missing);
  });

  it('リンクの行き先は、公開しているものだけを伝える', async () => {
    const open = await write('公開の話');
    await write('非公開の話');
    const note = await write('入口', '[[公開の話]] [[非公開の話]] [[まだない話]] [[入口]]');
    // 非公開のノートから、公開のノートにリンクしていても、外には出ない。
    await write('下書き', '[[入口]]');
    const publicId = await publicIdOf(note);
    const linksOf = async () =>
      (await ok(read(publicId))).links.map(({ title }) => title).toSorted();
    expect(await linksOf()).toEqual(['入口']);
    const target = await publicIdOf(open);
    const { links } = await ok(read(publicId));
    expect(links).toContainEqual({ title: '公開の話', publicId: target });
    expect(await linksOf()).toEqual(['入口', '公開の話']);
    await ok(call(alice, 'DELETE', publication(open)));
    expect(await linksOf()).toEqual(['入口']);
  });

  it('参加者の名前、プロジェクトの名前、ノートの番号、関連ノートは、どこにも出ない', async () => {
    const note = await write(
      '議事録',
      '型:: [[会議]]\n担当:: @alice\n\n@bob [[alice.icon]] 賛成\n[[/secret-team/給与]] を見る',
    );
    await write('関連する話', '[[議事録]]');
    const publicId = await publicIdOf(note);
    const response = await rawRequest(`/api/public/notes/${publicId}`);
    const text = await response.text();
    const body = JSON.parse(text) as PublicNote;
    expect(Object.keys(body).toSorted()).toEqual(['facts', 'links', 'markdown', 'title']);
    expect(body.facts).toEqual({
      type: '会議',
      properties: [{ name: '担当', values: ['@メンバー'] }],
    });
    expect(body.markdown).toBe('@メンバー [[メンバー.icon]] 賛成\n給与 を見る');
    expect(text).not.toMatch(/alice|bob|secret|関連する話/i);
    expect(text).not.toContain(note.id);
    expect(text).not.toContain(project.id);
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(response.headers.get('Content-Length')).toBe(String(Buffer.byteLength(text)));
  });

  it('参加者が抜けても、退会しても、その人の名前は表に出ない', async () => {
    const publicId = await publicIdOf(await write('議事録', '@bob に聞いた'));
    const { rows } = await database.pool.query("select id from users where email like 'bob%'");
    await ok(call(bob, 'DELETE', `${root}/members/${rows[0].id}`));
    expect((await ok(read(publicId))).markdown).toBe('@メンバー に聞いた');
    await ok(call(bob, 'DELETE', '/account'));
    expect((await ok(read(publicId))).markdown).toBe('@メンバー に聞いた');
  });

  it('公開の番号では、書き込みも、中の人向けの読み取りもできない', async () => {
    const note = await write('お知らせ', '本文');
    const publicId = await publicIdOf(note);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await call(null, method, `/public/notes/${publicId}`)).status).toBe(404);
    }
    for (const path of ['', '/markdown', '/related', '/history']) {
      expect((await call(null, 'GET', `${root}/notes/${note.id}${path}`)).status).toBe(401);
    }
    expect((await ok(read(publicId))).markdown).toBe('本文');
  });
});

it('読まれ続けても、回線ごとに、送った量で止める', async () => {
  // 1つの返事を、小さくても10KBと数える。続けて送れるのは100KBまで。
  const app = startApi(
    { visitor: { burst: 100, perSecond: 0.001 } },
    { CLIENT_IP_HEADER: 'x-forwarded-for' },
  );
  const request = (publicId: string, ip: string) =>
    app.request(`/api/public/notes/${publicId}`, { headers: { 'X-Forwarded-For': ip } });
  /** 断られるまでに読めた回数。 */
  async function countReads(publicId: string, ip: string): Promise<number> {
    for (let count = 0; count < 20; count++) {
      const response = await request(publicId, ip);
      if (response.status === 200) continue;
      expect(response.status).toBe(429);
      expect(response.headers.get('Retry-After')).toBeTruthy();
      return count;
    }
    throw new Error('いつまでも読めます');
  }
  const short = await publicIdOf(await write('短い', 'あ'));
  const long = await publicIdOf(await write('長い', 'あいうえおかきくけこ'.repeat(1_200)));
  expect(await countReads(short, '192.0.2.1')).toBe(10);
  expect(await countReads(long, '192.0.2.2')).toBe(3);
  // 当てずっぽうに番号を試すのも、同じように数える。
  expect((await request('AAAAAAAAAAAAAAAAAAAAAA', '192.0.2.1')).status).toBe(429);
  expect((await request(short, '192.0.2.3')).status).toBe(200);
});

describe('運営する人が止める', () => {
  // aliceは、運営する人でもある。bobのプロジェクトのノートを止める。
  let theirs: ProjectSummary;
  let note: NoteSummary;
  let publicId: string;
  const noteOf = () => `/projects/${theirs.slug}/notes/${note.id}`;
  const admin = (id: string) => `/admin/publications/${id}`;
  const stop = (who: Person | null = alice, reason = '写真の無断転載') =>
    call<Publication>(who, 'POST', `${admin(publicId)}/stop`, { reason });
  const stops = () => ok(call<PublicationStop[]>(alice, 'GET', admin('stops')));
  beforeEach(async () => {
    theirs = await createBlankProject(bob, 'Their Notes');
    note = await ok(
      call<NoteSummary>(bob, 'POST', `/projects/${theirs.slug}/notes`, { title: '写真集' }),
    );
    publicId = (await ok(call<NoteSummary>(bob, 'PUT', `${noteOf()}/publication`)))
      .publicId as string;
  });

  it('URLから、意見を聞く相手がわかる。プロジェクトの名前や本文は見せない', async () => {
    const found = await call<Publication>(alice, 'GET', admin(publicId));
    expect(found.body).toEqual({
      publicId,
      title: '写真集',
      owners: [{ displayName: 'bob', email: 'bob@example.com' }],
      stop: null,
    });
    await expectError(call(alice, 'GET', admin('AAAAAAAAAAAAAAAAAAAAAA')), 404, 'not_found');
    await expectError(call(alice, 'GET', admin(note.id)), 404, 'not_found');
    // 所有者が公開をやめたノートのことは、運営する人にも伝えない。
    await ok(call(bob, 'DELETE', `${noteOf()}/publication`));
    expect((await ok(call<Publication>(alice, 'GET', admin(publicId)))).owners).toEqual([]);
    expect((await ok(call<Publication>(alice, 'GET', admin(publicId)))).title).toBeNull();
  });

  it('止めると読めなくなり、所有者も公開し直せない。理由は参加者に見える', async () => {
    const { stop: made } = await ok(stop());
    expect(made).toMatchObject({ publicId, reason: '写真の無断転載', liftedAt: null });
    await expectHidden(publicId);
    await expectError(call(bob, 'PUT', `${noteOf()}/publication`), 403, 'forbidden');
    await expectHidden(publicId);
    expect(await ok(call<NoteSummary>(bob, 'GET', noteOf()))).toMatchObject({
      publicId: null,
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

  it('公開と同時に止めても、公開されたまま残らない', async () => {
    await ok(call(bob, 'DELETE', `${noteOf()}/publication`));
    await Promise.all([stop(), call(bob, 'PUT', `${noteOf()}/publication`)]);
    await expectHidden(publicId);
  });

  it('2度止めても記録は1つで、先の理由が残る', async () => {
    await Promise.all([stop(), stop()]);
    await ok(stop(alice, '別の理由'));
    expect((await stops()).map(({ reason }) => reason)).toEqual(['写真の無断転載']);
  });

  it('止めるのをやめても公開には戻らず、所有者が公開し直すと同じURLで読める', async () => {
    const { stop: made } = await ok(stop());
    await ok(call(alice, 'DELETE', admin(`stops/${made?.id}`)));
    await expectError(call(alice, 'DELETE', admin(`stops/${made?.id}`)), 404, 'not_found');
    await expectHidden(publicId);
    expect(await ok(call(bob, 'GET', `${noteOf()}/publication-stop`))).toBeNull();
    const again = await ok(call<NoteSummary>(bob, 'PUT', `${noteOf()}/publication`));
    expect(again).toMatchObject({ publicId, isPublicationStopped: false });
    await ok(read(publicId));
    expect(await stops()).toMatchObject([{ publicId, liftedAt: expect.any(String) }]);
  });

  it('ノートやプロジェクトが完全に消えても、止めた記録は残る', async () => {
    await ok(stop());
    await database.pool.query('delete from projects where id = $1', [theirs.id]);
    expect(await stops()).toMatchObject([{ publicId, reason: '写真の無断転載' }]);
    await expectError(call(alice, 'GET', admin(publicId)), 404, 'not_found');
  });

  it('運営する人だけができる。理由は必ず要る', async () => {
    await expectError(stop(bob), 403, 'forbidden');
    await expectError(stop(null), 401, 'unauthenticated');
    await expectError(call(bob, 'GET', admin(publicId)), 403, 'forbidden');
    await expectError(call(bob, 'GET', admin('stops')), 403, 'forbidden');
    await expectError(stop(alice, '  '), 400, 'bad_request');
    await ok(read(publicId));
    const { stop: made } = await ok(stop());
    await expectError(call(bob, 'DELETE', admin(`stops/${made?.id}`)), 403, 'forbidden');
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
    const publicId = await publicIdOf(note);
    await settle();
    expect(await runDueAgents(asking)).toBe(1);
    const model = scripted([fill], ['済み']);
    await finish(model);
    expect(model.started[0]?.tools.map(({ name }) => name)).not.toContain('fill_property');
    expect(model.prompts[0]).toContain('「こころ」は一般公開しているので');
    expect(JSON.stringify(await ok(read(publicId)))).not.toContain('夏目漱石');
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
    const publicId = await publicIdOf(note);
    const question = (await marksIn(note)).find(({ text }) => text === '@[[司書]]')?.id;
    await ok(call(bob, 'POST', `${root}/notes/${note.id}/replies`, { question }));
    await finish(scripted([fill], ['埋めました。']));
    await indexNote(database.db, note.id);
    expect((await ok(read(publicId))).facts.properties).toEqual([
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
    await publicIdOf(note);
    expect(await provisional()).toEqual([]);
  });
});
