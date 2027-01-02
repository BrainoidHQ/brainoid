import {
  encodeFrame,
  MAX_NOTE_BYTES,
  type PresenceUser,
  type ServerMessage,
} from '@brainoid/contract';
import { InvalidUpdateError, type ServerDocument } from '@brainoid/document/server';
import type { Database } from '../db/client.ts';
import { addWork, timed, workingFor } from '../limits/work.ts';
import { log } from '../log.ts';
import { appendUpdate, loadDocument, updatesAfter } from '../notes/content.ts';
import { indexNote } from '../notes/indexing.ts';
import { Shelf } from './shelf.ts';

/** 1つの接続。1人が2つの画面で開けば、2つになる。 */
export interface Session {
  readonly id: string;
  readonly user: PresenceUser;
  send(message: ServerMessage): void;
  sendFrame(frame: Uint8Array): void;
  /** すぐにつなぎ直してもらう。画面は、返事のない更新を送り直す。 */
  askToReconnect(): void;
  /** もう開けない。 */
  dismiss(): void;
}

/** 書き終えてから、一覧やリンクに反映するまでの間。続けて書いていても、上限では反映する。 */
const INDEX_DELAY_MS = 2_000;
const INDEX_MAX_DELAY_MS = 15_000;
/** 足りない更新がこれより多ければ、1つずつではなく、まとめて送る。 */
const CATCH_UP_LIMIT = 500;
/** 開くときと、1つの更新を保存するときの、本文を読み書きするほかにかかる時間の目安。 */
const JOIN_WORK_MS = 20;
const SAVE_WORK_MS = 5;

export interface RoomOptions {
  /** この人のために働いた時間（ミリ秒）を受け取る。 */
  onWork?: (userId: string, ms: number) => void;
  /** 本文を配る前に待つ。もう読めない人を、先に切るため。 */
  beforeSharing?: () => Promise<void>;
  /** この人たちの書いた量を、データベースに数え終えた。 */
  onCounted?: (userIds: readonly string[]) => void;
  shelf?: Shelf;
}

/**
 * 開かれている1つのノート。
 *
 * 守る決まりは1つ。更新は、保存が済んでから、通し番号の順に配る。
 * 手元の本文は、更新が壊れていないかを確かめるための写しで、
 * 少しでも疑わしくなったら捨てて、データベースから作り直す。
 */
export class Room {
  readonly noteId: string;
  readonly projectId: string;
  readonly sessions = new Map<string, Session>();
  /** 開いている途中の人も含めた人数。0になるまで、部屋を片付けない。 */
  visitors = 0;
  private readonly db: Database;
  private readonly onWork: (userId: string, ms: number) => void;
  private readonly beforeSharing: () => Promise<void>;
  private readonly onCounted: (userIds: readonly string[]) => void;
  private readonly shelf: Shelf;
  private document: ServerDocument | null = null;
  /** 手元の本文の大きさ。測り直すまでは、足した更新の分だけ増える。 */
  private bytes = 0;
  private seq = 0;
  private work: Promise<void> = Promise.resolve();
  private indexTimer: NodeJS.Timeout | undefined;
  /** まだ反映していない分を、いつから、だれが書き始めたか。 */
  private unindexed: { since: number; userId: string } | null = null;
  /** 保存したが、まだ「1日に書いた量」に入っていない分。人ごとのバイト数。 */
  private uncounted = new Map<string, number>();

  constructor(
    db: Database,
    noteId: string,
    projectId: string,
    {
      onWork = () => {},
      beforeSharing = async () => {},
      onCounted = () => {},
      shelf = new Shelf(),
    }: RoomOptions = {},
  ) {
    this.db = db;
    this.noteId = noteId;
    this.projectId = projectId;
    this.onWork = onWork;
    this.beforeSharing = beforeSharing;
    this.onCounted = onCounted;
    this.shelf = shelf;
  }

