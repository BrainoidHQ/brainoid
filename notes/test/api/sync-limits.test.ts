import type { Limits } from '@brainoid/account-core';
import { recordWriting } from '@brainoid/account-core';
import {
  CLOSE,
  type CreatedInvite,
  DOCUMENT_FORMAT,
  encodeUpdate,
  type NoteSummary,
  type ServerMessage,
} from '@brainoid/notes-contract';
import { appendUpdate } from '@brainoid/notes-core';
import { textLine } from '@brainoid/notes-document';
import { $setLines, createDocument, editDocument } from '@brainoid/notes-document/server';
import type { Me } from '@brainoid/shared-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  alice,
  bob,
  call,
  createBlankProject,
  database,
  documentOf,
  NO_LIMITS,
  ok,
  type Person,
  signToken,
  useApi,
} from '../../../app/test/setup.ts';
import { Line, sleep, until, Writer } from '../../../app/test/sync-tools.ts';

useApi();

let aliceId: string;
let slug: string;
let note: NoteSummary;
let lines: Line[] = [];
let writers: Writer[] = [];

beforeEach(async () => {
  aliceId = (await ok(call<Me>(alice, 'POST', '/session'))).id;
  ({ slug } = await createBlankProject(alice, 'Notes'));
  note = await ok(call<NoteSummary>(alice, 'POST', `/projects/${slug}/notes`, { title: 'ノート' }));
  await database.pool.query('delete from daily_writing');
});
afterEach(async () => {
  for (const writer of writers) writer.connection.leave();
  for (const line of lines) await line.close();
  lines = [];
  writers = [];
});

/** ほとんど戻らない量。試験の間に戻って、通ってしまわないようにする。 */
const only = (burst: number) => ({ burst, perSecond: 0.001 });

async function limited(limits: Partial<Limits>): Promise<Line> {
  const line = new Line({ limits: { ...NO_LIMITS, ...limits } });
  await line.start();
  lines.push(line);
  return line;
}
async function inviteBob(): Promise<void> {
  const { token } = await ok(call<CreatedInvite>(alice, 'POST', `/projects/${slug}/invites`));
  await ok(call(bob, 'POST', '/invites/accept', { token }));
}

/** 画面を通さずに、サーバーと直接話す。whoがnullなら、つなぐだけで名乗らない。 */
async function talk(line: Line, who: Person | null) {
  const socket = new WebSocket(line.url);
  socket.binaryType = 'arraybuffer';
  const messages: ServerMessage[] = [];
  let code: number | null = null;
  let isOpen = false;
  socket.onmessage = ({ data }) => {
    if (typeof data === 'string') messages.push(JSON.parse(data));
  };
  socket.onclose = (event) => {
    code = event.code;
  };
  socket.onopen = () => {
    isOpen = true;
  };
  await until(() => isOpen || code !== null, 'つながるか、断られる');
  if (who && isOpen) {
    const token = await signToken(who);
    socket.send(
      JSON.stringify({
        type: 'open',
        token,
        noteId: note.id,
        format: DOCUMENT_FORMAT,
        since: null,
      }),
    );
    await until(() => code !== null || messages.some(({ type }) => type === 'synced'), '開く');
  }
  let id = 0;
  return {
    socket,
    messages,
    code: () => code,
    closed: () => until(() => code !== null, '切られる'),
    /** 送って、返事を待つ。 */
    async send(update: Uint8Array): Promise<ServerMessage | null> {
      const own = ++id;
      socket.send(encodeUpdate(own, update));
      const reply = () => messages.find((message) => 'id' in message && message.id === own);
      await until(() => code !== null || reply() !== undefined, '返事が来る');
      return reply() ?? null;
    },
  };
}

describe('つなぐ数', () => {
  it('1つの回線から、つなぎ直しを繰り返すと断る', async () => {
    const line = await limited({ connect: only(2) });
    for (let n = 0; n < 2; n++) {
      const { socket, code } = await talk(line, alice);
      expect(code()).toBeNull();
      socket.close();
    }
    expect((await talk(line, alice)).code()).toBe(1006);
  });

  it('つないだまま名乗らない相手が、入口をふさぎ続けることはできない', async () => {
    const line = await limited({ openingAtOnce: 1 });
    const silent = await talk(line, null);
    expect((await talk(line, alice)).code()).toBe(1006);
    silent.socket.close();
    await silent.closed();
    // 開き終えた接続は、入口の数には入らない。
    await until(async () => (await talk(line, alice)).code() === null, '入口が空く');
    expect((await talk(line, alice)).code()).toBeNull();
  });

  it('1人が同時に開ける画面の数を限る。ほかの人は開ける', async () => {
    await inviteBob();
    const line = await limited({ connectionsPerPerson: 2 });
    const [first] = [await talk(line, alice), await talk(line, alice)];
    expect((await talk(line, alice)).code()).toBe(CLOSE.limited);
    expect((await talk(line, bob)).code()).toBeNull();
    first.socket.close();
    await first.closed();
    await until(async () => (await talk(line, alice)).code() === null, 'また開ける');
  });
});

