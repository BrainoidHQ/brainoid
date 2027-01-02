import {
  CLOSE,
  type ClientMessage,
  DOCUMENT_FORMAT,
  decodeFrame,
  encodeUpdate,
  MAX_UPDATE_BYTES,
  type PresenceUser,
  type ServerMessage,
} from '@brainoid/notes-contract';
import * as Y from '@y/y';

/** 画面で開いている本文を、同期サーバーと合わせ続ける。 */

type Bytes = Uint8Array<ArrayBuffer>;

/** まだサーバーに保存されていない更新の、手元の控え。画面を閉じても残る場所に置く。 */
export interface UnsentStore {
  load(): Promise<{ key: number; update: Bytes }[]>;
  add(update: Bytes): Promise<number>;
  remove(keys: readonly number[]): Promise<void>;
}

export type ConnectionState =
  | 'connecting'
  /** つながっていて、書いた分はすぐに保存される。 */
  | 'online'
  /** 切れている。書いた分は手元に控え、つながったら送る。 */
  | 'offline'
  /** 短い間に多く書きすぎた。書いた分は手元に控え、しばらく待ってから送る。 */
  | 'limited'
  /** ノートが消えたか、参加者でなくなった。 */
  | 'gone'
  /** 画面が古い。書いた分は手元に控え、開き直してから送る。 */
  | 'outdated'
  | 'signed-out'
  /** 書いた内容をサーバーが受け取れない。画面の内容を控えてから、開き直してもらう。 */
  | 'rejected'
  /** 最後に書いた分を入れると、ノートが大きくなりすぎる。 */
  | 'too-large';

export interface ConnectionStatus {
  state: ConnectionState;
  /** サーバーに保存し終えていない分があるか。 */
  unsaved: boolean;
}

export interface Peer {
  sessionId: string;
  user: PresenceUser;
  cursor: unknown;
}

/** つなぐ相手。まだないノートなら、最初の1文字を書いたときに作る。作れない相手ならnull。 */
export type ConnectionNote = { id: string } | { create(): Promise<string | null> };

export interface ConnectionOptions {
  url: string;
  note: ConnectionNote;
  doc: Y.Doc;
  store: UnsentStore;
  /** ログインしていなければnull。通信の失敗なら例外にする。 */
  getToken(forceRefresh: boolean): Promise<string | null>;
  /** 開き直すと、いまより新しい画面になるか。確かめられなければ例外にする。 */
  isReplaced(): Promise<boolean>;
  /** サーバーの本文が、初めて手元に揃った。ここから書き始めてよい。 */
  onReady?(): void;
  onStatus?(status: ConnectionStatus): void;
  onPeers?(peers: readonly Peer[]): void;
  /** タイトルなど、本文以外が変わった。 */
  onNoteChanged?(): void;
  /** このノートにつながるノートが変わった。 */
  onRelatedChanged?(): void;
  /** AIの返事の状態が変わった。 */
  onRepliesChanged?(): void;
}

const SEND_INTERVAL_MS = 100;
const CURSOR_INTERVAL_MS = 100;
const PING_INTERVAL_MS = 25_000;
const SILENCE_LIMIT_MS = 35_000;
const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 15_000;
const LIMITED_WAIT_MS = 60_000;

interface Unsent {
  update: Bytes;
  key: Promise<number | null>;
}

export class NoteConnection {
  private readonly options: ConnectionOptions;
  private noteId: string | null;
  private socket: WebSocket | null = null;
  private creating = false;
  private status: ConnectionStatus = { state: 'connecting', unsaved: false };
  /** サーバーの、この番号までの更新を取り込んだ。 */
  private seq: number | null = null;
  private ready = false;
  private preparing = false;
  /** 空のノートを開いたときに用意される、最初の1行。開いただけでは送らず、書いたときに一緒に送る。 */
  private blank: Bytes | null = null;
  private synced = false;
  private queue: Unsent[] = [];
  private inFlight: { id: number; items: Unsent[] } | null = null;
  private nextId = 1;
  private lastSentAt = 0;
  private sendTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private lastHeardAt = 0;
  private failures = 0;
  private refreshToken = false;
  private paused = false;
  /** 画面は閉じた。送り終えたら切る。 */
  private leaving = false;
  private ended = false;
  private readonly peers = new Map<string, Peer>();
  private cursor: unknown = null;
  private cursorTimer: ReturnType<typeof setTimeout> | undefined;
  /** 保存し終えるのを待っている人。 */
  private savers: ((noteId: string | null) => void)[] = [];
  private finish: () => void = () => {};
  /** 送るものがなくなり、接続も片付いた。 */
  readonly done = new Promise<void>((resolve) => {
    this.finish = resolve;
  });

