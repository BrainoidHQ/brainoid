import { connect as connectTcp, createServer, type Server, type Socket } from 'node:net';
import {
  type ConnectionNote,
  type ConnectionState,
  type ConnectionStatus,
  NoteConnection,
  type Peer,
  type UnsentStore,
} from '@brainoid/notes-document';
import type { Bytes } from '@brainoid/notes-document/server';
import { SyncServer } from '@brainoid/notes-sync';
import { type DatabaseHandle, openDatabase } from '@brainoid/shared-server';
import { Client } from '../../notes/document/test/client.ts';
import type { SyncOptions } from '../../notes/sync/src/server.ts';
import { alice, DATABASE_URL, logIn, NO_LIMITS, type Person, signToken } from './setup.ts';

/** 1台の同期サーバーと、その手前の回線。サーバーを入れ替えても、回線を切っても、URLは変わらない。 */
export class Line {
  private server: SyncServer | null = null;
  private database: DatabaseHandle | null = null;
  private target = 0;
  private readonly sockets = new Set<Socket>();
  private readonly tcp: Server;
  private readonly options: Partial<SyncOptions>;
  /** falseの間は、つなぎに来ても切る。 */
  up = true;

  constructor(options: Partial<SyncOptions> = {}) {
    this.options = options;
    this.tcp = createServer((near) => {
      if (!this.up || !this.target) {
        near.destroy();
        return;
      }
      const far = connectTcp(this.target, '127.0.0.1');
      for (const socket of [near, far]) {
        this.sockets.add(socket);
        socket.on('error', () => {});
        socket.on('close', () => {
          this.sockets.delete(socket);
          near.destroy();
          far.destroy();
        });
      }
      near.pipe(far);
      far.pipe(near);
    });
  }

  async start(): Promise<void> {
    if (!this.tcp.listening) {
      await new Promise<void>((resolve) => this.tcp.listen(0, '127.0.0.1', resolve));
    }
    this.database = await openDatabase({ DATABASE_URL, DB_POOL_MAX: 4 });
    const { database } = this;
    this.server = new SyncServer({
      database,
      admit: logIn,
      version: 'test',
      policy: { ADMIN_EMAILS: [alice.email] },
      limits: NO_LIMITS,
      ...this.options,
    });
    this.target = await this.server.start(0);
  }

  async stop(): Promise<void> {
    this.target = 0;
    await this.server?.stop();
    await this.database?.close();
    this.server = null;
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  /** 電波が切れたときのように、何も告げずに切る。 */
  cut(): void {
    for (const socket of this.sockets) socket.destroy();
  }

  async close(): Promise<void> {
    await this.stop();
    this.cut();
    this.tcp.close();
  }

  get url(): string {
    const address = this.tcp.address();
    if (typeof address !== 'object' || !address) throw new Error('まだ始まっていません');
    return `ws://127.0.0.1:${address.port}/sync`;
  }
}

/** ブラウザの中の控えの代わり。画面を閉じても残る。 */
export class MemoryStore implements UnsentStore {
  readonly items = new Map<number, Bytes>();
  private next = 1;

  async load() {
    return [...this.items].map(([key, update]) => ({ key, update }));
  }
  async add(update: Bytes) {
    this.items.set(this.next, update);
    return this.next++;
  }
  async remove(keys: readonly number[]) {
    for (const key of keys) this.items.delete(key);
  }
}

/** 画面のない、1人分の編集画面。本物と同じ同期の仕組みでつなぐ。 */
export class Writer extends Client {
  readonly connection: NoteConnection;
  readonly store: MemoryStore;
  status: ConnectionStatus = { state: 'connecting', unsaved: false };
  peers: readonly Peer[] = [];
  ready = false;
  /** 開き直せば、新しい画面になるか。 */
  isReplaced = true;
  noteChanges = 0;
  relatedChanges = 0;
  replyChanges = 0;

  constructor(line: Line, note: ConnectionNote, who: Person, store = new MemoryStore()) {
    super();
    this.store = store;
    this.connection = new NoteConnection({
      url: line.url,
      note,
      doc: this.doc,
      store,
      getToken: () => signToken(who),
      isReplaced: async () => this.isReplaced,
      onReady: () => {
        this.markSynced();
        this.ready = true;
      },
      onStatus: (status) => {
        this.status = status;
      },
      onPeers: (peers) => {
        this.peers = peers;
      },
      onNoteChanged: () => this.noteChanges++,
      onRelatedChanged: () => this.relatedChanges++,
      onRepliesChanged: () => this.replyChanges++,
    });
  }

  reaches(state: ConnectionState): Promise<void> {
    return until(() => this.status.state === state, `状態が${state}になる`);
  }

  opened(): Promise<void> {
    return until(() => this.ready && this.status.state === 'online', '開く');
  }

  saved(): Promise<void> {
    return until(() => this.status.state === 'online' && !this.status.unsaved, '保存し終える');
  }
}

export async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  limit = 20_000,
): Promise<void> {
  const deadline = Date.now() + limit;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`待っても、こうなりません: ${what}`);
    await sleep(10);
  }
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
