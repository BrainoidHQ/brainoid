import { users } from '@brainoid/account-core';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { describeError } from '../../../shared/server/src/log.ts';
import { database, useApi } from '../setup.ts';

useApi();

it('データベースのエラーを記録しても、渡した値はログに残らない', async () => {
  const person = { authUid: 'secret-uid', email: 'secret@example.com', displayName: '秘密の名前' };
  await database.db.insert(users).values(person);
  const error = await database.db
    .insert(users)
    .values(person)
    .catch((caught: unknown) => caught);

  const logged = JSON.stringify(describeError(error));
  expect(logged).toContain('users_auth_uid_unique');
  expect(logged).toContain('23505');
  expect(logged).not.toMatch(/secret|秘密/);
});

it('原因をたどれる形で残す', async () => {
  const error = await database.db
    .execute(sql`select * from missing_table`)
    .catch((e: unknown) => e);
  expect(describeError(error)).toMatchObject({
    code: '42P01',
    query: 'select * from missing_table',
  });
});
