import type { PresenceUser } from '@brainoid/notes-contract';
import {
  appendUpdate,
  loadDocument,
  type NotesMessage,
  noteNotFound,
  publish,
  updatesAfter,
} from '@brainoid/notes-core';
import type { ReferenceTarget } from '@brainoid/notes-document';
import { ReplyWriter } from '@brainoid/notes-document/reply-writer';
import { type Bytes, ServerDocument } from '@brainoid/notes-document/server';
import { AI_NAME } from '@brainoid/shared-contract';
import type { Database } from '@brainoid/shared-server';

interface ParticipantRun {
  id: string;
  noteId: string;
  /** エージェントとして加わるなら、そのノート。 */
  agent: { id: string; title: string } | null;
  /** 当てはまる行き先のリンクは、文字だけにして書く。 */
  isUnwanted?: (target: ReferenceTarget) => boolean;
}

/**
 * ノートに加わったAI。人の画面と同じ決まりで本文を読み書きする。
 * 保存してから配るのも、通し番号の順に受け取るのも、人が書いたときと同じ道を通る。
 */
export class NoteParticipant {
  readonly writer: ReplyWriter;
  private readonly db: Database;
  private readonly noteId: string;
  private readonly runId: string;
  private readonly user: PresenceUser;
  private readonly checker: ServerDocument;
  private seq: number;

  private constructor(db: Database, run: ParticipantRun, state: Bytes, seq: number) {
    const { id: runId, noteId, agent, isUnwanted } = run;
    this.db = db;
    this.noteId = noteId;
    this.runId = runId;
    this.user = { id: agent?.id ?? 'ai', name: agent?.title ?? AI_NAME, photoUrl: null };
    this.seq = seq;
    this.checker = new ServerDocument(state);
    this.writer = new ReplyWriter(state, runId, isUnwanted);
  }

  static async join(db: Database, run: ParticipantRun): Promise<NoteParticipant> {
    const { document, seq } = await loadDocument(db, run.noteId);
    const state = document.encode();
    document.destroy();
    return new NoteParticipant(db, run, state, seq);
  }

  /** いまの本文。 */
  state(): Bytes {
    return this.checker.encode();
  }

  /** ほかの人の分を取り込んでから書き、書いた分を保存する。 */
  async sync(write?: (writer: ReplyWriter) => Promise<unknown>): Promise<void> {
    const news = await updatesAfter(this.db, this.noteId, this.seq);
    for (const { update } of news) this.checker.apply(update);
    this.seq = news.at(-1)?.seq ?? this.seq;
    if (news.length) await this.writer.receive(news.map(({ update }) => update));
    await write?.(this.writer);

    const own = this.writer.take();
    if (!own) return;
    // 壊れた更新を保存すると、このノートをだれも開けなくなる。人の更新と同じように確かめる。
    this.checker.apply(own);
    if ((await appendUpdate(this.db, this.noteId, own, null, this.runId)) === null) {
      throw noteNotFound();
    }
  }

  /** ここにいて、どこを書いているかを、開いている人に見せる。 */
  appear(): Promise<void> {
    return this.tell({
      type: 'presence',
      from: this.runId,
      noteId: this.noteId,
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
      noteId: this.noteId,
      sessionId: this.runId,
    });
  }

  private tell(message: NotesMessage): Promise<void> {
    return publish(this.db, message);
  }
}