  constructor(options: ConnectionOptions) {
    this.options = options;
    this.noteId = 'id' in options.note ? options.note.id : null;
    options.doc.on('update', this.onDocUpdate);
    if (this.noteId) void this.connect();
    else void this.startEmpty();
  }

  /** まだないノートは、つながずに、空の本文から書き始める。 */
  private async startEmpty(): Promise<void> {
    await this.makeReady();
    if (this.ended) return;
    this.report('online');
    if (this.queue.length) void this.connect();
    else this.disconnectIfIdle();
  }

  // ---- 画面から呼ぶもの ----

  /** いま選んでいる場所を、ほかの人に知らせる。 */
  setCursor(cursor: unknown): void {
    if (JSON.stringify(cursor) === JSON.stringify(this.cursor)) return;
    this.cursor = cursor;
    this.cursorTimer ??= setTimeout(() => {
      this.cursorTimer = undefined;
      if (this.synced) this.sendMessage({ type: 'presence', cursor: this.cursor });
    }, CURSOR_INTERVAL_MS);
  }

  /**
   * ここまでに書いた分が保存されたら、ノートの番号を返す。書いたことをサーバーに読ませる前に待つ。
   * 切れている間は、つながるまで待つ。もう保存できないならnull。
   */
  whenSaved(): Promise<string | null> {
    return new Promise((resolve) => {
      this.savers.push(resolve);
      this.answerSavers();
    });
  }

  private answerSavers(): void {
    const { state, unsaved } = this.status;
    const isSaved = state === 'online' && !unsaved && this.noteId !== null;
    if (!isSaved && !this.ended) return;
    for (const resolve of this.savers.splice(0)) resolve(isSaved ? this.noteId : null);
  }

  /** 電波が戻ったときなど、待たずにつなぎ直す。 */
  retryNow(): void {
    // 作る前のノートは、書き始めるまでつなぐ必要がない。
    if (this.ended || this.paused || !(this.noteId || this.queue.length)) return;
    void this.connect();
  }

  /** 見えていない間は切っておく。送る分が残っていれば、送り終えてから切る。 */
  pause(): void {
    this.paused = true;
    this.disconnectIfIdle();
  }

  resume(): void {
    this.paused = false;
    this.retryNow();
  }

  /** 画面を閉じる。まだ送っていない分は、裏で送り終える。 */
  leave(): void {
    this.leaving = true;
    this.cursor = null;
    this.disconnectIfIdle();
  }

  // ---- 手元の編集 ----

  private readonly onDocUpdate = (update: Bytes, origin: unknown): void => {
    if (origin === this) return;
    if (this.preparing) {
      this.blank = update;
      return;
    }
    const added = this.blank ? merge([this.blank, update]) : update;
    this.blank = null;
    this.queue.push({ update: added, key: this.keep(added) });
    this.report();
    if (!this.noteId && this.ready && this.status.state === 'online') void this.connect();
    this.scheduleSend();
  };

  /** 控えられない環境（容量不足など）でも、書くことと送ることは続ける。 */
  private keep(update: Bytes): Promise<number | null> {
    return this.options.store.add(update).catch(() => null);
  }

  private async discard(items: readonly Unsent[]): Promise<void> {
    const keys = (await Promise.all(items.map((item) => item.key))).filter((key) => key !== null);
    if (keys.length) await this.options.store.remove(keys).catch(() => {});
  }

  private scheduleSend(): void {
    if (this.sendTimer || !this.synced || this.inFlight || !this.queue.length) return;
    const wait = Math.max(0, this.lastSentAt + SEND_INTERVAL_MS - Date.now());
    this.sendTimer = setTimeout(() => {
      this.sendTimer = undefined;
      this.sendNext();
    }, wait);
  }

