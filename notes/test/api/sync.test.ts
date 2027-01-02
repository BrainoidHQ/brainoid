import { endLogin } from '@brainoid/account';
import {
  CLOSE,
  type CreatedInvite,
  DOCUMENT_FORMAT,
  decodeFrame,
  encodeUpdate,
  type Me,
  type NoteSummary,
  type ProjectSummary,
  type ServerMessage,
} from '@brainoid/contract';
import { $lines, lineText, parseMarkdown } from '@brainoid/document';
import { type Bytes, createDocument, readDocument } from '@brainoid/document/server';
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { $split, $type } from '../../../packages/document/test/client.ts';
import { cutLogins } from '../src/auth/signing-out.ts';
import { appendUpdate, loadDocument } from '../src/notes/content.ts';
import { indexNote } from '../src/notes/indexing.ts';
import { Room, type Session } from '../src/sync/room.ts';
import { Shelf } from '../src/sync/shelf.ts';
import {
  alice,
  bob,
  call,
  carol,
  createBlankProject,
  database,
  logIn,
  ok,
  type Person,
  signToken,
  useApi,
} from './setup.ts';
import { Line, MemoryStore, sleep, until, Writer } from './sync-tools.ts';

useApi();

let aliceId: string;
let project: ProjectSummary;
let note: NoteSummary;
let lines: Line[] = [];
let writers: Writer[] = [];

beforeEach(async () => {
  aliceId = (await ok(call<Me>(alice, 'POST', '/session'))).id;
  project = await createBlankProject(alice, 'Notes');
  note = await ok(
    call<NoteSummary>(alice, 'POST', `/projects/${project.slug}/notes`, { title: 'ノート' }),
  );
});
afterEach(async () => {
  for (const writer of writers) writer.connection.leave();
  for (const line of lines) await line.close();
  const errors = writers.flatMap((writer) => writer.errors);
  lines = [];
  writers = [];
  expect(errors).toEqual([]);
});

async function line(options?: ConstructorParameters<typeof Line>[0]): Promise<Line> {
  const added = new Line(options);
  await added.start();
  lines.push(added);
  return added;
}
function open(on: Line, who: Person = alice, store?: MemoryStore): Writer {
  const writer = new Writer(on, { id: note.id }, who, store);
  writers.push(writer);
  return writer;
}
async function invite(who: Person): Promise<string> {
  const path = `/projects/${project.slug}/invites`;
  const { token } = await ok(call<CreatedInvite>(alice, 'POST', path));
  await ok(call(who, 'POST', '/invites/accept', { token }));
  return (await ok(call<Me>(who, 'POST', '/session'))).id;
}
async function storedText(): Promise<string> {
  const { document } = await loadDocument(database.db, note.id);
  const text = readDocument(document.encode()).map(lineText).join('\n');
  document.destroy();
  return text;
}

const excerpt = async () =>
  (await ok(call<NoteSummary>(alice, 'GET', `/projects/${project.slug}/notes/${note.id}`))).excerpt;
const typeAtEnd = (writer: Writer, text: string) =>
  writer.edit(() => {
    const last = $lines().length - 1;
    $type(last, $lines()[last]?.getTextContentSize() ?? 0, text);
  });

async function agree(all: readonly Writer[]): Promise<void> {
  await Promise.all(all.map((writer) => writer.saved()));
  await until(
    () => all.every((writer) => writer.snapshot() === all[0]?.snapshot()),
    '全員の画面が同じになる',
  );
}

