import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { findAlive, type Login } from '@brainoid/account';
import {
  CLOSE,
  type ClientMessage,
  clientMessageSchema,
  DOCUMENT_FORMAT,
  decodeUpdate,
  MAX_UPDATE_BYTES,
  type PresenceUser,
  SYNC_PATH,
} from '@brainoid/contract';
import { and, inArray } from 'drizzle-orm';
import { type RawData, type WebSocket, WebSocketServer } from 'ws';
import { type Administration, findUser } from '../auth/users.ts';
import { type BusMessage, publish, type Subscription, subscribe } from '../bus.ts';
import type { DatabaseHandle } from '../db/client.ts';
import { notes } from '../db/schema.ts';
import { isPaused } from '../guard/pauses.ts';
import { AppError } from '../http/errors.ts';
import { LIMITS, type Limits } from '../limits/limits.ts';
import { Meter, Turns } from '../limits/meter.ts';
import { Refusals } from '../limits/refusals.ts';
import { visitorFrom } from '../limits/visitor.ts';
import { writtenToday } from '../limits/writing.ts';
import { log } from '../log.ts';
import { CatchingUp } from '../notes/catching-up.ts';
import { findUnsearchable, indexNote } from '../notes/indexing.ts';
import { rewriteOldLinks } from '../notes/notes.ts';
import { findOpenableNote, toPresenceUser } from './access.ts';
import { Room, type Session } from './room.ts';
import { Shelf } from './shelf.ts';

export interface SyncOptions {
  database: DatabaseHandle;
  /** 画面が名乗った引換券から、だれのログインかを確かめる。使えなければ、unauthenticatedの例外にする。 */
  admit: (ticket: string) => Promise<Login>;
  version: string;
  /** 運営する人。使いすぎても、自動では止めない。 */
  policy: Administration;
  limits?: Limits;
  /** つないできた相手のIPアドレスが入るヘッダー。なければ、直接つないできた相手を見る。 */
  ipHeader?: string | undefined;
}

/** つないでから、どのノートかを名乗るまでに待つ時間。 */
const OPEN_TIMEOUT_MS = 10_000;
/** 名乗ってから、ログインと権限を確かめ、本文を送り終えるまでに待つ時間。 */
const PREPARE_TIMEOUT_MS = 30_000;
/**
 * 開き終えるまでに受け取る量。まだ誰だかわからない相手なので、小さく抑える。
 * 画面が開き終える前に送るのは、名乗りと、ときどきのpingだけ。
 */
const MAX_OPENING_BYTES = 64 * 1024;
const MAX_OPENING_MESSAGES = 8;
/** つないだままにできる時間。過ぎたら、ログインを確かめ直すために、つなぎ直してもらう。 */
const VISIT_MS = 60 * 60 * 1000;
const PING_INTERVAL_MS = 30_000;
const SWEEP_INTERVAL_MS = 60_000;
const PRESENCE_TTL_MS = 90_000;
/** Cloud Runは、止める合図から10秒で打ち切る。返事をしない相手は待たない。 */
const GOODBYE_LIMIT_MS = 2_000;
/** 受け取りが追いつかない相手に、いつまでも溜め込まない。 */
const MAX_BUFFERED_BYTES = 16 * 1024 * 1024;
const MAX_CURSOR_CHARS = 2_000;
const MAX_WAITING_UPDATES = 8;
/** 画面は1秒に10回までしか知らせてこない。これより多い相手は、画面ではない。 */
const MAX_MESSAGES_PER_CHECK = 1_000;
/** 今いる場所を、ほかの人とほかのサーバーに知らせるのにかかる時間の目安。 */
const MOVE_WORK_MS = 0.5;
/** 書きすぎている人の更新を、つないだまま待たせる長さ。これより長くなるなら切り、あとで送り直してもらう。 */
const HOLD_MAX_MS = 60_000;
/** 今日書いた量を、確かめ直す間隔。ほかのサーバーやAPIから書いた分は、ここで気づく。 */
const WRITTEN_TTL_MS = 60_000;
const LINK_BATCH = 50;
const REBUILD_BATCH = 50;

/** 開いている人と、開いている途中の人。 */
interface Visit {
  userId: string;
  loginId: string;
  noteId: string;
  /** 権限を確かめ終わるまでは、わからない。 */
  projectId: string | null;
  ws: WebSocket;
}