  /** 溜まった分を1つにまとめて送る。返事が来るまで、次は送らない。 */
  private sendNext(): void {
    // 閉じかけの接続には送れない。閉じ終えると、つなぎ直してから送る。
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    if (!this.synced || this.inFlight || !this.queue.length) return;
    let size = 0;
    let count = 0;
    for (const { update } of this.queue) {
      size += update.length;
      if (count > 0 && size > MAX_UPDATE_BYTES) break;
      count++;
    }
    const items = this.queue.splice(0, count);
    const update = merge(items.map((item) => item.update));
    if (update.length > MAX_UPDATE_BYTES) {
      this.reject(items, 'too-large');
      return;
    }
    const id = this.nextId++;
    this.inFlight = { id, items };
    this.lastSentAt = Date.now();
    this.socket.send(encodeUpdate(id, update));
  }

  // ---- 接続 ----

  private async connect(): Promise<void> {
    if (this.socket || this.creating) return;
    clearTimeout(this.retryTimer);
    const noteId = this.noteId ?? (await this.createNote());
    if (!noteId || this.ended) return;

    const socket = new WebSocket(this.options.url);
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    const opened = new Promise<void>((resolve) => {
      socket.addEventListener('open', () => resolve(), { once: true });
    });
    socket.addEventListener('message', (event) => {
      if (this.socket === socket) this.receive(event.data as string | ArrayBuffer);
    });
    socket.addEventListener('close', (event) => {
      if (this.socket === socket) this.disconnected(event.code);
    });
    this.lastHeardAt = Date.now();
    this.pingTimer = setInterval(() => this.checkAlive(), PING_INTERVAL_MS);
    try {
      const [token] = await Promise.all([this.options.getToken(this.refreshToken), opened]);
      if (this.socket !== socket) return;
      if (token)
        this.sendMessage({ type: 'open', token, noteId, format: DOCUMENT_FORMAT, since: this.seq });
      else this.end('signed-out');
    } catch {
      this.drop(socket);
    }
  }

  private async createNote(): Promise<string | null> {
    const { note } = this.options;
    if ('id' in note) return note.id;
    this.creating = true;
    try {
      this.noteId = await note.create();
      if (!this.noteId) this.end('gone');
    } catch (error) {
      this.retryLater(isLimited(error));
    } finally {
      this.creating = false;
    }
    return this.noteId;
  }

  private sendMessage(message: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private checkAlive(): void {
    if (Date.now() - this.lastHeardAt > SILENCE_LIMIT_MS && this.socket) this.drop(this.socket);
    else this.sendMessage({ type: 'ping' });
  }

  /** 相手の返事を待たずに切る。電波が切れていると、閉じる合図も届かない。 */
  private drop(socket: WebSocket): void {
    if (this.socket !== socket) return;
    this.disconnected(1006);
    socket.close();
  }

  private disconnected(code: number): void {
    this.socket = null;
    this.synced = false;
    clearInterval(this.pingTimer);
    // 返事のなかった分は、もう一度送る。保存済みだったとしても、2重にはならない。
    if (this.inFlight) this.queue.unshift(...this.inFlight.items);
    this.inFlight = null;
    this.peers.clear();
    this.options.onPeers?.([]);
    if (this.ended) return;

    if (code === CLOSE.gone) {
      this.end('gone');
      return;
    }
    if (code === CLOSE.outdated) {
      void this.waitForNewScreen();
      return;
    }
    if (code === CLOSE.unauthenticated) {
      if (this.refreshToken) {
        this.end('signed-out');
        return;
      }
      this.refreshToken = true;
    }
    if (this.leaving && !this.queue.length) {
      this.end();
      return;
    }
    if (this.paused && !this.queue.length) this.report('offline');
    else this.retryLater(code === CLOSE.limited);
  }

  /**
   * この画面では、もうつなげない。同期サーバーのほうが先に入れ替わるので、
   * 開き直せば新しい画面になるとわかるまでは、切れているときと同じに扱う。
   */
  private async waitForNewScreen(): Promise<void> {
    const isReplaced = await this.options.isReplaced().catch(() => false);
    if (this.ended) return;
    if (isReplaced) this.end('outdated');
    else this.retryLater(false);
  }

  private retryLater(limited: boolean): void {
    this.report(limited ? 'limited' : 'offline');
    // サーバーが入れ替わったときに、全員が同時に押しかけないように、ばらす。
    const usual = Math.min(RETRY_MIN_MS * 2 ** this.failures++, RETRY_MAX_MS);
    const wait = limited ? LIMITED_WAIT_MS : usual;
    this.retryTimer = setTimeout(() => void this.connect(), wait * (0.5 + Math.random() / 2));
  }

  private disconnectIfIdle(): void {
    if (!(this.paused || this.leaving) || this.ended || this.queue.length || this.inFlight) return;
    if (this.leaving) this.end();
    else if (this.socket) this.drop(this.socket);
  }

  private end(state?: ConnectionState): void {
    this.ended = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.sendTimer);
    clearTimeout(this.cursorTimer);
    this.options.doc.off('update', this.onDocUpdate);
    if (this.socket) this.drop(this.socket);
    if (state) this.report(state);
    this.answerSavers();
    this.finish();
  }