describe('同期サーバーの働き', () => {
  it('続けて送る人を、つないだまま待たせる。1つも落とさず、順に保存する', async () => {
    const line = await limited({ work: { burst: 40, perSecond: 100 } });
    const raw = await talk(line, alice);
    const startedAt = Date.now();
    for (let n = 1; n <= 20; n++) {
      expect(await raw.send(documentOf(`${n}`))).toEqual({ type: 'saved', id: n, seq: n });
    }
    // 1つに、少なくとも5ミリ秒ずつ。合わせて100ミリ秒のうち、待たずに使えるのは40まで。
    expect(Date.now() - startedAt).toBeGreaterThan(500);
  });

  it('待つ間に切れた分は、保存しない。つなぎ直した画面が、送り直すから', async () => {
    // 開いただけで使い切り、20秒ほど待つことになる。
    const line = await limited({ work: { burst: 1, perSecond: 1 } });
    const raw = await talk(line, alice);
    raw.socket.send(encodeUpdate(1, documentOf('待っている')));
    await sleep(50);
    raw.socket.close();
    await raw.closed();
    await line.close();
    lines = [];
    const { rows } = await database.pool.query('select count(*)::int as count from note_updates');
    expect(rows).toEqual([{ count: 0 }]);
  });

  it('使いすぎている人は、つなぎ直しても、しばらく開けない', async () => {
    await inviteBob();
    const line = await limited({ work: only(10) });
    expect((await talk(line, alice)).code()).toBeNull();
    expect((await talk(line, alice)).code()).toBe(CLOSE.limited);
    expect((await talk(line, bob)).code()).toBeNull();
  });

  it('大きなノートを読み直し続ける人を切る', async () => {
    await appendUpdate(database.db, note.id, documentOf('あ'.repeat(50_000)), null);
    const line = await limited({ syncTraffic: only(400) });
    const codes: (number | null)[] = [];
    for (let n = 0; n < 4; n++) {
      const raw = await talk(line, alice);
      await sleep(20);
      codes.push(raw.code());
      raw.socket.close();
    }
    expect(codes).toEqual([null, null, CLOSE.limited, CLOSE.limited]);
  });
});

describe('ノートの大きさ', () => {
  const large = (rows: number) =>
    createDocument(Array.from({ length: rows }, () => textLine('あ'.repeat(1_000))));

  it('大きくなりすぎる更新だけを断る。そのあとも書ける', async () => {
    const line = await limited({});
    const raw = await talk(line, alice);
    expect(await raw.send(large(300))).toMatchObject({ type: 'saved' });
    expect(await raw.send(large(200))).toEqual({ type: 'rejected', id: 2, reason: 'too_large' });
    expect(await raw.send(documentOf('短い'))).toMatchObject({ type: 'saved', seq: 2 });
  });

  it('前から大きすぎるノートも、減らすことはできる', async () => {
    const state = large(400);
    await appendUpdate(database.db, note.id, state, aliceId);
    const line = await limited({});
    const raw = await talk(line, alice);
    expect(await raw.send(documentOf('足す'))).toMatchObject({ reason: 'too_large' });
    const less = editDocument(state, () => $setLines([textLine('減らした')]));
    expect(await raw.send(less as Uint8Array)).toMatchObject({ type: 'saved' });
    expect(await raw.send(documentOf('足す'))).toMatchObject({ type: 'saved' });
  });

  it('画面は、長すぎることを伝えて止まる', async () => {
    const line = await limited({});
    await appendUpdate(database.db, note.id, large(330), aliceId);
    const writer = new Writer(line, { id: note.id }, alice);
    writers.push(writer);
    await writer.opened();
    writer.edit(() => $setLines(Array.from({ length: 370 }, () => textLine('い'.repeat(1_000)))));
    await writer.reaches('too-large');
    expect(writer.store.items.size).toBe(0);
  });
});

describe('1日に書ける量', () => {
  it('使い切っても読める。書いた分は手元に残り、書けるようになると保存される', async () => {
    const line = await limited({ dailyBytes: 1_000 });
    await recordWriting(database.db, new Map([[aliceId, 1_000]]));
    const writer = new Writer(line, { id: note.id }, alice);
    writers.push(writer);
    await writer.opened();
    writer.edit(() => $setLines([textLine('待っている文章')]));
    await writer.reaches('limited');
    expect(writer.status.unsaved).toBe(true);
    expect(writer.store.items.size).toBeGreaterThan(0);

    await database.pool.query('update daily_writing set day = day - 1');
    writer.connection.retryNow();
    await writer.saved();
    expect(writer.store.items.size).toBe(0);
  });

  it('続けて書いて使い切ったら、その場で断る。画面をいくつ開いても、合わせて数える', async () => {
    const line = await limited({ dailyBytes: 5_000 });
    const [one, two] = [await talk(line, alice), await talk(line, alice)];
    // 同じ本文なら、同じ更新になり、2回目からは保存されない。
    let n = 0;
    const update = () => documentOf(`${++n}`.repeat(1_000));
    expect(await one.send(update())).toMatchObject({ type: 'saved' });
    expect(await two.send(update())).toMatchObject({ type: 'saved' });
    expect(await one.send(update())).toMatchObject({ type: 'saved' });
    expect(await two.send(update())).toMatchObject({ type: 'saved' });
    expect(await one.send(update())).toBeNull();
    expect(await two.send(update())).toBeNull();
    expect([one.code(), two.code()]).toEqual([CLOSE.limited, CLOSE.limited]);
    // つなぎ直しても、まだ数え終えていない分を、忘れない。
    const again = await talk(line, alice);
    expect(await again.send(documentOf('x'.repeat(3_000)))).toBeNull();
  });

  it('断られた画面は、すぐには押しかけず、しばらく待ってからつなぎ直す', async () => {
    const line = await limited({ connectionsPerPerson: 0 });
    const setTimer = vi.spyOn(globalThis, 'setTimeout');
    const writer = new Writer(line, { id: note.id }, alice);
    writers.push(writer);
    await writer.reaches('limited');
    const waits = setTimer.mock.calls.map(([, wait]) => wait ?? 0);
    setTimer.mockRestore();
    expect(waits.some((wait) => wait >= 30_000 && wait <= 60_000)).toBe(true);
  });
});
