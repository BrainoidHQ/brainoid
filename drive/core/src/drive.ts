import type { Upload } from '@brainoid/drive-contract';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import { v7 } from 'uuid';
import { files, type Shelf } from './schema.ts';
import type { FileSource, FileStorage } from './storage.ts';

/** トランザクションの中でも外でも使える。預ける側の書き込みと、まとめて済ませられる。 */
// biome-ignore lint/suspicious/noExplicitAny: 預ける側が、どんな表を持っていてもよい。
export type Queryable = NodePgDatabase<any> | PgTransaction<any, any, any>;

const DAY = 24 * 60 * 60 * 1000;
const BATCH = 200;
/** ごみ箱に残しておく日数。 */
export const TRASH_DAYS = 30;

export interface NewFile {
  /** 画面が先に決めた番号。省くと、ここで決める。 */
  id?: string;
  projectId: string;
  userId: string;
  shelf: Shelf;
  name: string;
  type: string;
  size: number;
  small?: { type: string; size: number } | null;
  /** 一覧に並べる見本（JPEG）の大きさ。 */
  thumbSize?: number | null;
}

/** 中身の送り先。 */
export interface Started {
  id: string;
  upload: Upload;
  small: Upload | null;
  thumb: Upload | null;
}

export type LimitOf = (db: Queryable, userId: string) => Promise<number>;

export type StoredFile = Omit<typeof files.$inferSelect, 'key' | 'removedAt'>;

/** この人の枠が、もういっぱい。leftは、あと何バイト入るか。 */
export class StorageFull extends Error {
  readonly left: number;

  constructor(left: number) {
    super('空き容量が足りません');
    this.left = left;
  }
}
/** その番号は、もう使われている。 */
export class FileExists extends Error {}

/**
 * ファイルを預かる。
 * だれが見てよいかは、ここでは確かめない。呼ぶ側が、ファイルの付いているもの（ノートなど）を見てよい人かを確かめる。
 */
export class Drive {
  private readonly shelves: Partial<Record<Shelf, FileStorage>>;
  /** この人が入れておける、合わせた大きさ（バイト）。 */
  readonly limitOf: LimitOf;

  constructor(shelves: Partial<Record<Shelf, FileStorage>>, limitOf: LimitOf) {
    this.shelves = shelves;
    this.limitOf = limitOf;
  }

  holds(shelf: Shelf): boolean {
    return this.shelves[shelf] !== undefined;
  }

  private at({ shelf }: { shelf: Shelf }): FileStorage {
    const storage = this.shelves[shelf];
    if (storage) return storage;
    throw new Error(`${shelf} の保存先が設定されていません`);
  }

