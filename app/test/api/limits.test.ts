import { type ImportResult, MAX_NOTE_BYTES, type NoteSummary } from '@brainoid/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LIMITS, type Limits, scaleLimits } from '../src/limits/limits.ts';
import { Meter, Turns } from '../src/limits/meter.ts';
import { visitorFrom } from '../src/limits/visitor.ts';
import { addWork, timed, workingFor } from '../src/limits/work.ts';
import { recordWriting, writtenToday } from '../src/limits/writing.ts';
import { CatchingUp } from '../src/notes/catching-up.ts';
import { appendUpdate } from '../src/notes/content.ts';
import { indexNote } from '../src/notes/indexing.ts';
import { Shelf } from '../src/sync/shelf.ts';
import {
  alice,
  bob,
  call,
  carol,
  createBlankProject,
  database,
  documentOf,
  ok,
  type Person,
  signToken,
  startApi,
  useApi,
} from './setup.ts';
import { until } from './sync-tools.ts';

useApi();
afterEach(() => vi.useRealTimers());

/** ほとんど戻らない量。試験の間に戻って、通ってしまわないようにする。 */
const only = (burst: number) => ({ burst, perSecond: 0.001 });

/** 上限のあるAPI。手前の装置が、最後に相手のIPアドレスを書き足す。 */
function limitedApi(limits: Partial<Limits>, env: Parameters<typeof startApi>[1] = {}) {
  const app = startApi(limits, { CLIENT_IP_HEADER: 'x-forwarded-for', ...env });
  return async (
    who: Person | string | null,
    method: string,
    path: string,
    { ip = '192.0.2.1', ...init }: { ip?: string; body?: BodyInit; json?: unknown } = {},
  ) => {
    const { json, ...rest } = init;
    const headers = new Headers({ 'X-Forwarded-For': ip });
    if (who) {
      headers.set(
        'Authorization',
        `Bearer ${typeof who === 'string' ? who : await signToken(who)}`,
      );
    }
    if (json !== undefined) headers.set('Content-Type', 'application/json');
    return app.request(`/api${path}`, {
      method,
      headers,
      ...rest,
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
      ...(init.body instanceof ReadableStream ? { duplex: 'half' } : {}),
    } as RequestInit);
  };
}
async function notebook() {
  await ok(call(alice, 'POST', '/session'));
  const project = await createBlankProject(alice, 'ノート');
  // 使い方のノートを書いた分は、数えなかったことにする。
  await database.pool.query('delete from daily_writing');
  return project;
}
const statuses = async (replies: (Response | Promise<Response>)[]) =>
  (await Promise.all(replies)).map(({ status }) => status);