  /** 部屋の仕事は、必ず1つずつ順に行う。だれかに頼まれた仕事なら、その人の分として数える。 */
  private enqueue(task: () => Promise<void>, userId?: string): Promise<void> {
    const paid = () => (userId ? workingFor((ms) => this.onWork(userId, ms), task) : task());
    const run = this.work.then(paid).catch((err: unknown) => {
      log.error({ err, noteId: this.noteId }, '同期の処理に失敗しました');
      this.reset();
      for (const session of this.sessions.values()) session.askToReconnect();
    });
    this.work = run;
    return run;
  }

  private async open(): Promise<ServerDocument> {
    if (this.document) {
      this.shelf.keep(this, this.bytes);
      return this.document;
    }
    const { document, seq } = await loadDocument(this.db, this.noteId);
    this.document = document;
    this.bytes = timed(() => document.encode().length);
    this.shelf.keep(this, this.bytes);
    // 作り直す間に進んだ分は、いる人にはまだ届いていない。
    if (this.sessions.size > 0) await this.distributeUpTo(document, seq);
    this.seq = seq;
    return document;
  }

  private reset(): void {
    this.document?.destroy();
    this.document = null;
    this.shelf.remove(this);
  }

  /** メモリを空けるために、本文を手放す。次に使うときに、読み直す。 */
  putDown(): void {
    void this.enqueue(async () => this.reset());
  }

  /** 足りない分を送ってから、配る相手に加える。その間に来た更新は、順番待ちになる。 */
  join(session: Session, since: number | null): Promise<void> {
    return this.enqueue(async () => {
      addWork(JOIN_WORK_MS);
      const document = await this.open().catch((error: unknown) => {
        session.askToReconnect();
        throw error;
      });
      const missing = await this.missingSince(since);
      await this.beforeSharing();
      if (missing) {
        for (const { seq, update } of missing)
          session.sendFrame(encodeFrame('update', seq, update));
      } else {
        const state = timed(() => document.encode());
        session.sendFrame(encodeFrame('state', this.seq, state));
      }
      this.sessions.set(session.id, session);
      session.send({ type: 'synced', seq: this.seq, sessionId: session.id });
    }, session.user.id);
  }

  private async missingSince(since: number | null) {
    if (since === null || since > this.seq || this.seq - since > CATCH_UP_LIMIT) return null;
    const missing = await updatesAfter(this.db, this.noteId, since);
    const upToHere = missing.filter((row) => row.seq <= this.seq);
    // 古い更新は、30日たつと消える。抜けがあったら、まとめて送り直す。
    return upToHere.length === this.seq - since ? upToHere : null;
  }

  /** 画面からの更新。保存してから返事をし、ほかの人へ配る。 */
  receive(session: Session, id: number, update: Uint8Array<ArrayBuffer>): Promise<void> {
    return this.enqueue(async () => {
      addWork(SAVE_WORK_MS);
      const document = await this.open();
      const refuse = (reason: 'broken' | 'too_large') => {
        this.reset();
        session.send({ type: 'rejected', id, reason });
      };
      let added: Uint8Array<ArrayBuffer> | null;
      try {
        added = timed(() => document.apply(update));
      } catch (error) {
        if (!(error instanceof InvalidUpdateError)) throw error;
        log.warn({ err: error, noteId: this.noteId }, '壊れた更新を拒否しました');
        refuse('broken');
        return;
      }
      if (!added) {
        // 返事が届かずに送り直された、保存済みの更新。
        session.send({ type: 'saved', id, seq: this.seq });
        return;
      }

      const bytes = this.bytesWith(document, added);
      // 大きすぎるノートでも、減らす書き換えは受け取る。
      if (bytes > MAX_NOTE_BYTES && bytes > this.bytes) {
        refuse('too_large');
        return;
      }
      this.measure(bytes);

      const seq = await appendUpdate(this.db, this.noteId, added, session.user.id);
      if (seq === null) {
        // 保存しなかった分を、手元の本文から取り除く。ノートが消えたときは、ほかの人にも知らせが届く。
        this.reset();
        session.dismiss();
        return;
      }
      // ほかのサーバーが先に保存した更新があれば、番号の順になるように、先に配る。
      if (seq > this.seq + 1) await this.distributeUpTo(document, seq - 1);
      await this.beforeSharing();
      this.seq = seq;
      const frame = encodeFrame('update', seq, added);
      for (const other of this.sessions.values()) {
        if (other !== session) other.sendFrame(frame);
      }
      session.send({ type: 'saved', id, seq });
      const { id: userId } = session.user;
      this.uncounted.set(userId, (this.uncounted.get(userId) ?? 0) + added.length);
      this.scheduleIndex(userId);
    }, session.user.id);
  }

