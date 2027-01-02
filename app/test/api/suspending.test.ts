import type { PersonUsage } from '@brainoid/account-contract';
import { Refusals } from '@brainoid/account-core';
import { stopWork } from '@brainoid/notes-core';
import type { Me } from '@brainoid/shared-contract';
import { log } from '@brainoid/shared-server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { suspend } from '../../../account/core/src/guard/suspending.ts';
import { HttpLimits } from '../../../account/core/src/http/limiting.ts';
import { purgeExpired } from '../../src/parts/purging.ts';
import {
  alice,
  bob,
  call,
  carol,
  database,
  manage,
  NO_LIMITS,
  ok,
  type Person,
  startApi,
  useApi,
} from '../setup.ts';
import { until } from '../sync-tools.ts';

/** 断られ続けた人を、自動で止める。止めると何が起きるかは、people.test.tsで確かめる。 */

useApi();

const alarms = vi.spyOn(log, 'error');
const policy = { ADMIN_EMAILS: [alice.email] };
const open = startApi.bind(null, {}, { SIGNUP_MODE: 'open' });
const person = (name: string): Person => ({
  uid: `uid-${name}`,
  name,
  email: `${name}@example.com`,
});
const enter = async (who: Person) =>
  (await ok(call<Me>(who, 'POST', '/session', undefined, open()))).id;

let bobId: string;
beforeEach(async () => {
  await enter(alice);
  bobId = await enter(bob);
  alarms.mockClear();
});

const find = async (userId: string) =>
  (await ok(manage<PersonUsage[]>('POST', '/people/find', { view: 'ai', query: userId })))[0];
const refusedFor = (userId: string, minutes: number) =>
  database.pool.query(
    `insert into daily_refusals (user_id, day, minutes)
     values ($1, (now() at time zone 'Asia/Tokyo')::date, $2)`,
    [userId, minutes],
  );
const minutesOf = async (userId: string) =>
  (await database.pool.query('select minutes from daily_refusals where user_id = $1', [userId]))
    .rows[0]?.minutes;
/** 1分の間に、断ったことにする。 */
async function refuse(who: Person, userId: string) {
  const before = (await minutesOf(userId)) ?? 0;
  new Refusals(database.db, policy, stopWork).add({ uid: who.uid });
  await until(async () => (await minutesOf(userId)) > before, '数える');
}
const passTime = () =>
  database.pool.query("update users set disabled_until = now() - interval '1 second'");

describe('断られ続けた人', () => {
  it('60分に届くと、24時間だけ止まる。理由と、戻る時刻がわかる', async () => {
    await refusedFor(bobId, 58);
    await refuse(bob, bobId);
    expect((await find(bobId))?.stopped).toBeNull();
    await refuse(bob, bobId);
    await until(async () => (await find(bobId))?.stopped !== null, '止まる');

    const stopped = (await find(bobId))?.stopped;
    const hours = (Date.parse(stopped?.until ?? '') - Date.now()) / 3600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    const { status, body } = await call(bob, 'POST', '/session');
    expect(status).toBe(403);
    expect(body.error.code).toBe('account_disabled');
    expect(body.error.message).toContain('自動で停止しています');
    expect(body.error.message).toContain('24時間後に自動で再開されます');
    expect(alarms.mock.calls).toEqual([
      [{ alarm: 'suspended', userId: bobId }, expect.stringContaining('24時間停止しました')],
    ]);
  });

  it('外部のAIが働きすぎても、本人の時間には数えない', async () => {
    const warnings = vi.spyOn(log, 'warn');
    const limits = { ...NO_LIMITS, request: { burst: 1, perSecond: 0.001 } };
    const env = { ...policy, CLIENT_IP_HEADER: undefined };
    const limited = new HttpLimits(database.db, limits, env, stopWork);
    await refusedFor(bobId, 58);
    await limited.inOutsideTurn(bob.uid, async () => {});
    await expect(limited.inOutsideTurn(bob.uid, async () => {})).rejects.toThrow('待ってから');
    expect(warnings.mock.calls.map(([who]) => who)).toEqual([{ uid: bob.uid, outside: true }]);
    await refuse(bob, bobId);
    expect(await minutesOf(bobId)).toBe(59);
  });

  it('時間が過ぎると、本人が来たときに戻る。残高も使える', async () => {
    await suspend(database.db, policy, stopWork, bobId);
    await passTime();
    await ok(call(bob, 'POST', '/session'));
    expect((await find(bobId))?.stopped).toBeNull();
    const { rows } = await database.pool.query(
      'select count(*)::int as frozen from account.accounts where frozen_at is not null',
    );
    expect(rows).toEqual([{ frozen: 0 }]);
  });

  it('本人が来なくても、1日1回の掃除で戻る。運営する人が止めた人は、戻らない', async () => {
    const carolId = await enter(carol);
    await suspend(database.db, policy, stopWork, bobId);
    await ok(manage('PUT', `/people/${carolId}/stop`, { reason: '迷惑な使い方' }));
    await passTime();
    await database.pool.query('update users set disabled_until = null where id = $1', [carolId]);
    await purgeExpired(database.db);
    expect((await find(bobId))?.stopped).toBeNull();
    expect((await find(carolId))?.stopped).toMatchObject({ reason: '迷惑な使い方', until: null });
  });

  it('運営する人が元に戻すと、その日のうちは、また止まらない', async () => {
    await refusedFor(bobId, 59);
    await refuse(bob, bobId);
    await until(async () => (await find(bobId))?.stopped !== null, '止まる');
    await ok(manage('DELETE', `/people/${bobId}/stop`));
    await refuse(bob, bobId);
    await refuse(bob, bobId);
    await ok(call(bob, 'POST', '/session'));
  });

  it('自動で止めた人を、運営する人が止め直すと、自動では戻らなくなる', async () => {
    await suspend(database.db, policy, stopWork, bobId);
    await ok(manage('PUT', `/people/${bobId}/stop`, { reason: '攻撃' }));
    expect((await find(bobId))?.stopped).toMatchObject({ reason: '攻撃', until: null });
  });

  it('運営する人は止めない', async () => {
    const aliceId = await enter(alice);
    await suspend(database.db, policy, stopWork, aliceId);
    expect((await find(aliceId))?.stopped).toBeNull();
    expect(alarms).not.toHaveBeenCalled();
  });

  it('1日に止めるのは3人まで。それより多ければ、止めずに、1度だけ知らせる', async () => {
    const ids = await Promise.all(
      ['dan', 'eve', 'frank', 'grace'].map((name) => enter(person(name))),
    );
    await Promise.all([bobId, ...ids].map((id) => suspend(database.db, policy, stopWork, id)));
    const { rows } = await database.pool.query(
      'select count(*)::int as stopped from users where disabled_at is not null',
    );
    expect(rows).toEqual([{ stopped: 3 }]);
    const messages = alarms.mock.calls.map(([, message]) => String(message));
    expect(messages.filter((message) => message.includes('自動で24時間停止しました'))).toHaveLength(
      3,
    );
    expect(messages.filter((message) => message.includes('中断しています'))).toHaveLength(1);
  });
});
