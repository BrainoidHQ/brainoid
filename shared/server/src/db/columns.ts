import { timestamp, uuid } from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';

/** どの表でも同じに作る列。 */

export const id = () =>
  uuid()
    .primaryKey()
    .$defaultFn(() => uuidv7());
export const time = () => timestamp({ withTimezone: true, mode: 'date' });
export const createdAt = () => time().notNull().defaultNow();