/** 1つの接続から届いた更新。必ず1つずつ、届いた順に保存する。 */
interface Inbox {
  waiting: number;
  last: Promise<void>;
}

/** 1人が今日書いた量。確かめてからこのサーバーが受け取った分も、足していく。 */
interface Written {
  bytes: number;
  checkedAt: number;
}

interface Presence {
  sessionId: string;
  user: PresenceUser;
  cursor: unknown;
  seenAt: number;
}

/**
 * 同期サーバー。何台で動かしてもよい。
 * 本文はすべてデータベースにあり、ここが突然止まっても、保存済みの文字は失われない。
 */
export class SyncServer {
  private readonly database: DatabaseHandle;
  private readonly admit: SyncOptions['admit'];
  private readonly instanceId = randomUUID();
  private readonly http: Server;
  private readonly sockets = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_UPDATE_BYTES + 4,
    perMessageDeflate: false,
  });
  private readonly rooms = new Map<string, Room>();
  /** 権限が変わったときに、確かめ直す相手。部屋に入る前の人も、ここにはいる。 */
  private readonly visits = new Set<Visit>();
  /** ほかのサーバーにつないでいる人も含めた、今いる場所。 */
  private readonly presences = new Map<string, Map<string, Presence>>();
  private readonly alive = new WeakSet<WebSocket>();
  private readonly written = new Map<string, Written>();
  private subscription: Subscription | undefined;
  /** ほかのサーバーからの連絡が届いているか。 */
  private isHearing = false;
  /** 確かめている途中の権限。 */
  private readonly rechecking = new Set<Promise<unknown>>();
  private timers: NodeJS.Timeout[] = [];
  private readonly telling = new Set<Promise<void>>();
  private readonly receiving = new Set<Promise<void>>();
  private readonly limits: Limits;
  private readonly ipHeader: string | undefined;
  private readonly connects: Meter;
  private readonly openings: Turns;
  private readonly work: Meter;
  private readonly traffic: Meter;
  private readonly refusals: Refusals;
  private readonly shelf = new Shelf();
  private readonly catchingUp: CatchingUp;
  private stopping = false;
  private isRewriting = false;
  private rebuilding: Promise<void> = Promise.resolve();

  constructor({ database, admit, version, policy, limits = LIMITS, ipHeader }: SyncOptions) {
    this.database = database;
    this.admit = admit;
    this.catchingUp = new CatchingUp(database.db);
    this.refusals = new Refusals(database.db, policy);
    this.limits = limits;
    this.ipHeader = ipHeader;
    this.connects = new Meter(limits.connect);
    this.openings = new Turns(limits.openingAtOnce);
    this.work = new Meter(limits.work);
    this.traffic = new Meter(limits.syncTraffic);
    this.http = createServer((request, response) => {
      const isHealth = request.url === `${SYNC_PATH}/health`;
      response.writeHead(isHealth ? 200 : 404, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(isHealth ? { ok: true, version } : { ok: false }));
    });
    this.http.on('upgrade', (request, socket, head) => {
      if (request.url !== SYNC_PATH || this.stopping) {
        const status = this.stopping ? '503 Service Unavailable' : '404 Not Found';
        socket.end(`HTTP/1.1 ${status}\r\n\r\n`);
        return;
      }
      const opened = this.welcome(request);
      if (!opened) {
        this.refusals.add(null);
        socket.end('HTTP/1.1 429 Too Many Requests\r\n\r\n');
        return;
      }
      socket.once('close', opened);
      this.sockets.handleUpgrade(request, socket as Socket, head, (ws) =>
        this.accept(ws, socket, opened),
      );
    });
  }

  async start(port: number): Promise<number> {
    this.subscription = await subscribe(this.database.openClient, {
      onMessage: (message) => this.hear(message),
      onConnect: () => this.checkMissed(),
      onDisconnect: () => {
        this.isHearing = false;
      },
    });
    this.timers = [
      setInterval(() => this.pingAll(), PING_INTERVAL_MS),
      setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS),
    ];
    await new Promise<void>((resolve, reject) => {
      this.http.once('error', reject);
      this.http.listen(port, resolve);
    });
    this.rebuilding = this.rebuildSearch();
    const address = this.http.address();
    return typeof address === 'object' && address ? address.port : port;
  }

  /** つないでいる人を別のサーバーへ送り出し、受け取った更新を保存し終えてから止まる。 */
  async stop(): Promise<void> {
    this.stopping = true;
    for (const timer of this.timers) clearInterval(timer);
    this.http.close();
    const closed = [...this.sockets.clients].map((ws) => {
      ws.close(CLOSE.restarting);
      return new Promise((resolve) => ws.once('close', resolve));
    });
    const limit = new Promise((resolve) => setTimeout(resolve, GOODBYE_LIMIT_MS).unref());
    await Promise.race([Promise.all(closed), limit]);
    for (const ws of this.sockets.clients) ws.terminate();
    await Promise.all(this.receiving);
    await Promise.all([...this.rooms.values()].map((room) => room.close()));
    await this.rebuilding;
    await Promise.all(this.telling);
    await this.subscription?.close();
    this.http.closeAllConnections();
  }

  // ---- 接続 ----

  /** まだ誰だかわからない相手を、回線ごとに数える。開き終えるか、切れたら、返したものを呼ぶ。 */
  private welcome(request: IncomingMessage): (() => void) | null {
    const header = this.ipHeader && request.headers[this.ipHeader.toLowerCase()];
    const visitor = visitorFrom(
      Array.isArray(header) ? header.at(-1) : header || undefined,
      request.socket.remoteAddress,
    );
    if (!visitor) return () => {};
    return this.connects.take(visitor) > 0 ? null : this.openings.tryEnter(visitor);
  }

  /** 使いすぎている人を切る。画面は、しばらく待ってからつなぎ直す。 */
  private refuse({ ws, userId }: Pick<Visit, 'ws' | 'userId'>): void {
    ws.close(CLOSE.limited);
    this.refusals.add({ userId });
  }

  private accept(ws: WebSocket, socket: Duplex, opened: () => void): void {
    this.alive.add(ws);
    ws.on('pong', () => this.alive.add(ws));
    ws.on('error', (err) => log.info({ err }, '接続が途中で切れました'));

    // 届いたバイトをそのまま数える。1つのメッセージを少しずつ送られても、溜め込まない。
    let received = 0;
    const measure = (chunk: Buffer) => {
      received += chunk.length;
      if (received > MAX_OPENING_BYTES) ws.terminate();
    };
    socket.on('data', measure);

    let timeout = setTimeout(() => ws.close(CLOSE.badMessage), OPEN_TIMEOUT_MS);
    ws.once('message', (data, isBinary) => {
      clearTimeout(timeout);
      const message = isBinary ? null : readMessage(data);
      if (message?.type !== 'open') {
        ws.close(CLOSE.badMessage);
        return;
      }
      timeout = setTimeout(() => ws.close(CLOSE.tryAgain), PREPARE_TIMEOUT_MS);
      // 開く準備をしている間に届いたものを、取りこぼさない。
      const early: [RawData, boolean][] = [];
      const hold = (next: RawData, binary: boolean) => {
        if (early.length < MAX_OPENING_MESSAGES) early.push([next, binary]);
        else ws.terminate();
      };
      ws.on('message', hold);
      void this.open(ws, message)
        .then((handle) => {
          if (!handle) return;
          opened();
          clearTimeout(timeout);
          socket.off('data', measure);
          ws.off('message', hold);
          for (const [next, binary] of early) handle(next, binary);
          ws.on('message', handle);
        })
        .catch((error: unknown) => {
          if (error instanceof AppError) {
            ws.close(error.code === 'unauthenticated' ? CLOSE.unauthenticated : CLOSE.gone);
            return;
          }
          log.error({ err: error, noteId: message.noteId }, 'ノートを開けませんでした');
          ws.close(CLOSE.tryAgain);
        });
    });
    ws.once('close', () => clearTimeout(timeout));
  }

  private async open(ws: WebSocket, message: ClientMessage & { type: 'open' }) {
    const { db } = this.database;
    const { noteId, format } = message;
    if (format !== DOCUMENT_FORMAT) {
      // 画面のほうが新しければ、入れ替わる途中なので、少し待てば新しいサーバーにつながる。
      ws.close(format < DOCUMENT_FORMAT ? CLOSE.outdated : CLOSE.tryAgain);
      return null;
    }
    const login = await this.admit(message.token);
    const user = await findUser(db, login);
    if (ws.readyState !== ws.OPEN) return null;
    if (!user) {
      ws.close(CLOSE.gone);
      return null;
    }

    const isBusy = this.work.waitFor(user.id) > 0 || this.traffic.waitFor(user.id) > 0;
    const own = [...this.visits].filter(({ userId }) => userId === user.id);
    if (isBusy || own.length >= this.limits.connectionsPerPerson) {
      this.refuse({ ws, userId: user.id });
      return null;
    }
    // 画面は、新しい引換券でつなぎ直す。使わないまま期限が切れたログインは、ここで気づく。
    const expiring = setTimeout(() => ws.close(CLOSE.tryAgain), VISIT_MS);
    ws.once('close', () => clearTimeout(expiring));

    // 載せてから確かめる。逆にすると、確かめてから載せるまでの間に外された人を、見落とす。
    const { loginId } = login;
    const visit: Visit = { userId: user.id, loginId, noteId, projectId: null, ws };
    this.visits.add(visit);
    ws.once('close', () => this.visits.delete(visit));
    // ログアウトした知らせも、載せる前に届いていたかもしれない。
    if (!(await findAlive(db, [loginId])).has(loginId)) {
      ws.close(CLOSE.unauthenticated);
      return null;
    }
    // 画面は、ときどきつなぎ直しながら待つ。書いたものは、つながるまで手元に残る。
    if (await isPaused(db, 'service')) {
      ws.close(CLOSE.tryAgain);
      return null;
    }
    const projectId = await findOpenableNote(db, user.id, noteId);
    if (!projectId) {
      ws.close(CLOSE.gone);
      return null;
    }
    visit.projectId = projectId;

    const presenceUser = await toPresenceUser(db, user);
    if (ws.readyState !== ws.OPEN) return null;
    const inbox: Inbox = { waiting: 0, last: Promise.resolve() };

    const session: Session = {
      id: randomUUID(),
      user: presenceUser,
      send: (outgoing) => this.deliver(visit, JSON.stringify(outgoing)),
      sendFrame: (frame) => this.deliver(visit, frame),
      askToReconnect: () => ws.close(CLOSE.tryAgain),
      dismiss: () => ws.close(CLOSE.gone),
    };
    const room = this.enter(noteId, projectId);
    ws.once('close', () => {
      this.leave(room, session);
      void inbox.last.then(() => this.release(room));
    });
    await room.join(session, message.since);
    if (ws.readyState !== ws.OPEN) {
      this.leave(room, session);
      return null;
    }
    this.greet(room, session);

    let messages = 0;
    const counting = setInterval(() => {
      messages = 0;
    }, PING_INTERVAL_MS);
    ws.once('close', () => clearInterval(counting));
    return (data: RawData, isBinary: boolean) => {
      // 切ると伝えたあとも、相手が閉じるまでは届く。
      if (ws.readyState !== ws.OPEN) return;
      if (isBinary) {
        const bytes = toBytes(data);
        // 画面は、返事を待ってから次を送る。溜め込んでくる相手は、画面ではない。
        if (bytes.length <= 4 || inbox.waiting >= MAX_WAITING_UPDATES) {
          return ws.close(CLOSE.badMessage);
        }
        const { id, body } = decodeUpdate(bytes);
        this.takeIn(visit, inbox, body.length, () => room.receive(session, id, body));
        return;
      }
      const next = ++messages > MAX_MESSAGES_PER_CHECK ? null : readMessage(data);
      if (next?.type === 'ping') session.send({ type: 'pong' });
      else if (next?.type === 'presence') {
        if (this.work.take(visit.userId, MOVE_WORK_MS) === 0) {
          this.move(room, session, next.cursor ?? null);
        }
      } else ws.close(CLOSE.badMessage);
    };
  }

  /** 届いた更新を、順番に保存する。 */
  private takeIn(visit: Visit, inbox: Inbox, bytes: number, save: () => Promise<void>): void {
    inbox.waiting++;
    const taken = inbox.last
      .then(async () => {
        if (await this.mayWrite(visit, bytes)) await save();
      })
      .catch((err: unknown) => {
        log.error({ err, noteId: visit.noteId }, '更新を受け取れませんでした');
        visit.ws.close(CLOSE.tryAgain);
      })
      .finally(() => {
        inbox.waiting--;
        this.receiving.delete(taken);
      });
    inbox.last = taken;
    this.receiving.add(taken);
  }

  /** 書いてよければtrue。書きすぎている人には、待ってもらう。断っても、画面は手元に控えていて、送り直す。 */
  private async mayWrite(visit: Visit, bytes: number): Promise<boolean> {
    const wait = this.work.waitFor(visit.userId);
    if (wait > HOLD_MAX_MS) {
      this.refuse(visit);
      return false;
    }
    if (wait > 0 && !(await staysOpen(visit.ws, wait))) return false;
    const { dailyBytes } = this.limits;
    let written = await this.writtenBy(visit.userId);
    // 日が変わっていれば、また書ける。断る前に、必ず読み直す。
    if (written.bytes + bytes > dailyBytes) {
      this.written.delete(visit.userId);
      written = await this.writtenBy(visit.userId);
    }
    if (written.bytes + bytes > dailyBytes) {
      this.refuse(visit);
      return false;
    }
    written.bytes += bytes;
    return true;
  }

  private async writtenBy(userId: string): Promise<Written> {
    const known = this.written.get(userId);
    if (known && Date.now() - known.checkedAt <= WRITTEN_TTL_MS) return known;
    const counted = await writtenToday(this.database.db, userId);
    // 2つの画面から同時に確かめたら、先に覚えたほうに、続けて足す。
    const other = this.written.get(userId);
    if (other && other !== known) return other;
    const uncounted = [...this.rooms.values()].reduce((sum, r) => sum + r.uncountedBy(userId), 0);
    const written = { bytes: counted + uncounted, checkedAt: Date.now() };
    this.written.set(userId, written);
    return written;
  }

  private deliver(visit: Visit, data: string | Uint8Array): void {
    const { ws, userId } = visit;
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      ws.terminate();
      return;
    }
    ws.send(data);
    this.traffic.spend(userId, data.length / 1024);
    if (this.traffic.waitFor(userId) > 0) this.refuse(visit);
  }

  private enter(noteId: string, projectId: string): Room {
    let room = this.rooms.get(noteId);
    if (!room) {
      room = new Room(this.database.db, noteId, projectId, {
        onWork: (userId, ms) => this.work.spend(userId, ms),
        beforeSharing: () => this.dismissUnreadable(noteId),
        // 履歴に残した分も入った、正しい量を読み直す。
        onCounted: (userIds) => {
          for (const userId of userIds) this.written.delete(userId);
        },
        shelf: this.shelf,
      });
      this.rooms.set(noteId, room);
      this.tell({ type: 'who', from: this.instanceId, noteId });
    }
    room.visitors++;
    return room;
  }

  private leave(room: Room, session: Session): void {
    if (!room.sessions.delete(session.id)) return;
    const { noteId } = room;
    this.forget(noteId, session.id);
    this.tell({ type: 'left', from: this.instanceId, noteId, sessionId: session.id });
  }

  /** 誰もいなくなった部屋を片付ける。片付けている間に、誰かが開き直したら残す。 */
  private release(room: Room): void {
    room.visitors--;
    if (room.visitors > 0 || this.stopping) return;
    void room.close().then(() => {
      if (room.visitors > 0 || this.rooms.get(room.noteId) !== room) return;
      this.rooms.delete(room.noteId);
      this.presences.delete(room.noteId);
    });
  }

  // ---- 今いる場所 ----

  private greet(room: Room, session: Session): void {
    for (const presence of this.presences.get(room.noteId)?.values() ?? []) {
      const { sessionId, user, cursor } = presence;
      session.send({ type: 'presence', sessionId, user, cursor });
    }
    this.move(room, session, null);
  }

  private move(room: Room, session: Session, cursor: unknown): void {
    if (JSON.stringify(cursor).length > MAX_CURSOR_CHARS) return;
    const presence = { sessionId: session.id, user: session.user, cursor };
    this.see(room.noteId, presence);
    this.tell({ type: 'presence', from: this.instanceId, noteId: room.noteId, ...presence });
  }

  private see(noteId: string, presence: Omit<Presence, 'seenAt'>): void {
    const people = this.presences.get(noteId) ?? new Map<string, Presence>();
    people.set(presence.sessionId, { ...presence, seenAt: Date.now() });
    this.presences.set(noteId, people);
    this.rooms.get(noteId)?.broadcast({ type: 'presence', ...presence }, presence.sessionId);
  }

  private forget(noteId: string, sessionId: string): void {
    if (!this.presences.get(noteId)?.delete(sessionId)) return;
    this.rooms.get(noteId)?.broadcast({ type: 'left', sessionId });
  }

  // ---- ほかのサーバーとの連絡 ----

  private tell(message: BusMessage): void {
    const told = publish(this.database.db, message)
      .catch((err: unknown) => log.warn({ err }, 'ほかのサーバーに知らせられませんでした'))
      .finally(() => this.telling.delete(told));
    this.telling.add(told);
  }

  private hear(message: BusMessage): void {
    if (message.type === 'access') {
      void this.recheck(({ projectId }) => projectId === null || projectId === message.projectId);
      return;
    }
    if (message.type === 'person') {
      void this.recheck(({ userId }) => userId === message.userId);
      return;
    }
    if (message.type === 'login') {
      void this.recheck(({ loginId }) => loginId === message.loginId);
      return;
    }
    if (message.type === 'everyone') {
      void this.recheck(() => true);
      return;
    }
    if (message.type === 'links') {
      void this.announceLinks(message.projectId, message.keys);
      return;
    }
    if ('from' in message && message.from === this.instanceId) return;
    if (message.type === 'note') {
      void this.rewriteLinks();
      void this.recheck(({ noteId }) => noteId === message.noteId);
    }
    const room = this.rooms.get(message.noteId);
    if (!room) return;
    switch (message.type) {
      case 'updates':
        void room.catchUp(message.seq);
        break;
      case 'note':
        room.broadcast({ type: 'note-changed' });
        break;
      case 'presence':
        this.see(message.noteId, {
          sessionId: message.sessionId,
          user: message.user as PresenceUser,
          cursor: message.cursor,
        });
        break;
      case 'left':
        this.forget(message.noteId, message.sessionId);
        break;
      case 'who':
        this.repeatPresences(room);
        break;
      case 'replies':
        room.broadcast({ type: 'replies-changed' });
        break;
    }
  }

  /** つながるノートが変わったことを、そのノートを開いている人にだけ伝える。 */
  private async announceLinks(projectId: string, keys: string[]): Promise<void> {
    const opened = [...this.rooms.values()].filter((room) => room.projectId === projectId);
    if (!opened.length) return;
    try {
      const rows = await this.database.db
        .select({ id: notes.id })
        .from(notes)
        .where(
          and(
            inArray(
              notes.id,
              opened.map((room) => room.noteId),
            ),
            inArray(notes.titleKey, keys),
          ),
        );
      for (const { id } of rows) this.rooms.get(id)?.broadcast({ type: 'related-changed' });
    } catch (err) {
      log.warn({ err }, '関連ノートが変わったことを伝えられませんでした');
    }
  }

  private repeatPresences(room: Room): void {
    const people = this.presences.get(room.noteId);
    for (const session of room.sessions.values()) {
      const cursor = people?.get(session.id)?.cursor ?? null;
      this.tell({
        type: 'presence',
        from: this.instanceId,
        noteId: room.noteId,
        sessionId: session.id,
        user: session.user,
        cursor,
      });
    }
  }

  /** 参加者でなくなった人、利用を止められた人、ログアウトした人、消えたノートを開いている人を、その場で切る。 */
  private async recheck(isAffected: (visit: Visit) => boolean): Promise<void> {
    const affected = [...this.visits].filter(isAffected);
    if (!affected.length) return;
    const { db } = this.database;
    const alive = findAlive(db, [...new Set(affected.map(({ loginId }) => loginId))]);
    const paused = isPaused(db, 'service');
    const rechecked = Promise.all(
      affected.map(async ({ userId, loginId, noteId, ws }) => {
        try {
          const [logins, isClosed, allowed] = await Promise.all([
            alive,
            paused,
            findOpenableNote(db, userId, noteId),
          ]);
          if (!logins.has(loginId)) ws.close(CLOSE.unauthenticated);
          else if (isClosed) ws.close(CLOSE.tryAgain);
          else if (!allowed) ws.close(CLOSE.gone);
        } catch (err) {
          log.error({ err, noteId }, '権限を確かめられないので、つなぎ直してもらいます');
          ws.close(CLOSE.tryAgain);
        }
      }),
    );
    this.rechecking.add(rechecked);
    await rechecked;
    this.rechecking.delete(rechecked);
  }

  /**
   * 本文を配る前に、もう読めない人を切る。連絡が途切れている間は、外したことを知らせてもらえないので、
   * 配るたびに確かめる。
   */
  private async dismissUnreadable(noteId: string): Promise<void> {
    if (!this.isHearing) await this.recheck((visit) => visit.noteId === noteId);
    if (this.rechecking.size) await Promise.all(this.rechecking);
  }

  /** 連絡が途切れていた間の、更新と権限の変更を拾う。権限を確かめ終えるまでは、更新を配らない。 */
  private checkMissed(): void {
    void this.recheck(() => true);
    this.isHearing = true;
    void this.catchUpAll();
  }

  private async catchUpAll(): Promise<void> {
    const opened = [...this.rooms.keys()];
    if (!opened.length) return;
    try {
      const rows = await this.database.db
        .select({ id: notes.id, lastSeq: notes.lastSeq })
        .from(notes)
        .where(inArray(notes.id, opened));
      for (const { id, lastSeq } of rows) {
        const room = this.rooms.get(id);
        if (!room || room.isUpTo(lastSeq)) continue;
        // 更新の知らせが届いていないなら、外したことの知らせも、届いていないかもしれない。
        void this.recheck(({ noteId }) => noteId === id);
        void room.catchUp(lastSeq);
      }
    } catch (err) {
      log.error({ err }, 'ほかのサーバーの更新を確かめられませんでした');
    }
  }

  // ---- 見回り ----

  private pingAll(): void {
    void this.catchUpAll();
    for (const ws of this.sockets.clients) {
      if (!this.alive.has(ws)) {
        ws.terminate();
        continue;
      }
      this.alive.delete(ws);
      ws.ping();
    }
    for (const room of this.rooms.values()) this.repeatPresences(room);
    const expired = Date.now() - PRESENCE_TTL_MS;
    for (const [noteId, people] of this.presences) {
      const own = this.rooms.get(noteId)?.sessions;
      for (const { sessionId, seenAt } of [...people.values()]) {
        if (seenAt < expired && !own?.has(sessionId)) this.forget(noteId, sessionId);
      }
    }
  }

  private async sweep(): Promise<void> {
    for (const [userId, { checkedAt }] of this.written) {
      if (Date.now() - checkedAt > WRITTEN_TTL_MS) this.written.delete(userId);
    }
    await this.catchingUp
      .run(new Date(Date.now() - SWEEP_INTERVAL_MS))
      .catch((err: unknown) => log.error({ err }, '反映の遅れを調べられませんでした'));
    await this.rewriteLinks();
  }

  /** 写しの作り方が変わった版に入れ替わったとき、前からあるノートの分を作り直す。 */
  private async rebuildSearch(): Promise<void> {
    const { db } = this.database;
    const failed = new Set<string>();
    try {
      while (!this.stopping) {
        const ids = await findUnsearchable(db, REBUILD_BATCH + failed.size);
        const next = ids.filter((id) => !failed.has(id));
        if (!next.length) return;
        for (const noteId of next) {
          if (this.stopping) return;
          await indexNote(db, noteId).catch((err: unknown) => {
            failed.add(noteId);
            log.error({ err, noteId }, '検索の写しを作り直せませんでした');
          });
        }
      }
    } catch (err) {
      log.error({ err }, '検索の写しを作り直す途中で止まりました');
    }
  }

  /** 改名したノートへのリンクの書き換えのうち、APIが残した分を終える。 */
  private async rewriteLinks(): Promise<void> {
    if (this.isRewriting) return;
    this.isRewriting = true;
    try {
      while (
        !this.stopping &&
        (await rewriteOldLinks(this.database.db, LINK_BATCH)) === LINK_BATCH
      );
    } catch (err) {
      log.error({ err }, 'リンクの書き換えを続けられませんでした');
    } finally {
      this.isRewriting = false;
    }
  }
}

/** この時間だけ待つ。待つ間に切れたら、すぐにfalse。 */
function staysOpen(ws: WebSocket, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (isOpen: boolean) => {
      clearTimeout(timer);
      ws.off('close', closed);
      resolve(isOpen);
    };
    const closed = () => finish(false);
    const timer = setTimeout(() => finish(ws.readyState === ws.OPEN), ms);
    ws.once('close', closed);
    if (ws.readyState === ws.CLOSED) closed();
  });
}

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data);
  return data instanceof ArrayBuffer ? new Uint8Array(data) : data;
}

function readMessage(data: RawData): ClientMessage | null {
  try {
    const result = clientMessageSchema.safeParse(JSON.parse(Buffer.from(toBytes(data)).toString()));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
