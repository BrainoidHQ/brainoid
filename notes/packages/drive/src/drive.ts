import type { Upload } from '@brainoid/contract';
import { and, asc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import { v7 } from 'uuid';
import { files } from './schema.ts';
import type { FileSource, FileStorage } from './storage.ts';

/** トランザクションの中でも外でも使える。預ける側の書き込みと、まとめて済ませられる。 */
// biome-ignore lint/suspicious/noExplicitAny: 預ける側が、どんな表を持っていてもよい。
export type Queryable = NodePgDatabase<any> | PgTransaction<any, any, any>;

const DAY = 24 * 60 * 60 * 1000;
const BATCH = 200;

export interface NewFile {
  projectId: string;
  userId: string;
  name: string;
  type: string;
  size: number;
}

/**
 * ファイルを預かる。
 * だれが見てよいかは、ここでは確かめない。呼ぶ側が、ファイルの付いているもの（ノートなど）を見てよい人かを確かめる。
 */
export class Drive {
  private readonly storage: FileStorage;

  constructor(storage: FileStorage) {
    this.storage = storage;
  }

  /** 入れ始める。中身は、返した送り先に送る。1日たっても届かなければ、やめたとみなして消す。 */
  async start(tx: Queryable, file: NewFile): Promise<{ id: string; upload: Upload }> {
    const id = v7();
    const key = `${file.projectId}/${id}`;
    await tx.insert(files).values({ ...file, id, key });
    return { id, upload: await this.storage.uploadTo(key, file) };
  }

  /** 中身が届いたことを確かめる。まだ届いていないか、伝えた大きさと違えばfalse。 */
  async finish(db: Queryable, id: string): Promise<boolean> {
    const file = await find(db, id);
    if (!file) return false;
    if (file.uploadedAt) return true;
    if ((await this.storage.sizeOf(file.key)) !== file.size) return false;
    await db.update(files).set({ uploadedAt: new Date() }).where(eq(files.id, id));
    return true;
  }

  /** 短い間だけ開けるURL。中身がなければnull。 */
  async linkTo(db: Queryable, id: string): Promise<string | null> {
    const file = await find(db, id);
    return file?.uploadedAt ? this.storage.linkTo(file.key) : null;
  }

  /** ほかのプログラムに、中身を読ませるときに渡す。中身がなければnull。 */
  async sourceOf(db: Queryable, id: string): Promise<FileSource | null> {
    const file = await find(db, id);
    return file?.uploadedAt ? this.storage.sourceOf(file.key) : null;
  }

  /**
   * 消した印の付いたファイルの中身を、置き場からも消す。何かを消したあとと、1日1回の片付けで呼ぶ。
   * 置き場に断られたものは残るので、次に呼んだときに、もう一度消す。
   *
   * 送っている途中で消したものは、消したあとに中身が届くことがある。送り先が使えなくなるまで行を残して、もう一度消す。
   */
  async sweep(
    db: Queryable,
    onError: (error: unknown, id: string) => void,
    now = new Date(),
  ): Promise<number> {
    const waiting = await db
      .select({
        id: files.id,
        key: files.key,
        uploadedAt: files.uploadedAt,
        createdAt: files.createdAt,
      })
      .from(files)
      .where(isNotNull(files.removedAt))
      // もう届かないものから片付ける。行の残るものが、いくらたまっても、ほかを待たせない。
      .orderBy(sql`${files.uploadedAt} is null`, asc(files.createdAt))
      .limit(BATCH);
    let count = 0;
    for (const { id, key, uploadedAt, createdAt } of waiting) {
      try {
        await this.storage.remove(key);
        if (!uploadedAt && now.getTime() - createdAt.getTime() < DAY) continue;
        await db.delete(files).where(eq(files.id, id));
        count++;
      } catch (error) {
        onError(error, id);
      }
    }
    return count;
  }
}

/** ファイルを消す。すぐに開けなくなる。中身は、sweep() が消す。 */
export async function removeFiles(tx: Queryable, ids: string[]): Promise<void> {
  if (ids.length) await mark(tx, inArray(files.id, ids));
}

/** プロジェクトのファイルを、すべて消す。 */
export async function removeProjectFiles(tx: Queryable, projectIds: string[]): Promise<void> {
  if (projectIds.length) await mark(tx, inArray(files.projectId, projectIds));
}

/** 1日たっても中身が届かなかったファイルを消し、その番号を返す。 */
export async function removeUnfinishedFiles(tx: Queryable, now: Date): Promise<string[]> {
  const limit = new Date(now.getTime() - DAY);
  return mark(tx, and(isNull(files.uploadedAt), lt(files.createdAt, limit)));
}

/** 退会した人がみんなのプロジェクトに入れたファイルは残し、だれが入れたかだけを消す。 */
export async function forgetUploader(tx: Queryable, userId: string): Promise<void> {
  await tx.update(files).set({ userId: null }).where(eq(files.userId, userId));
}

async function find(db: Queryable, id: string) {
  const [file] = await db
    .select({ key: files.key, size: files.size, uploadedAt: files.uploadedAt })
    .from(files)
    .where(and(eq(files.id, id), isNull(files.removedAt)));
  return file ?? null;
}

async function mark(tx: Queryable, which: Parameters<typeof and>[0]): Promise<string[]> {
  const marked = await tx
    .update(files)
    .set({ removedAt: new Date() })
    .where(and(which, isNull(files.removedAt)))
    .returning({ id: files.id });
  return marked.map(({ id }) => id);
}