describe('同期', () => {
  it('空のノートを2人が同時に開いて書いても、どちらも残る', async () => {
    const on = await line();
    await invite(bob);
    const [a, b] = [open(on), open(on, bob)] as const;
    await Promise.all([a.opened(), b.opened()]);
    // 開いただけでは、書いたことにならない。
    expect([a.status.unsaved, b.status.unsaved]).toEqual([false, false]);
    typeAtEnd(a, 'アリス');
    typeAtEnd(b, 'ボブ');
    await agree([a, b]);
    expect(a.text()).toContain('アリス');
    expect(a.text()).toContain('ボブ');
    expect(a.markdown()).toHaveLength(1);
    expect(await storedText()).toBe(a.markdown().join('\n'));
  });

  it('別々のサーバーにつないでいても、届く', async () => {
    const [one, two] = [await line(), await line()];
    const [a, b] = [open(one), open(two)] as const;
    await Promise.all([a.opened(), b.opened()]);
    for (let n = 0; n < 20; n++) {
      typeAtEnd(n % 2 ? a : b, `<${n}>`);
      await sleep(5);
    }
    await agree([a, b]);
    for (let n = 0; n < 20; n++) expect(b.text()).toContain(`<${n}>`);
    // 番号は、飛ばず、重ならない。
    const { rows } = await database.pool.query<{ seqs: string[] }>(
      'select array_agg(seq order by seq) as seqs from note_updates',
    );
    expect(rows[0]?.seqs.map(Number)).toEqual(rows[0]?.seqs.map((_, index) => index + 1));
  });

  it('サーバーの入れ替えと回線の切断を繰り返しても、1文字も消えず、重ならない', async () => {
    const [one, two] = [await line(), await line()];
    const all = [open(one), open(one), open(two)];
    await Promise.all(all.map((writer) => writer.opened()));
    const written: string[] = [];
    let typing = true;
    const type = async (writer: Writer, name: string) => {
      for (let n = 0; typing; n++) {
        const token = `<${name}${n}>`;
        written.push(token);
        writer.edit(() => {
          const count = $lines().length;
          const index = Math.floor(Math.random() * count);
          const $size = () => $lines()[index]?.getTextContentSize() ?? 0;
          // ほかの人の語の途中に入ると数えられないので、語の切れ目か行の頭に足す。
          $type(index, Math.random() < 0.5 ? 0 : $size(), token);
          if (Math.random() < 0.2 && count < 30) $split(index, $size());
        });
        await sleep(5 + Math.random() * 30);
      }
    };
    const typists = all.map((writer, index) => type(writer, 'abc'[index] ?? ''));
    for (let round = 0; round < 6; round++) {
      await sleep(150 + Math.random() * 250);
      const target = round % 2 ? one : two;
      if (round % 3 === 0) target.cut();
      else await target.restart();
    }
    typing = false;
    await Promise.all(typists);
    await agree(all);

    const text = all[0]?.text() ?? '';
    expect(written.length).toBeGreaterThan(100);
    const lost = written.filter((token) => !text.includes(token));
    const doubled = written.filter((token) => text.split(token).length > 2);
    expect({ lost, doubled }).toEqual({ lost: [], doubled: [] });
    expect(await storedText()).toBe(all[0]?.markdown().join('\n'));
    for (const { store } of all) expect(store.items.size).toBe(0);
  }, 60_000);

  it('保存に失敗したら届いたことにせず、直ったら送り直す', async () => {
    const on = await line();
    const [a, b] = [open(on), open(on)] as const;
    await Promise.all([a.opened(), b.opened()]);
    typeAtEnd(a, '前');
    await agree([a, b]);
    await database.pool.query(`
      create function fail() returns trigger language plpgsql as $$ begin raise 'full'; end $$;
      create trigger fail before insert on note_updates execute function fail();
    `);
    try {
      typeAtEnd(a, '後');
      await a.reaches('offline');
      expect(a.status.unsaved).toBe(true);
      expect(a.store.items.size).toBeGreaterThan(0);
      expect(b.text()).toBe('前');
    } finally {
      await database.pool.query('drop trigger fail on note_updates; drop function fail()');
    }
    await agree([a, b]);
    expect(b.text()).toBe('前後');
  });

  it('切れている間に書いて画面を閉じても、次に開いたときに送られる', async () => {
    const on = await line();
    const store = new MemoryStore();
    const closed = new Writer(on, { id: note.id }, alice, store);
    await closed.opened();
    typeAtEnd(closed, '送った分。');
    await closed.saved();
    on.up = false;
    on.cut();
    await closed.reaches('offline');
    typeAtEnd(closed, '送れなかった分。');
    await until(() => store.items.size > 0, '手元に控える');
    // タブを閉じたのと同じく、この画面からは、もう送られない。
    const kept = new MemoryStore();
    for (const { update } of await store.load()) await kept.add(update);
    closed.connection.pause();
    expect(await storedText()).toBe('送った分。');

    on.up = true;
    const reopened = open(on, alice, kept);
    await reopened.opened();
    await reopened.saved();
    expect(reopened.text()).toBe('送った分。送れなかった分。');
    expect(await storedText()).toBe('送った分。送れなかった分。');
    await until(() => kept.items.size === 0, '控えを片付ける');
    closed.connection.leave();
  });

  it('まだないノートは、書いたときに作られる。作れなければ、作れるまで待つ', async () => {
    const on = await line();
    let attempts = 0;
    const create = async () => {
      if (++attempts < 3) throw new Error('つながらない');
      const path = `/projects/${project.slug}/notes`;
      return (await ok(call<NoteSummary>(alice, 'POST', path, { title: '新しい' }))).id;
    };
    const people = [1, 2].map(() => new Writer(on, { create }, alice)) as [Writer, Writer];
    writers.push(...people);
    const [a, b] = people;
    await Promise.all([a.opened(), b.opened()]);
    await sleep(50);
    expect(attempts).toBe(0);
    typeAtEnd(a, 'アリス');
    typeAtEnd(b, 'ボブ');
    await agree([a, b]);
    expect(a.markdown()).toHaveLength(1);
    expect(a.text()).toMatch(/^(アリスボブ|ボブアリス)$/);
    const { rows } = await database.pool.query("select title from notes where title = '新しい'");
    expect(rows).toHaveLength(1);
  });

  it('画面を離れても、残りを送り終えてから切る', async () => {
    const on = await line();
    const writer = open(on);
    await writer.opened();
    typeAtEnd(writer, '最後の一言');
    writer.connection.leave();
    await writer.connection.done;
    expect(await storedText()).toBe('最後の一言');
  });

  it('APIからの編集も、開いている画面に届く', async () => {
    const on = await line();
    const target = await ok(
      call<NoteSummary>(alice, 'POST', `/projects/${project.slug}/notes`, { title: '行き先' }),
    );
    const writer = open(on);
    await writer.opened();
    typeAtEnd(writer, '[[行き先]] へ');
    await writer.saved();
    await indexNote(database.db, note.id);
    await ok(
      call(alice, 'PATCH', `/projects/${project.slug}/notes/${target.id}`, { title: '新しい先' }),
    );
    await until(() => writer.text() === '[[新しい先]] へ', '書き換えが届く');
  });

  it('古い更新が消えたあとでも、つなぎ直せる', async () => {
    const on = await line();
    const [a, b] = [open(on), open(on)] as const;
    await Promise.all([a.opened(), b.opened()]);
    b.connection.pause();
    for (const text of ['1', '2', '3']) {
      typeAtEnd(a, text);
      await a.saved();
    }
    await indexNote(database.db, note.id);
    await database.pool.query('delete from note_updates');
    b.connection.resume();
    await agree([a, b]);
    expect(b.text()).toBe('123');
  });

  it('書いたことは、しばらくすると一覧とリンクに反映される', async () => {
    const on = await line();
    const writer = open(on);
    await writer.opened();
    typeAtEnd(writer, '[[相手]] について');
    await until(async () => (await excerpt()) === '相手 について', '一覧に反映される');
  });
});

