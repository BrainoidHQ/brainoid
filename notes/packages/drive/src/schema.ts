import { sql } from 'drizzle-orm';
import { bigint, index, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { v7 } from 'uuid';

const time = () => timestamp({ withTimezone: true });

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
    /** 入れた人。退会すると空になる。 */
    userId: uuid(),
    name: text().notNull(),
    type: text().notNull(),
    size: bigint({ mode: 'number' }).notNull(),
    /** 置き場の中での名前。 */
    key: text().notNull().unique(),
    createdAt: time().notNull().defaultNow(),
    /** 中身が届いたことを確かめた日時。 */
    uploadedAt: time(),
    /** 消した日時。入ると、もう開けない。中身を消し終えたら、行も消す。 */
    removedAt: time(),
  },
  (table) => [
    index('files_project_idx').on(table.projectId, table.createdAt),
    index('files_user_idx').on(table.userId),
    index('files_uploading_idx').on(table.createdAt).where(sql`${table.uploadedAt} is null`),
    index('files_removed_idx').on(table.removedAt).where(sql`${table.removedAt} is not null`),
  ],
);
