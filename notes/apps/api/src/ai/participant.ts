import { AI_NAME, type PresenceUser } from '@brainoid/contract';
import type { ReferenceTarget } from '@brainoid/document';
import { ReplyWriter } from '@brainoid/document/reply-writer';
import { type Bytes, ServerDocument } from '@brainoid/document/server';
import { type BusMessage, publish } from '../bus.ts';
import type { Database } from '../db/client.ts';
import { pageNotFound } from '../http/errors.ts';
import { appendUpdate, loadDocument, updatesAfter } from '../pages/content.ts';

interface ParticipantRun {
  id: string;
  pageId: string;
  /** エージェントとして加わるなら、そのページ。 */
  agent: { id: string; title: string } | null;
  /** 当てはまる行き先のリンクは、文字だけにして書く。 */
  isUnwanted?: (target: ReferenceTarget) => boolean;
}

/**
 * ページに加わったAI。人の画面と同じ決まりで本文を読み書きする。
 * 保存してから配るのも、通し番号の順に受け取るのも、人が書いたときと同じ道を通る。
 */
export class PageParticipant {
  readonly writer: ReplyWriter;
  private readonly db: Database;
  private readonly pageId: string;
  private readonly runId: string;
  private readonly user: PresenceUser;
  private readonly checker: ServerDocument;
  private seq: number;

  private constructor(db: Database, run: ParticipantRun, state: Bytes, seq: number) {
    const { id: runId, pageId, agent, isUnwanted } = run;
    this.db = db;
    this.pageId = pageId;
    this.runId = runId;
    this.user = { id: agent?.id ?? 'ai', name: agent?.title ?? AI_NAME, photoUrl: null };
    this.seq = seq;
    this.checker = new ServerDocument(state);
    this.writer = new ReplyWriter(state, runId, isUnwanted);
  }

  static async join(db: Database, run: ParticipantRun): Promise<PageParticipant> {
    const { document, seq } = await loadDocument(db, run.pageId);
    const state = document.encode();
    document.destroy();
    return new PageParticipant(db, run, state, seq);
  }

  /** いまの本文。 */
  state(): Bytes {
    return this.checker.encode();
  }

  /** ほかの人の分を取り込んでから書き、書いた分を保存する。 */
  async sync(write?: (writer: ReplyWriter) => Promise<unknown>): Promise<void> {
    const news = await updatesAfter(this.db, this.pageId, this.seq);
    for (const { update } of news) this.checker.apply(update);
    this.seq = news.at(-1)?.seq ?? this.seq;
    if (news.length) await this.writer.receive(news.map(({ update }) => update));
    await write?.(this.writer);

    const own = this.writer.take();
    if (!own) return;
    // 壊れた更新を保存すると、このページをだれも開けなくなる。人の更新と同じように確かめる。
    this.checker.apply(own);
    if ((await appendUpdate(this.db, this.pageId, own, null, this.runId)) === null) {
      throw pageNotFound();
    }
  }

  /** ここにいて、どこを書いているかを、開いている人に見せる。 */
  appear(): Promise<void> {
    return this.tell({
      type: 'presence',
      from: this.runId,
      pageId: this.pageId,
      sessionId: this.runId,
      user: this.user,
      cursor: this.writer.cursor(),
    });
  }

  async leave(): Promise<void> {
    this.writer.dispose();
    this.checker.destroy();
    await this.tell({
      type: 'left',
      from: this.runId,
      pageId: this.pageId,
      sessionId: this.runId,
    });
  }

  private tell(message: BusMessage): Promise<void> {
    return publish(this.db, message);
  }
}