describe('つながり', () => {
  it('つながるノートが変わると、その先を開いている人にだけ伝わる', async () => {
    const [one, two] = [await line(), await line()];
    const create = (title: string) =>
      ok(call<NoteSummary>(alice, 'POST', `/projects/${project.slug}/notes`, { title }));
    const open = (on: Line, { id }: NoteSummary) => {
      const writer = new Writer(on, { id }, alice);
      writers.push(writer);
      return writer;
    };
    const [author, type, other] = [
      await create('夏目漱石'),
      await create('本'),
      await create('別'),
    ];
    const book = open(one, note);
    // 別のサーバーで開いている人にも伝わる。
    const watching = { author: open(two, author), type: open(two, type), other: open(two, other) };
    await Promise.all([book, ...Object.values(watching)].map((writer) => writer.opened()));

    typeAtEnd(book, '著者:: [[夏目漱石]]');
    await until(() => watching.author.relatedChanges === 1, '著者のノートに伝わる');
    book.edit(() => $split(0, $lines()[0]?.getTextContentSize() ?? 0));
    typeAtEnd(book, 'type:: [[本]]');
    // まとめ方に関わるので、つながる先のすべてに伝える。
    await until(
      () => watching.type.relatedChanges === 1 && watching.author.relatedChanges === 2,
      '型のノートに伝わる',
    );
    // つながりが変わらない編集では、読み直させない。
    book.edit(() => $split(1, $lines()[1]?.getTextContentSize() ?? 0));
    typeAtEnd(book, '感想');
    await until(async () => (await excerpt()).includes('感想'), '反映される');
    await sleep(100);
    expect(Object.values(watching).map((writer) => writer.relatedChanges)).toEqual([2, 1, 0]);
  }, 20_000);

  it('起動したときに、検索の写しがないノートを作り直す', async () => {
    await ok(
      call(alice, 'POST', `/projects/${project.slug}/import`, {
        notes: Array.from({ length: 70 }, (_, n) => ({ title: `p${n}`, markdown: '見つかる' })),
      }),
    );
    await database.pool.query('delete from note_search');
    await line();
    await until(async () => {
      const { rows } = await database.pool.query('select count(*)::int as count from note_search');
      return rows[0].count === 71;
    }, 'すべてのノートの写しができる');
  });
});