describe('使った量を数える', () => {
  it('使い切ると待ち、時間がたつと戻る。相手ごとに別々に数える', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const meter = new Meter({ burst: 3, perSecond: 2 });
    expect([1, 2, 3, 4].map(() => meter.take('a'))).toEqual([0, 0, 0, 500]);
    expect(meter.take('b')).toBe(0);
    vi.setSystemTime(Date.now() + 500);
    expect([meter.take('a'), meter.take('a')]).toEqual([0, 500]);
    vi.setSystemTime(Date.now() + 60_000);
    expect(meter.take('a', 3)).toBe(0);
  });

  it('あとからわかった量は、足りなくても引き、戻るまで待たせる', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const meter = new Meter({ burst: 10, perSecond: 1 });
    meter.spend('a', 15);
    expect(meter.waitFor('a')).toBe(5_000);
    vi.setSystemTime(Date.now() + 5_000);
    expect(meter.waitFor('a')).toBe(0);
    // 一度に使える量より大きなものも、全部戻っていれば、1つは通す。
    vi.setSystemTime(Date.now() + 60_000);
    expect(meter.take('a', 100)).toBe(0);
    expect(meter.take('a', 100)).toBeGreaterThan(0);
  });

  it('上限は、まとめて緩められる', () => {
    const { request, dailyBytes, requestsAtOnce } = scaleLimits(LIMITS, 2);
    expect(request).toEqual({ burst: 1_200, perSecond: 20 });
    expect([dailyBytes, requestsAtOnce]).toEqual([LIMITS.dailyBytes * 2, 8]);
  });

  it('相手を次々に変えられても、覚える数は増え続けない', () => {
    const meter = new Meter(only(1));
    for (let n = 0; n < 50_000; n++) meter.take(`相手${n}`);
    expect((meter as unknown as { used: Map<string, unknown> }).used.size).toBeLessThan(20_001);
    expect(meter.take('相手49999')).toBeGreaterThan(0);
  });

  it('同時に進める数を超えたら順番に待ち、待つ数も超えたら断る', async () => {
    const turns = new Turns(1, 1);
    const first = await turns.enter('a');
    let isIn = false;
    const second = turns.enter('a')?.then((leave) => {
      isIn = true;
      return leave;
    });
    expect(turns.enter('a')).toBeNull();
    expect(turns.tryEnter('b')).not.toBeNull();
    await Promise.resolve();
    expect(isIn).toBe(false);
    first?.();
    // 2回呼んでも、1つ分しか空かない。
    first?.();
    const leave = await second;
    expect(turns.tryEnter('a')).toBeNull();
    leave?.();
    expect(turns.tryEnter('a')).not.toBeNull();
  });

  it('本文を読み書きした時間だけを、頼んだ人の分にする', async () => {
    const spent: Record<string, number> = { a: 0, b: 0 };
    const as = (who: string, run: () => Promise<void>) =>
      workingFor((ms) => {
        spent[who] = (spent[who] ?? 0) + ms;
      }, run);
    const busy = (ms: number) => {
      const until = performance.now() + ms;
      while (performance.now() < until);
    };
    await Promise.all([
      as('a', async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        timed(() => busy(10));
      }),
      as('b', async () => addWork(3)),
    ]);
    timed(() => busy(5));
    expect(spent.b).toBe(3);
    expect(spent.a).toBeGreaterThanOrEqual(10);
    expect(spent.a).toBeLessThan(30);
  });

  it('大きな本文をいくつも開いたら、しばらく使っていないものから手放す', () => {
    const put: string[] = [];
    const note = (name: string) => ({ putDown: () => void put.push(name) });
    const [a, b, c] = [note('a'), note('b'), note('c')] as const;
    const shelf = new Shelf(100);
    shelf.keep(a, 40);
    shelf.keep(b, 40);
    shelf.keep(a, 50);
    expect(put).toEqual([]);
    shelf.keep(c, 40);
    expect(put).toEqual(['b']);
    // 1つで上限を超えるものも、使っている間は手放さない。
    shelf.keep(c, 500);
    expect(put).toEqual(['b', 'a']);
    shelf.remove(c);
    shelf.keep(b, 100);
    expect(put).toEqual(['b', 'a']);
  });
});

describe('どこから来たか', () => {
  it('ヘッダーは、手前の装置が書いた最後のものだけを信じる', () => {
    expect(visitorFrom('203.0.113.9, 192.0.2.1', '10.0.0.1')).toBe('192.0.2.1');
    expect(visitorFrom(undefined, '::ffff:192.0.2.1')).toBe('192.0.2.1');
    expect(visitorFrom('でたらめ', '10.0.0.1')).toBeNull();
    expect(visitorFrom(undefined, undefined)).toBeNull();
  });

  it('IPv6は、1つの回線に付くまとまりで見る', () => {
    const home = visitorFrom('2001:db8:1:2:aaaa::1', undefined);
    expect(home).toBe('2001:db8:1:2');
    expect(visitorFrom('2001:0DB8:0001:0002::ffff', undefined)).toBe(home);
    expect(visitorFrom('2001:db8:1:3::1', undefined)).not.toBe(home);
    expect(visitorFrom('::1', undefined)).toBe('0:0:0:0');
  });
});