  /**
   * 入れ始める。中身は、返した送り先に送る。1日たっても届かなければ、やめたとみなして消す。
   * 枠が足りなければStorageFullになる。送っている途中のものも、ごみ箱のものも、枠に数える。
   * 返事が届かずに、同じファイルをもう一度入れ始めたときは、送り先だけを作り直す。
   */
  async start(
    tx: Queryable,
    { small = null, thumbSize = null, id = v7(), ...file }: NewFile,
  ): Promise<Started> {
    // 同時に入れ始めても、合わせて枠を超えないように、1人ずつ順に数える。
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`drive.files ${file.userId}`}, 0))`,
    );
    const key = keyOf({ ...file, id });
    const row = {
      ...file,
      smallType: small?.type ?? null,
      smallSize: small?.size ?? null,
      thumbSize,
    };
    const before = await find(tx, id);
    const isSame =
      before?.uploadedAt === null &&
      (Object.keys(row) as (keyof typeof row)[]).every((name) => before[name] === row[name]);
    if (!isSame) {
      const { used } = await usedBy(tx, file.userId);
      const left = (await this.limitOf(tx, file.userId)) - used;
      if (sizeOf(row) > left) throw new StorageFull(Math.max(0, left));
      const added = await tx
        .insert(files)
        .values({ ...row, id, key })
        .onConflictDoNothing()
        .returning({ id: files.id });
      if (!added.length) throw new FileExists();
    }
    const storage = this.at(file);
    return {
      id,
      upload: await storage.uploadTo(key, file),
      small: small && (await storage.uploadTo(smallOf(key), small)),
      thumb:
        thumbSize === null
          ? null
          : await storage.uploadTo(thumbOf(key), { type: THUMB_TYPE, size: thumbSize }),
    };
  }

  /** 中身が届いたことを確かめる。まだ届いていないか、伝えた大きさと違えばfalse。 */
  async finish(db: Queryable, id: string): Promise<boolean> {
    const file = await find(db, id);
    if (!file) return false;
    if (file.uploadedAt) return true;
    const storage = this.at(file);
    const sizes = await Promise.all([
      storage.sizeOf(file.key),
      file.smallSize === null ? null : storage.sizeOf(smallOf(file.key)),
      file.thumbSize === null ? null : storage.sizeOf(thumbOf(file.key)),
    ]);
    const wanted = [file.size, file.smallSize, file.thumbSize];
    if (wanted.some((size, index) => sizes[index] !== size)) return false;
    await db.update(files).set({ uploadedAt: new Date() }).where(eq(files.id, id));
    return true;
  }

  /** 短い間だけ開けるURL。中身がなければnull。 */
  async linkTo(db: Queryable, id: string): Promise<string | null> {
    const file = await find(db, id);
    return file?.uploadedAt ? this.at(file).linkTo(file.key, file) : null;
  }

  /** 保存してもらうためのURL。中身がなければnull。 */
  async downloadLinkTo(db: Queryable, id: string): Promise<string | null> {
    const file = await find(db, id);
    if (!file?.uploadedAt) return null;
    return this.at(file).linkTo(file.key, { type: file.type, saveAs: file.name });
  }

  /** 縮小版を見るためのURL。縮小版がなければ、元のファイルのもの。 */
  linkToSmall(file: Pick<StoredFile, 'id' | 'projectId' | 'shelf' | 'type' | 'smallType'>) {
    return this.at(file).linkTo(shownKey(file), { type: file.smallType ?? file.type });
  }

  /** 一覧に並べる見本を見るためのURL。見本がなければ、縮小版のもの。 */
  linkToThumb(file: StoredFile) {
    if (file.thumbSize === null) return this.linkToSmall(file);
    return this.at(file).linkTo(thumbOf(keyOf(file)), { type: THUMB_TYPE });
  }

  /** 縮小版の中身。縮小版がなければ、元のファイル。 */
  readSmall(file: Pick<StoredFile, 'id' | 'projectId' | 'shelf' | 'smallType'>) {
    return this.at(file).read(shownKey(file));
  }

  /** 元のファイルの中身。 */
  read(file: Pick<StoredFile, 'id' | 'projectId' | 'shelf'>) {
    return this.at(file).read(keyOf(file));
  }

  /** ほかのプログラムに、中身を読ませるときに渡す。中身がなければnull。 */
  async sourceOf(db: Queryable, id: string): Promise<FileSource | null> {
    const file = await find(db, id);
    return file?.uploadedAt ? this.at(file).sourceOf(file.key) : null;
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
        shelf: files.shelf,
        smallSize: files.smallSize,
        thumbSize: files.thumbSize,
      })
      .from(files)
      .where(isNotNull(files.removedAt))
      // もう届かないものから片付ける。行の残るものが、いくらたまっても、ほかを待たせない。
      .orderBy(sql`${files.uploadedAt} is null`, asc(files.createdAt))
      .limit(BATCH);
    let count = 0;
    for (const file of waiting) {
      try {
        const storage = this.at(file);
        if (file.smallSize !== null) await storage.remove(smallOf(file.key));
        if (file.thumbSize !== null) await storage.remove(thumbOf(file.key));
        await storage.remove(file.key);
        if (!file.uploadedAt && now.getTime() - file.createdAt.getTime() < DAY) continue;
        await db.delete(files).where(eq(files.id, file.id));
        count++;
      } catch (error) {
        onError(error, file.id);
      }
    }
    return count;
  }
}

const keyOf = ({ projectId, id }: Pick<StoredFile, 'projectId' | 'id'>) => `${projectId}/${id}`;
const smallOf = (key: string) => `${key}.small`;
const thumbOf = (key: string) => `${key}.thumb`;
const THUMB_TYPE = 'image/jpeg';
/** 縮小版と見本も合わせた大きさ。 */
export const sizeOf = (file: Pick<StoredFile, 'size' | 'smallSize' | 'thumbSize'>) =>
  file.size + (file.smallSize ?? 0) + (file.thumbSize ?? 0);
const shownKey = (file: Pick<StoredFile, 'projectId' | 'id' | 'smallType'>) =>
  file.smallType === null ? keyOf(file) : smallOf(keyOf(file));

// ---- 探す ----

const isKept = isNull(files.removedAt);
const shown = {
  id: files.id,
  projectId: files.projectId,
  userId: files.userId,
  shelf: files.shelf,
  name: files.name,
  type: files.type,
  size: files.size,
  smallType: files.smallType,
  smallSize: files.smallSize,
  thumbSize: files.thumbSize,
  createdAt: files.createdAt,
  uploadedAt: files.uploadedAt,
  trashedAt: files.trashedAt,
};

/** ごみ箱のものも、送っている途中のものも含む。 */
export const findFiles = (db: Queryable, ids: readonly string[]): Promise<StoredFile[]> =>
  ids.length
    ? db
        .select(shown)
        .from(files)
        .where(and(inArray(files.id, [...ids]), isKept))
    : Promise.resolve([]);

/** 届いていて、ごみ箱にもない、プロジェクトのファイル。入れた順。 */
export const listProjectFiles = (
  db: Queryable,
  projectId: string,
  shelf: Shelf,
): Promise<StoredFile[]> =>
  db
    .select(shown)
    .from(files)
    .where(
      and(
        eq(files.projectId, projectId),
        eq(files.shelf, shelf),
        isNotNull(files.uploadedAt),
        isNull(files.trashedAt),
        isKept,
      ),
    )
    .orderBy(asc(files.createdAt), asc(files.id));

/** 見せてよいファイル。この人の枠にあるものと、これらのプロジェクトにあるもの。 */
export interface Reach {
  userId: string;
  projectIds: readonly string[];
}

export interface Wanted {
  isTrashed: boolean;
  /** 1つのプロジェクトのものだけにする。 */
  projectId?: string | undefined;
  shelf?: Shelf | undefined;
  /** 「2027-01」の形の月。timeZoneは、月の変わり目を決める場所。 */
  month?: { name: string; timeZone: string } | undefined;
}

const isWanted = ({ userId, projectIds }: Reach, { isTrashed, projectId, shelf, month }: Wanted) =>
  and(
    or(
      eq(files.userId, userId),
      projectIds.length ? inArray(files.projectId, [...projectIds]) : undefined,
    ),
    isNotNull(files.uploadedAt),
    isTrashed ? isNotNull(files.trashedAt) : isNull(files.trashedAt),
    isKept,
    projectId ? eq(files.projectId, projectId) : undefined,
    shelf && eq(files.shelf, shelf),
    month && sql`${files.createdAt} >= ${startOf(month)}`,
    month && sql`${files.createdAt} < ${startOf(month, 1)}`,
  );

/** 月の初めの日時。laterは、何か月あとか。 */
const startOf = ({ name, timeZone }: { name: string; timeZone: string }, later = 0) =>
  sql`(${`${name}-01`}::timestamp + make_interval(months => ${later})) at time zone ${timeZone}`;

/** 届いたファイル。入れたのが（ごみ箱なら、捨てたのが）新しい順。afterを渡すと、その続きから。 */
export function listFiles(
  db: Queryable,
  reach: Reach,
  wanted: Wanted,
  { after, limit }: { after: { at: Date; id: string } | null; limit: number },
): Promise<StoredFile[]> {
  // 続きの印は、ミリ秒までしか持たない。並べるときも、そこまでで比べる。
  const at = sql`date_trunc('milliseconds', ${wanted.isTrashed ? files.trashedAt : files.createdAt})`;
  const since = after && sql`${after.at.toISOString()}::timestamptz`;
  return db
    .select(shown)
    .from(files)
    .where(
      and(
        isWanted(reach, wanted),
        after ? sql`(${at}, ${files.id}) < (${since}, ${after.id}::uuid)` : undefined,
      ),
    )
    .orderBy(desc(at), desc(files.id))
    .limit(limit);
}

/** ファイルを入れた月（「2027-01」の形）。新しい順。 */
export async function listMonths(
  db: Queryable,
  reach: Reach,
  wanted: Omit<Wanted, 'month'>,
  timeZone: string,
): Promise<string[]> {
  const month = sql<string>`to_char(${files.createdAt} at time zone ${timeZone}, 'YYYY-MM')`;
  const rows = await db
    .select({ month })
    .from(files)
    .where(isWanted(reach, wanted))
    .groupBy(sql`1`)
    .orderBy(sql`1 desc`);
  return rows.map((row) => row.month);
}

/** この人の枠で使っている大きさ。縮小版も、見本も、ごみ箱も含む。 */
export async function usedBy(
  db: Queryable,
  userId: string,
): Promise<{ used: number; trashed: number }> {
  const bytes = sql`${files.size} + coalesce(${files.smallSize}, 0) + coalesce(${files.thumbSize}, 0)`;
  const [sum] = await db
    .select({
      used: sql`coalesce(sum(${bytes}), 0)`.mapWith(Number),
      trashed:
        sql`coalesce(sum(${bytes}) filter (where ${files.trashedAt} is not null), 0)`.mapWith(
          Number,
        ),
    })
    .from(files)
    .where(and(eq(files.userId, userId), isKept));
  return sum ?? { used: 0, trashed: 0 };
}

async function find(db: Queryable, id: string) {
  const [file] = await db
    .select({ ...shown, key: files.key })
    .from(files)
    .where(and(eq(files.id, id), isKept));
  return file ?? null;
}

// ---- 消す ----

/** ごみ箱に入れる。30日の間は、元に戻せる。 */
export async function trashFile(tx: Queryable, id: string): Promise<void> {
  await tx
    .update(files)
    .set({ trashedAt: new Date() })
    .where(and(eq(files.id, id), isNull(files.trashedAt), isKept));
}

export async function restoreFile(tx: Queryable, id: string): Promise<void> {
  await tx
    .update(files)
    .set({ trashedAt: null })
    .where(and(eq(files.id, id), isKept));
}

/** ごみ箱に入れて30日たったファイルを消す。 */
export async function removeOldTrash(tx: Queryable, now: Date): Promise<string[]> {
  return mark(tx, lt(files.trashedAt, new Date(now.getTime() - TRASH_DAYS * DAY)));
}

/** この人の枠にある、ごみ箱のファイルを消す。 */
export async function removeTrashOf(tx: Queryable, userId: string): Promise<void> {
  await mark(tx, and(eq(files.userId, userId), isNotNull(files.trashedAt)));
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

/**
 * 抜けた人や退会した人が入れたファイルは、プロジェクトに残し、所有者の枠に移す。
 * 所有者の枠を超えても、消えるものはなく、新しく入れられなくなるだけにする。
 */
export async function handOverFiles(
  tx: Queryable,
  { projectId, from, to }: { projectId: string; from: string; to: string | null },
): Promise<void> {
  await tx
    .update(files)
    .set({ userId: to })
    .where(and(eq(files.projectId, projectId), eq(files.userId, from)));
}

async function mark(tx: Queryable, which: Parameters<typeof and>[0]): Promise<string[]> {
  const marked = await tx
    .update(files)
    .set({ removedAt: new Date() })
    .where(and(which, isKept))
    .returning({ id: files.id });
  return marked.map(({ id }) => id);
}