describe('誰が開けるか', () => {
  it('参加していない人、消えたノート、期限切れのログインは開けない', async () => {
    const on = await line();
    const stranger = open(on, carol);
    await stranger.reaches('gone');
    await ok(call(alice, 'DELETE', `/projects/${project.slug}/notes/${note.id}`));
    await open(on).reaches('gone');

    const code = await new Promise<number>((resolve) => {
      const socket = new WebSocket(on.url);
      socket.onopen = async () => {
        const token = await signToken(alice, { exp: 1 });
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
      socket.onclose = (event) => resolve(event.code);
    });
    expect(code).toBe(CLOSE.unauthenticated);
  });

  it('ログアウトすると、そのログインで開いている画面だけが、その場で切れる', async () => {
    const admitted: string[] = [];
    const on = await line({
      async admit(token) {
        const login = await logIn(token);
        admitted.push(login.loginId);
        return login;
      },
    });
    const gone = open(on);
    await gone.opened();
    const other = open(on);
    await other.opened();
    await cutLogins(database.db, (tx) => endLogin(tx, alice.uid, String(admitted[0])));
    // この画面は、新しくログインしてつなぎ直す。本物の画面では、引換券をもらえないので、止まる。
    await until(() => admitted.length === 3, 'つなぎ直す');
    expect(other.status.state).toBe('online');
    await gone.opened();
  });

  it('切れたという知らせを聞き逃しても、つながったあとで確かめる', async () => {
    const on = await line({
      async admit(token) {
        const login = await logIn(token);
        // 確かめてから席に着くまでの間に、ログアウトした。
        await database.pool.query('delete from account.logins');
        return login;
      },
    });
    const codes: number[] = [];
    const socket = new WebSocket(on.url);
    socket.onclose = (event) => codes.push(event.code);
    socket.onopen = async () => {
      const opening = { type: 'open', token: await signToken(alice), noteId: note.id };
      socket.send(JSON.stringify({ ...opening, format: DOCUMENT_FORMAT, since: null }));
    };
    await until(() => codes.length > 0, '切られる');
    expect(codes).toEqual([CLOSE.unauthenticated]);
  });

  it('参加者から外すと、開いている画面もその場で切れる', async () => {
    const [one, two] = [await line(), await line()];
    const bobId = await invite(bob);
    const [a, b] = [open(one), open(two, bob)] as const;
    await Promise.all([a.opened(), b.opened()]);
    await ok(call(alice, 'DELETE', `/projects/${project.slug}/members/${bobId}`));
    await b.reaches('gone');
    typeAtEnd(a, '秘密');
    await a.saved();
    expect(b.text()).toBe('');
    expect(a.status.state).toBe('online');
    await ok(call(alice, 'DELETE', `/projects/${project.slug}`));
    await a.reaches('gone');
  });

  it.each([
    [
      '参加者から外す',
      (id: string) => call(alice, 'DELETE', `/projects/${project.slug}/members/${id}`),
    ],
    ['ノートを消す', () => call(alice, 'DELETE', `/projects/${project.slug}/notes/${note.id}`)],
  ])('開いている途中の人も、%sと開けない', async (_, revoke) => {
    const on = await line();
    const bobId = await invite(bob);
    // 権限を確かめたあと、本文を読むところで待たせる。
    const blocker = await database.pool.connect();
    let b: Writer;
    try {
      await blocker.query('begin; lock table note_snapshots in access exclusive mode');
      b = open(on, bob);
      await until(async () => {
        const { rows } = await blocker.query(
          "select 1 from pg_locks where relation = 'note_snapshots'::regclass and not granted",
        );
        return rows.length > 0;
      }, '本文を読もうとする');
      await ok(revoke(bobId));
      await sleep(100);
    } finally {
      await blocker.query('rollback');
      blocker.release();
    }
    await b.reaches('gone');
    expect(b.ready).toBe(false);
  });

  it('外した知らせが届いていなくても、外れた人が書いた分は保存せず、その人だけを切る', async () => {
    const on = await line();
    const bobId = await invite(bob);
    const [a, b] = [open(on), open(on, bob)] as const;
    await Promise.all([a.opened(), b.opened()]);
    typeAtEnd(b, '前');
    await agree([a, b]);
    await database.pool.query('delete from project_members where user_id = $1', [bobId]);
    typeAtEnd(b, '後');
    await b.reaches('gone');
    typeAtEnd(a, 'も書ける');
    await a.saved();
    expect(await storedText()).toBe('前も書ける');
    expect(a.status.state).toBe('online');
  });
});

describe('ほかのサーバーからの連絡が途切れたとき', () => {
  /** 連絡用の接続だけを切り、つながせない。ふだんの問い合わせは、いつもどおりにできる。 */
  async function deafLine() {
    let isDown = false;
    const listeners: pg.Client[] = [];
    const openClient = async () => {
      if (isDown) throw new Error('連絡用の接続を作れません');
      const client = await database.openClient();
      listeners.push(client);
      return client;
    };
    const on = await line({ database: { ...database, openClient } });
    return {
      on,
      async cutOff() {
        isDown = true;
        await listeners.at(-1)?.end();
      },
      restore() {
        isDown = false;
      },
    };
  }
  const remove = (id: string) =>
    ok(call(alice, 'DELETE', `/projects/${project.slug}/members/${id}`));

  it('その間に外された人には、同じサーバーで書かれた分も届かない', async () => {
    const { on, cutOff } = await deafLine();
    const bobId = await invite(bob);
    const [a, b] = [open(on), open(on, bob)] as const;
    await Promise.all([a.opened(), b.opened()]);
    typeAtEnd(a, '前');
    await agree([a, b]);
    await cutOff();
    await remove(bobId);
    typeAtEnd(a, 'と秘密');
    await a.saved();
    await b.reaches('gone');
    expect(b.text()).toBe('前');
    expect(a.status.state).toBe('online');
  });

  it('つながり直したら、外された人を切ってから、届いていなかった分を配る', async () => {
    const { on, cutOff, restore } = await deafLine();
    const other = await line();
    const bobId = await invite(bob);
    await invite(carol);
    const [a, b, c] = [open(other), open(on, bob), open(on, carol)] as const;
    await Promise.all([a, b, c].map((writer) => writer.opened()));
    await cutOff();
    await remove(bobId);
    typeAtEnd(a, '秘密');
    await a.saved();
    restore();
    await b.reaches('gone');
    await agree([a, c]);
    expect(c.text()).toBe('秘密');
    expect(b.text()).toBe('');
  });
});

describe('今いる人', () => {
  it('別のサーバーの人も見え、いなくなると消える', async () => {
    const [one, two] = [await line(), await line()];
    await invite(bob);
    // 見せるのは、本名ではなく、自分で決めた名前。
    await ok(call(bob, 'PATCH', '/account', { username: 'robert' }));
    const a = open(one);
    await a.opened();
    a.connection.setCursor({ at: 1 });
    const b = open(two, bob);
    await b.opened();
    await until(() => b.peers.length === 1 && a.peers.length === 1, '互いに見える');
    expect(a.peers[0]?.user).toMatchObject({ name: 'robert' });
    await until(() => JSON.stringify(b.peers[0]?.cursor) === '{"at":1}', '先にいた人の場所');
    a.connection.setCursor({ at: 2 });
    await until(() => JSON.stringify(b.peers[0]?.cursor) === '{"at":2}', '動いた場所');
    b.connection.leave();
    await until(() => a.peers.length === 0, 'いなくなる');
  });
});

describe('部屋', () => {
  it('ほかのサーバーが先に保存した更新を、番号の順に、抜かさず配る', async () => {
    const room = new Room(database.db, note.id, project.id);
    const heard: number[] = [];
    const session = (id: string, hear: boolean): Session => ({
      id,
      user: { id: aliceId, name: 'alice', photoUrl: null },
      send: () => {},
      sendFrame: (frame) => void (hear && heard.push(decodeFrame(frame).seq)),
      askToReconnect: () => expect.unreachable(),
      dismiss: () => expect.unreachable(),
    });
    const sender = session('a', false);
    await room.join(sender, null);
    await room.join(session('b', true), 0);

    const updates = ['1', '2', '3', '4'].map((text) => createDocument(parseMarkdown(text)));
    const [first, second, third, fourth] = updates as [Bytes, Bytes, Bytes, Bytes];
    await room.receive(sender, 1, first);
    // 知らせが届く前に、こちらの保存が割り込んだ場合。
    await appendUpdate(database.db, note.id, second, aliceId);
    await room.receive(sender, 2, third);
    expect(heard).toEqual([1, 2, 3]);
    // 壊れた更新のあとで作り直す間に、進んでいた場合。
    await appendUpdate(database.db, note.id, fourth, aliceId);
    await room.receive(sender, 3, new Uint8Array([1, 2, 3]));
    await room.catchUp(4);
    expect(heard).toEqual([1, 2, 3, 4]);
    // 遅れて届いた知らせは、2回配らない。
    await room.catchUp(2);
    expect(heard).toEqual([1, 2, 3, 4]);
    await room.close();
  });

  it('開いたあとに大きくなった本文も、置き場の大きさに数える', async () => {
    const other = await ok(
      call<NoteSummary>(alice, 'POST', `/projects/${project.slug}/notes`, { title: '別' }),
    );
    const shelf = new Shelf(5_000);
    const rooms = [note, other].map(({ id }) => new Room(database.db, id, project.id, { shelf }));
    const session: Session = {
      id: 'a',
      user: { id: aliceId, name: 'alice', photoUrl: null },
      send: () => {},
      sendFrame: () => {},
      askToReconnect: () => expect.unreachable(),
      dismiss: () => expect.unreachable(),
    };
    for (const room of rooms) await room.join(session, null);
    const [first, second] = rooms as [Room, Room];
    const putDown = vi.spyOn(first, 'putDown');
    const large = (letter: string) => createDocument(parseMarkdown(letter.repeat(3_000)));
    await first.receive(session, 1, large('x'));
    expect(putDown).not.toHaveBeenCalled();
    await second.receive(session, 1, large('x'));
    expect(putDown).toHaveBeenCalledOnce();
    // ほかのサーバーから届いた分でも、大きくなる。
    const putDownSecond = vi.spyOn(second, 'putDown');
    await appendUpdate(database.db, note.id, large('y'), aliceId);
    await first.catchUp(2);
    expect(putDownSecond).toHaveBeenCalledOnce();
    for (const room of rooms) await room.close();
  });
});

describe('壊れた相手', () => {
  /** 画面を通さずに、サーバーと直接話す。 */
  async function raw(on: Line) {
    const socket = new WebSocket(on.url);
    socket.binaryType = 'arraybuffer';
    const messages: ServerMessage[] = [];
    let closed: number | null = null;
    socket.onmessage = ({ data }) => {
      if (typeof data === 'string') messages.push(JSON.parse(data));
    };
    socket.onclose = (event) => {
      closed = event.code;
    };
    await new Promise((resolve) => {
      socket.onopen = resolve;
    });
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
    const next = async (type: ServerMessage['type']) => {
      await until(() => messages.some((message) => message.type === type), type);
      return messages.splice(0).find((message) => message.type === type);
    };
    await next('synced');
    return { socket, next, closed: () => closed };
  }

  it('壊れた更新は断り、保存も配りもしない。ほかの人は書き続けられる', async () => {
    const on = await line();
    const writer = open(on);
    await writer.opened();
    typeAtEnd(writer, 'ふつう');
    await writer.saved();
    const bad = await raw(on);
    const valid = createDocument(parseMarkdown('x'));
    for (const broken of [new Uint8Array([1, 2, 3, 4, 5]), valid.slice(0, valid.length / 2)]) {
      bad.socket.send(encodeUpdate(7, broken));
      expect(await bad.next('rejected')).toEqual({
        type: 'rejected',
        id: 7,
        reason: 'broken',
      });
    }
    typeAtEnd(writer, 'に書ける');
    await writer.saved();
    expect(await storedText()).toBe('ふつうに書ける');
    bad.socket.close();
  });

  it('同じ更新が2回届いても、1回だけ保存する', async () => {
    const on = await line();
    const { socket, next } = await raw(on);
    const update = createDocument(parseMarkdown('1回だけ'));
    socket.send(encodeUpdate(1, update));
    expect(await next('saved')).toEqual({ type: 'saved', id: 1, seq: 1 });
    socket.send(encodeUpdate(2, update));
    expect(await next('saved')).toEqual({ type: 'saved', id: 2, seq: 1 });
    const { rows } = await database.pool.query('select count(*)::int as count from note_updates');
    expect(rows).toEqual([{ count: 1 }]);
    socket.close();
  });

  it('決まりにない内容を送る相手は切る', async () => {
    const on = await line();
    const { socket, closed } = await raw(on);
    socket.send('{"type":"unknown"}');
    await until(() => closed() !== null, '切られる');
    expect(closed()).toBe(CLOSE.badMessage);
  });

  /** ログインを確かめ終わらないサーバーに、つないだだけの相手。 */
  async function unverified() {
    let ask = () => {};
    const asked = new Promise<void>((resolve) => {
      ask = resolve;
    });
    const admit = () => {
      ask();
      return new Promise<never>(() => {});
    };
    const on = await line({ admit });
    const socket = new WebSocket(on.url);
    const closed = new Promise<number>((resolve) => {
      socket.onclose = (event) => resolve(event.code);
    });
    await new Promise((resolve) => {
      socket.onopen = resolve;
    });
    const hello = JSON.stringify({
      type: 'open',
      token: 'x',
      noteId: note.id,
      format: DOCUMENT_FORMAT,
      since: null,
    });
    return { socket, closed, asked, hello };
  }

  it('ログインを確かめる前に、たくさん送ってくる相手は切る', async () => {
    const many = await unverified();
    many.socket.send(many.hello);
    for (let n = 0; n < 100; n++) many.socket.send('{"type":"ping"}');
    expect(await many.closed).toBe(1006);

    const large = await unverified();
    large.socket.send(large.hello);
    large.socket.send(new Uint8Array(1024 * 1024));
    expect(await large.closed).toBe(1006);

    // 名乗る前の、最初の1つが大きすぎるとき。
    const first = await unverified();
    first.socket.send(new Uint8Array(1024 * 1024));
    expect(await first.closed).toBe(1006);
  });

  it('ログインを確かめ終わらないまま、いつまでも待たせない', async () => {
    const { socket, closed, asked, hello } = await unverified();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      socket.send(hello);
      await asked;
      vi.advanceTimersByTime(30_000);
      expect(await closed).toBe(CLOSE.tryAgain);
    } finally {
      vi.useRealTimers();
    }
  });
});