describe('ログインしていない相手', () => {
  it('回線ごとに断り、いつ試せばよいかを伝える。最初に別のIPアドレスを書いても、逃れられない', async () => {
    const request = limitedApi({ visitor: only(30) });
    const config = (ip?: string) => request(null, 'GET', '/config', ip ? { ip } : {});
    expect(await statuses([config(), config(), config()])).toEqual([200, 200, 200]);
    const refused = await config('203.0.113.9, 192.0.2.1');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await refused.json()).toMatchObject({ error: { code: 'too_many_requests' } });
    expect((await config('192.0.2.2')).status).toBe(200);
  });

  it('でたらめなログインも、ない道も数える。同じ回線の、ログインした人は巻き込まない', async () => {
    const request = limitedApi({ visitor: only(20) });
    expect(
      await statuses([request('x.y.z', 'GET', '/projects'), request(null, 'GET', '/ない')]),
    ).toEqual([401, 404]);
    expect(
      await statuses([request('x.y.z', 'GET', '/projects'), request(null, 'GET', '/ない')]),
    ).toEqual([429, 429]);
    expect((await request(alice, 'POST', '/session')).status).toBe(200);
    expect((await request(alice, 'GET', '/projects')).status).toBe(200);
  });

  it('だれでも登録できるときは、1つの回線からの登録の数を限る。招待された人と、登録済みの人は数えない', async () => {
    const request = limitedApi({ signup: only(1) }, { SIGNUP_MODE: 'open' });
    const enter = async (who: Person, ip?: string) =>
      (await request(who, 'POST', '/session', ip ? { ip } : {})).status;
    expect(await enter(alice)).toBe(200);
    expect(await enter(bob)).toBe(200);
    expect(await enter(carol)).toBe(429);
    expect(await enter(bob)).toBe(200);
    expect(await enter(carol, '192.0.2.2')).toBe(200);
  });

  it('違うクーポンのコードを続けて試す回線には、待ってもらう。ほかの回線は巻き込まない', async () => {
    const request = limitedApi({ guess: only(2) });
    const guess = async (ip: string) => {
      const json = { token: 'AAAA-AAAA-AAAA-AAAA' };
      return (await request(null, 'POST', '/account/coupons/preview', { ip, json })).status;
    };
    expect([await guess('192.0.2.1'), await guess('192.0.2.1')]).toEqual([410, 410]);
    expect(await guess('192.0.2.1')).toBe(429);
    expect(await guess('192.0.2.2')).toBe(410);
  });

  it('取り込みの大きな本文は、だれだかわからない相手からは読まない', async () => {
    const request = limitedApi({});
    let read = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        read += 64 * 1024;
        controller.enqueue(new Uint8Array(64 * 1024));
        if (read > 8 * 1024 * 1024) controller.close();
      },
    });
    const reply = await request(null, 'POST', '/projects/abc/import', { body });
    expect(reply.status).toBe(401);
    expect(read).toBeLessThan(256 * 1024);
  });
});