  /** 本文が大きくなったら、置き場の数え直しもする。しないと、開いたときの大きさのまま、いくつも載り続ける。 */
  private measure(bytes: number): void {
    this.bytes = bytes;
    this.shelf.keep(this, bytes);
  }

  /** 更新を足したあとの大きさ。消した分は減るので、上限に近いときは、測り直す。 */
  private bytesWith(document: ServerDocument, added: Uint8Array): number {
    const atMost = this.bytes + added.length;
    return atMost > MAX_NOTE_BYTES ? timed(() => document.encode().length) : atMost;
  }

  /** この番号までの更新を、もう配り終えたか。 */
  isUpTo(seq: number): boolean {
    return seq <= this.seq;
  }

  /** ほかのサーバーが保存した更新を取り込んで配る。 */
  catchUp(knownSeq: number): Promise<void> {
    if (this.isUpTo(knownSeq)) return Promise.resolve();
    return this.enqueue(async () => {
      if (knownSeq > this.seq) await this.distributeUpTo(await this.open(), knownSeq);
    });
  }

  private async distributeUpTo(document: ServerDocument, last: number): Promise<void> {
    while (this.seq < last) {
      const rows = await updatesAfter(this.db, this.noteId, this.seq);
      if (rows.length === 0) return;
      await this.beforeSharing();
      for (const { seq, update } of rows) {
        if (seq > last) return;
        document.apply(update);
        this.measure(this.bytes + update.length);
        this.seq = seq;
        const frame = encodeFrame('update', seq, update);
        for (const session of this.sessions.values()) session.sendFrame(frame);
      }
    }
  }

  private scheduleIndex(userId: string): void {
    const now = Date.now();
    this.unindexed ??= { since: now, userId };
    const wait = Math.min(INDEX_DELAY_MS, this.unindexed.since + INDEX_MAX_DELAY_MS - now);
    clearTimeout(this.indexTimer);
    this.indexTimer = setTimeout(() => void this.index(), Math.max(0, wait));
  }

  /** 本文から、一覧、リンク、履歴を作り直す。失敗しても本文は無事で、見回りが拾う。 */
  async index(): Promise<void> {
    clearTimeout(this.indexTimer);
    if (!this.unindexed) return;
    const { userId } = this.unindexed;
    this.unindexed = null;
    const counting = [...this.uncounted];
    await workingFor(
      (ms) => this.onWork(userId, ms),
      () => indexNote(this.db, this.noteId),
    ).catch((err: unknown) =>
      log.error({ err, noteId: this.noteId }, '一覧やリンクに反映できませんでした'),
    );
    for (const [writer, bytes] of counting) {
      const left = (this.uncounted.get(writer) ?? 0) - bytes;
      if (left > 0) this.uncounted.set(writer, left);
      else this.uncounted.delete(writer);
    }
    this.onCounted(counting.map(([writer]) => writer));
  }

  /** この人が書いて、まだ「1日に書いた量」に入っていない分。 */
  uncountedBy(userId: string): number {
    return this.uncounted.get(userId) ?? 0;
  }

  /** 残っている仕事を終えてから、手元の本文を手放す。 */
  async close(): Promise<void> {
    await this.work;
    await this.index();
    if (this.visitors === 0) this.reset();
  }

  broadcast(message: ServerMessage, except?: string): void {
    for (const session of this.sessions.values()) {
      if (session.id !== except) session.send(message);
    }
  }
}
