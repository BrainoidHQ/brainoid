import { sql } from 'drizzle-orm';
import { bigint, index, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { v7 } from 'uuid';

const time = () => timestamp({ withTimezone: true });

/** 置き場を分けてあるもの。消したときの扱いが違う。 */
export const SHELVES = [
  /** 録音。消すと、控えも残さずに、すぐに消える。 */
  'recordings',
  /** 画像。30日の間、ごみ箱に残る。 */
  'images',
] as const;
export type Shelf = (typeof SHELVES)[number];

/** ほかのサービスの表と混ざらないように、分けて置く。ほかのサービスは、この表を直接は読み書きしない。 */
export const drive = pgSchema('drive');

/**
 * 預かっているファイル。中身は、ここには置かない（storage.ts）。
 *
 * プロジェクトや利用者は、番号だけを持つ。外部キーで一緒に消すと、置き場に残った中身を消す手がかりがなくなる。
 */
export const files = drive.table(
  'files',
  {
    id: uuid().primaryKey().$defaultFn(v7),
    projectId: uuid().notNull(),
    /** 入れた人。容量は、この人の枠から引く。プロジェクトから抜けると、所有者に替わる。 */
    userId: uuid(),
    shelf: text({ enum: SHELVES }).notNull().default('recordings'),
    name: text().notNull(),
    type: text().notNull(),
    size: bigint({ mode: 'number' }).notNull(),
    /** 画像の縮小版。ないものは、元のファイルをそのまま見せる。 */
    smallType: text(),
    smallSize: bigint({ mode: 'number' }),
    /** 一覧に並べる、小さな見本（JPEG）。なければ、縮小版を見せる。 */
    thumbSize: bigint({ mode: 'number' }),
    /** 置き場の中での名前。縮小版は「.small」、見本は「.thumb」が、この後ろに付く。 */
    key: text().notNull().unique(),
    createdAt: time().notNull().defaultNow(),
    /** 中身が届いたことを確かめた日時。 */
    uploadedAt: time(),
    /** ごみ箱に入れた日時。元に戻せる。容量には、まだ数える。 */
    trashedAt: time(),
    /** 消した日時。入ると、もう開けない。中身を消し終えたら、行も消す。 */
    removedAt: time(),
  },
  (table) => [
    index('files_project_idx').on(table.projectId, table.createdAt),
    index('files_user_idx').on(table.userId),
    index('files_uploading_idx').on(table.createdAt).where(sql`${table.uploadedAt} is null`),
    index('files_trashed_idx').on(table.trashedAt).where(sql`${table.trashedAt} is not null`),
    index('files_removed_idx').on(table.removedAt).where(sql`${table.removedAt} is not null`),
  ],
);