describe('ログインした人', () => {
  it('呼びすぎた人だけを断る', async () => {
    await notebook();
    const request = limitedApi({ request: only(2) }, { SIGNUP_MODE: 'open' });
    const list = (who: Person) => request(who, 'GET', '/projects');
    expect(await statuses([list(alice), list(alice)])).toEqual([200, 200]);
    expect((await list(alice)).status).toBe(429);
    expect((await request(bob, 'POST', '/session')).status).toBe(200);
  });

  it('同時に進める数を限り、残りは待たせる。待ちきれない数は断る', async () => {
    await ok(call(alice, 'POST', '/session'));
    const request = limitedApi({ requestsAtOnce: 1, requestsWaiting: 2 });
    const list = async (token: string) => (await request(token, 'GET', '/projects')).status;
    const token = await signToken(alice);
    expect(await list(token)).toBe(200);
    // 最初の1つが終わらないうちに、残りが着くようにする。
    const blocker = await database.pool.connect();
    const replies: number[] = [];
    let all: Promise<unknown>;
    try {
      await blocker.query('begin; lock table projects in access exclusive mode');
      const ask = async () => replies.push(await list(token));
      all = Promise.all(Array.from({ length: 6 }, ask));
      await until(() => replies.length === 3, '断られる');
    } finally {
      await blocker.query('rollback');
      blocker.release();
    }
    expect(replies.slice(0, 3)).toEqual([429, 429, 429]);
    await all;
    expect(replies.slice(3)).toEqual([200, 200, 200]);
    expect(await list(token)).toBe(200);
  });

  it('増やす操作を続けると断る。読むことはできる', async () => {
    await ok(call(alice, 'POST', '/session'));
    const request = limitedApi({ change: only(25) });
    const create = async (name: string) =>
      (await request(alice, 'POST', '/projects', { json: { name } })).status;
    expect([await create('1'), await create('2'), await create('3')]).toEqual([201, 201, 429]);
    expect((await request(alice, 'GET', '/projects')).status).toBe(200);
  });

  it('大きなノートを読み続けると断る。一覧は見られる', async () => {
    const { slug } = await notebook();
    const note = await ok(
      call<NoteSummary>(alice, 'POST', `/projects/${slug}/notes`, { title: '長い' }),
    );
    await appendUpdate(database.db, note.id, documentOf('長い本文\n'.repeat(500)), null);
    const request = limitedApi({ work: only(1) });
    const root = `/projects/${slug}`;
    const read = () => request(alice, 'GET', `${root}/notes/${note.id}/markdown`);
    expect((await read()).status).toBe(200);
    expect((await read()).status).toBe(429);
    expect(
      (await request(alice, 'PATCH', `${root}/notes/${note.id}`, { json: { title: '次' } })).status,
    ).toBe(429);
    const undo = `${root}/runs/${crypto.randomUUID()}/undo`;
    expect((await request(alice, 'POST', undo)).status).toBe(429);
    expect(
      await statuses([
        request(alice, 'GET', `${root}/notes`),
        request(alice, 'GET', `${root}/search?q=長い`),
      ]),
    ).toEqual([200, 200]);
  });

  it('書き出しは、1人1つずつ。途中でやめたら、また始められる', async () => {
    const { slug } = await notebook();
    const request = limitedApi({});
    const start = () => request(alice, 'GET', `/projects/${slug}/export`);
    // 1回では送り終えない数にする。
    const notes = Array.from({ length: 60 }, (_, n) => ({ title: `${n}`, markdown: '本文' }));
    await ok(call(alice, 'POST', `/projects/${slug}/import`, { notes }));
    const first = await start();
    expect(first.status).toBe(200);
    expect((await start()).status).toBe(429);
    await first.body?.cancel();
    const again = await start();
    expect(again.status).toBe(200);
    await again.arrayBuffer();
    expect((await start()).status).toBe(200);
  });
});