  // ---- サーバーから ----

  private receive(data: string | ArrayBuffer): void {
    this.lastHeardAt = Date.now();
    if (typeof data !== 'string') {
      const { seq, body } = decodeFrame(new Uint8Array(data));
      Y.applyUpdate(this.options.doc, body, this);
      this.seq = seq;
      return;
    }
    const message = JSON.parse(data) as ServerMessage;
    switch (message.type) {
      case 'synced':
        void this.start(message.seq);
        break;
      case 'saved':
        this.saved(message.id);
        break;
      case 'rejected':
        if (this.inFlight?.id === message.id) {
          this.reject(
            this.inFlight.items,
            message.reason === 'too_large' ? 'too-large' : 'rejected',
          );
        }
        break;
      case 'presence':
        this.peers.set(message.sessionId, message);
        this.options.onPeers?.([...this.peers.values()]);
        break;
      case 'left':
        this.peers.delete(message.sessionId);
        this.options.onPeers?.([...this.peers.values()]);
        break;
      case 'note-changed':
        this.options.onNoteChanged?.();
        break;
      case 'related-changed':
        this.options.onRelatedChanged?.();
        break;
      case 'replies-changed':
        this.options.onRepliesChanged?.();
        break;
    }
  }

  private async start(seq: number): Promise<void> {
    const socket = this.socket;
    this.seq = seq;
    if (!this.ready) await this.makeReady();
    if (this.ended || this.socket !== socket) return;
    this.synced = true;
    this.failures = 0;
    this.refreshToken = false;
    this.report('online');
    if (this.cursor !== null) this.sendMessage({ type: 'presence', cursor: this.cursor });
    this.scheduleSend();
    this.disconnectIfIdle();
  }

  /** 前に送り切れなかった分を、サーバーの本文が揃ってから重ねる。 */
  private async makeReady(): Promise<void> {
    const left = await this.options.store.load().catch(() => []);
    if (this.ended) return;
    for (const { key, update } of left) {
      Y.applyUpdate(this.options.doc, update, this);
      this.queue.push({ update, key: Promise.resolve(key) });
    }
    this.ready = true;
    this.preparing = true;
    this.options.onReady?.();
    this.preparing = false;
  }

  private saved(id: number): void {
    if (this.inFlight?.id !== id) return;
    void this.discard(this.inFlight.items);
    this.inFlight = null;
    this.report();
    this.scheduleSend();
    this.disconnectIfIdle();
  }

  private reject(items: readonly Unsent[], state: 'rejected' | 'too-large'): void {
    // 残しておくと、開くたびに断られて、このノートをずっと書けなくなる。
    void this.discard([...items, ...this.queue]);
    this.queue = [];
    this.inFlight = null;
    this.end(state);
  }

  private report(state: ConnectionState = this.status.state): void {
    const unsaved = this.queue.length > 0 || this.inFlight !== null;
    if (state === this.status.state && unsaved === this.status.unsaved) return;
    this.status = { state, unsaved };
    this.options.onStatus?.(this.status);
    this.answerSavers();
  }
}

/** まだないノートを作るのを、APIに断られたとき。 */
const isLimited = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'too_many_requests';

const merge = (updates: readonly Bytes[]): Bytes =>
  updates.length === 1 ? (updates[0] as Bytes) : (Y.mergeUpdates([...updates]) as Bytes);
