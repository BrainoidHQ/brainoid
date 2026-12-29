import { encodeFrame, type PresenceUser, type ServerMessage } from '@brainoid/contract';
import { InvalidUpdateError, type ServerDocument } from '@brainoid/document/server';
import type { Database } from '../db/client.ts';
import { log } from '../log.ts';
import { appendUpdate, loadDocument, updatesAfter } from '../pages/content.ts';
import { indexPage } from '../pages/indexing.ts';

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

/**
 * 開かれている1ページ。
 *
 * 守る決まりは1つ。更新は、保存が済んでから、通し番号の順に配る。
 * 手元の本文は、更新が壊れていないかを確かめるための写しで、
 * 少しでも疑わしくなったら捨てて、データベースから作り直す。
 */
export class Room {
  readonly pageId: string;
  readonly projectId: string;
  readonly sessions = new Map<string, Session>();
  /** 開いている途中の人も含めた人数。0になるまで、部屋を片付けない。 */
  visitors = 0;
  private readonly db: Database;
  private document: ServerDocument | null = null;
  private seq = 0;
  private work: Promise<void> = Promise.resolve();
  private indexTimer: NodeJS.Timeout | undefined;
  private unindexedSince: number | null = null;

  constructor(db: Database, pageId: string, projectId: string) {
    this.db = db;
    this.pageId = pageId;
    this.projectId = projectId;
  }

  /** 部屋の仕事は、必ず1つずつ順に行う。 */
  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.work.then(task).catch((err: unknown) => {
      log.error({ err, pageId: this.pageId }, '同期の処理に失敗しました');
      this.reset();
      for (const session of this.sessions.values()) session.askToReconnect();
    });
    this.work = run;
    return run;
  }

  private async open(): Promise<ServerDocument> {
    if (this.document) return this.document;
    const { document, seq } = await loadDocument(this.db, this.pageId);
    this.document = document;
    // 作り直す間に進んだ分は、いる人にはまだ届いていない。
    if (this.sessions.size > 0) await this.distributeUpTo(document, seq);
    this.seq = seq;
    return document;
  }

  private reset(): void {
    this.document?.destroy();
    this.document = null;
  }

  /** 足りない分を送ってから、配る相手に加える。その間に来た更新は、順番待ちになる。 */
  join(session: Session, since: number | null): Promise<void> {
    return this.enqueue(async () => {
      const document = await this.open().catch((error: unknown) => {
        session.askToReconnect();
        throw error;
      });
      const missing = await this.missingSince(since);
      if (missing) {
        for (const { seq, update } of missing)
          session.sendFrame(encodeFrame('update', seq, update));
      } else {
        session.sendFrame(encodeFrame('state', this.seq, document.encode()));
      }
      this.sessions.set(session.id, session);
      session.send({ type: 'synced', seq: this.seq, sessionId: session.id });
    });
  }

  private async missingSince(since: number | null) {
    if (since === null || since > this.seq || this.seq - since > CATCH_UP_LIMIT) return null;
    const missing = await updatesAfter(this.db, this.pageId, since);
    const upToHere = missing.filter((row) => row.seq <= this.seq);
    // 古い更新は、30日たつと消える。抜けがあったら、まとめて送り直す。
    return upToHere.length === this.seq - since ? upToHere : null;
  }

  /** 画面からの更新。保存してから返事をし、ほかの人へ配る。 */
  receive(session: Session, id: number, update: Uint8Array<ArrayBuffer>): Promise<void> {
    return this.enqueue(async () => {
      const document = await this.open();
      let added: Uint8Array<ArrayBuffer> | null;
      try {
        added = document.apply(update);
      } catch (error) {
        if (!(error instanceof InvalidUpdateError)) throw error;
        log.warn({ err: error, pageId: this.pageId }, '壊れた更新を断りました');
        this.reset();
        session.send({ type: 'rejected', id });
        return;
      }
      if (!added) {
        // 返事が届かずに送り直された、保存済みの更新。
        session.send({ type: 'saved', id, seq: this.seq });
        return;
      }

      const seq = await appendUpdate(this.db, this.pageId, added, session.user.id);
      if (seq === null) {
        // 保存しなかった分を、手元の本文から取り除く。ページが消えたときは、ほかの人にも知らせが届く。
        this.reset();
        session.dismiss();
        return;
      }
      // ほかのサーバーが先に保存した更新があれば、番号の順になるように、先に配る。
      if (seq > this.seq + 1) await this.distributeUpTo(document, seq - 1);
      this.seq = seq;
      const frame = encodeFrame('update', seq, added);
      for (const other of this.sessions.values()) {
        if (other !== session) other.sendFrame(frame);
      }
      session.send({ type: 'saved', id, seq });
      this.scheduleIndex();
    });
  }

  /** ほかのサーバーが保存した更新を取り込んで配る。 */
  catchUp(knownSeq: number): Promise<void> {
    if (knownSeq <= this.seq) return Promise.resolve();
    return this.enqueue(async () => {
      if (knownSeq > this.seq) await this.distributeUpTo(await this.open(), knownSeq);
    });
  }

  private async distributeUpTo(document: ServerDocument, last: number): Promise<void> {
    while (this.seq < last) {
      const rows = await updatesAfter(this.db, this.pageId, this.seq);
      if (rows.length === 0) return;
      for (const { seq, update } of rows) {
        if (seq > last) return;
        document.apply(update);
        this.seq = seq;
        const frame = encodeFrame('update', seq, update);
        for (const session of this.sessions.values()) session.sendFrame(frame);
      }
    }
  }

  private scheduleIndex(): void {
    const now = Date.now();
    this.unindexedSince ??= now;
    const wait = Math.min(INDEX_DELAY_MS, this.unindexedSince + INDEX_MAX_DELAY_MS - now);
    clearTimeout(this.indexTimer);
    this.indexTimer = setTimeout(() => void this.index(), Math.max(0, wait));
  }

  /** 本文から、一覧、リンク、履歴を作り直す。失敗しても本文は無事で、見回りが拾う。 */
  async index(): Promise<void> {
    clearTimeout(this.indexTimer);
    if (this.unindexedSince === null) return;
    this.unindexedSince = null;
    await indexPage(this.db, this.pageId).catch((err: unknown) =>
      log.error({ err, pageId: this.pageId }, '一覧やリンクに反映できませんでした'),
    );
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