describe('書ける量', () => {
  const importing = (
    request: ReturnType<typeof limitedApi>,
    slug: string,
    title: string,
    markdown: string,
  ) =>
    request(alice, 'POST', `/projects/${slug}/import`, { json: { notes: [{ title, markdown }] } });

  it('1日に書ける量を使い切ると、増やせなくなる。読むことと消すことはできる', async () => {
    const { slug } = await notebook();
    const request = limitedApi({ dailyBytes: 10_000 });
    expect((await importing(request, slug, '1つ目', 'あ'.repeat(3_000))).status).toBe(200);
    const refused = await importing(request, slug, '2つ目', '短い');
    expect(refused.status).toBe(429);
    expect(JSON.stringify(await refused.json())).toContain('明日になると、再び書き込めます');
    const root = `/projects/${slug}/notes`;
    expect((await request(alice, 'POST', root, { json: { title: '3つ目' } })).status).toBe(429);
    const list = (await (await request(alice, 'GET', root)).json()) as { notes: NoteSummary[] };
    expect(list.notes.map(({ title }) => title)).toEqual(['1つ目']);
    expect((await request(alice, 'DELETE', `${root}/${list.notes[0]?.id}`)).status).toBe(204);
  });

  it('まとめて取り込んでいる途中で使い切ると、そこで止まる。入れ終えたノートは残る', async () => {
    const { slug } = await notebook();
    const request = limitedApi({ dailyBytes: 10_000 });
    const notes = ['1つ目', '2つ目', '3つ目'].map((title) => ({
      title,
      markdown: 'あ'.repeat(3_000),
    }));
    const root = `/projects/${slug}`;
    const refused = await request(alice, 'POST', `${root}/import`, { json: { notes } });
    expect(refused.status).toBe(429);
    const list = (await (await request(alice, 'GET', `${root}/notes`)).json()) as {
      notes: NoteSummary[];
    };
    expect(list.notes.map(({ title }) => title)).toEqual(['1つ目']);
    // 次の日に、同じファイルで続けられる。
    await database.pool.query('update daily_writing set day = day - 1');
    const rest = await ok(call<ImportResult>(alice, 'POST', `${root}/import`, { notes }));
    expect(rest).toMatchObject({ created: 2, skipped: ['1つ目'] });
  });

  it('書いた人ごとに、更新と、新しくできた履歴の版を数える。AIが書いた分は数えない', async () => {
    const { id: aliceId } = await ok(call<{ id: string }>(alice, 'POST', '/session'));
    const { slug } = await notebook();
    const note = await ok(
      call<NoteSummary>(alice, 'POST', `/projects/${slug}/notes`, { title: 'ノート' }),
    );
    const first = documentOf('あ'.repeat(1_000));
    await appendUpdate(database.db, note.id, first, aliceId);
    await indexNote(database.db, note.id);
    const once = await writtenToday(database.db, aliceId);
    expect(once).toBeGreaterThan(first.length + 6_000);
    // 同じ版にまとめられる間は、更新の分だけ増える。
    const second = documentOf('い');
    await appendUpdate(database.db, note.id, second, aliceId);
    await indexNote(database.db, note.id);
    expect(await writtenToday(database.db, aliceId)).toBe(once + second.length);
    await appendUpdate(database.db, note.id, documentOf('う'), null);
    await indexNote(database.db, note.id);
    expect(await writtenToday(database.db, aliceId)).toBe(once + second.length);

    await database.pool.query('update daily_writing set day = day - 1');
    expect(await writtenToday(database.db, aliceId)).toBe(0);
    await recordWriting(database.db, new Map([[aliceId, 5]]));
    expect(await writtenToday(database.db, aliceId)).toBe(5);
  });

  it('長すぎるノートは、取り込まずに知らせる。ほかのノートは入る', async () => {
    const { slug } = await notebook();
    const long = 'あ'.repeat(1_000);
    const result = await ok(
      call<ImportResult>(alice, 'POST', `/projects/${slug}/import`, {
        notes: [
          { title: '細かすぎる', markdown: 'あ\n'.repeat(100_000) },
          { title: '長い', markdown: `${long}\n`.repeat(250) },
        ],
      }),
    );
    expect(result).toEqual({ created: 1, skipped: [], tooLong: ['細かすぎる'] });
    const { rows } = await database.pool.query<{ size: number }>(
      'select max(octet_length(update)) as size from note_updates',
    );
    expect(rows[0]?.size).toBeLessThan(MAX_NOTE_BYTES);
  });
});

describe('反映の遅れを取り戻す', () => {
  it('失敗し続けるノートがあっても、ほかのノートの番が回ってくる', async () => {
    const { slug } = await notebook();
    const write = async (title: string, text: string) => {
      const note = await ok(call<NoteSummary>(alice, 'POST', `/projects/${slug}/notes`, { title }));
      await appendUpdate(database.db, note.id, documentOf(text), null);
      return note.id;
    };
    // PostgreSQLの文字列には入らない文字。
    for (const title of ['壊れ1', '壊れ2']) await write(title, 'a\u0000b');
    const fine = await write('ふつう', '本文');
    const catching = new CatchingUp(database.db, 1);
    const soon = new Date(Date.now() + 60_000);
    const isDone = async () =>
      (
        await database.pool.query<{ done: boolean }>(
          'select indexed_seq = last_seq as done from notes where id = $1',
          [fine],
        )
      ).rows[0]?.done;
    for (let n = 0; n < 2; n++) await catching.run(soon);
    expect(await isDone()).toBe(false);
    await catching.run(soon);
    expect(await isDone()).toBe(true);
  });
});
