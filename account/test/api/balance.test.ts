import type { AccountNotice, AiAccount, UsePage } from '@brainoid/account-contract';
import {
  cancel,
  expireCredits,
  freezeAccount,
  grant,
  type Hold,
  hold,
  type Policy,
  policyOf,
  settle,
  unfreezeAccount,
} from '@brainoid/account-core';
import type { CreatedInvite } from '@brainoid/notes-contract';
import { giveUpAbandoned } from '@brainoid/notes-core';
import type { Me } from '@brainoid/shared-contract';
import { log } from '@brainoid/shared-server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeExpired } from '../../../app/src/parts/purging.ts';
import { scripted } from '../../../app/test/ai-tools.ts';
import {
  alice,
  asking,
  balanceOf,
  bob,
  call,
  carol,
  createBlankProject,
  database,
  expectError,
  give,
  leave,
  ok,
  type Person,
  queue,
  spend,
  startApi,
  useApi,
} from '../../../app/test/setup.ts';
import { work } from '../../../notes/worker/src/work.ts';

useApi();

/** 試験では、お試しは1,250円（定価の5ドル分）。チャット1回の上限は0.3ドルで、75円。 */
let aliceId: string;
let bobId: string;
let root: string;
beforeEach(async () => {
  aliceId = (await ok(call<Me>(alice, 'POST', '/session'))).id;
  const { slug } = await createBlankProject(alice, 'みんなのノート');
  root = `/projects/${slug}`;
  bobId = await join(bob);
});

async function join(who: Person): Promise<string> {
  const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${root}/invites`));
  await ok(call(who, 'POST', '/invites/accept', { token }));
  return (await ok(call<Me>(who, 'POST', '/session'))).id;
}
const ask = (who = alice, api?: ReturnType<typeof startApi>) =>
  call(who, 'POST', `${root}/chats`, { question: 'まとめて' }, api);
const lastRun = () => queue.runs.at(-1) as string;
const notice = async (who = alice) =>
  (await ok(call<{ notice: AccountNotice | null }>(who, 'GET', '/account/notice'))).notice;
const usesOf = (who = alice, after = '') =>
  ok(call<UsePage>(who, 'GET', `/account/balance/uses?after=${encodeURIComponent(after)}`));
const costs = async () =>
  (await database.pool.query('select cost::int from agent_runs order by created_at')).rows.map(
    ({ cost }) => cost,
  );

describe('使った分だけ引く', () => {
  it('お試しは、登録した人に1回だけ渡す。同時に見ても、1回分', async () => {
    const seen = await Promise.all([1, 2, 3, 4].map(() => balanceOf(alice)));
    expect(seen.map(({ yen }) => yen)).toEqual([1_250, 1_250, 1_250, 1_250]);
    expect(seen[0]).toMatchObject({
      given: [{ kind: 'trial', yen: 1_250 }],
      bought: 0,
      month: [],
      auto: { limitYen: 500, usedYen: 0 },
    });
  });

  it('終わると、かかった分だけを引き、どのノートで使ったかを残す', async () => {
    await ok(ask());
    // 書いている間は、残高も使いみちも、まだ変わらない。
    expect((await balanceOf(alice)).yen).toBe(1_250);
    await work(database.db, scripted(['はい']), lastRun());
    const [cost = 0] = await costs();
    const yen = (cost * 250) / 1_000_000;
    expect(yen).toBeGreaterThan(0);
    const balance = await balanceOf(alice);
    expect(balance.yen).toBeCloseTo(1_250 - yen, 6);
    expect(balance.month).toEqual([{ product: 'notes', use: 'chat', isAuto: false, yen }]);
    expect(await usesOf()).toEqual({
      lines: [
        {
          id: lastRun(),
          product: 'notes',
          use: 'chat',
          isAuto: false,
          yen,
          at: expect.any(String),
          place: null,
        },
      ],
      next: null,
    });
    // ほかの人の使いみちは見えない。
    expect(await usesOf(bob)).toEqual({ lines: [], next: null });
  });

  it('こちらの不具合で失敗した分は引かない。途中まで答えて断られた分は引く', async () => {
    await ok(ask());
    await work(database.db, scripted(['途中', { fail: 'unavailable' }]), lastRun());
    expect((await balanceOf(alice)).yen).toBe(1_250);
    // 払ったことに変わりはないので、全体の上限には数える。
    const { rows } = await database.pool.query('select state, usd > 0 as paid from account.jobs');
    expect(rows).toEqual([{ state: 'waived', paid: true }]);

    await ok(ask());
    await work(database.db, scripted(['途中', { end: 'refused' }]), lastRun());
    expect((await balanceOf(alice)).yen).toBeLessThan(1_250);
  });

  it('途中で消えた仕事の分は、引かずに戻す', async () => {
    await ok(ask());
    await database.pool.query("update agent_runs set lease_until = now() - interval '2 days'");
    await database.db.transaction((tx) => giveUpAbandoned(tx));
    expect((await balanceOf(alice)).yen).toBe(1_250);
    expect((await database.pool.query('select state from account.jobs')).rows).toEqual([
      { state: 'waived' },
    ]);
  });

  it('使いみちは、新しい順に50件ずつ。開けなくなったノートの名前は出さない', async () => {
    await give(aliceId, 1_000);
    for (let n = 0; n < 51; n++) await spend(aliceId, 0.01);
    const first = await usesOf();
    expect(first.lines).toHaveLength(50);
    const rest = await usesOf(alice, first.next ?? '');
    expect(rest).toMatchObject({ lines: [{ use: 'ask' }], next: null });
    expect(new Set([...first.lines, ...rest.lines].map(({ id }) => id)).size).toBe(51);
    await expectError(call(alice, 'GET', '/account/balance/uses?after=abc'), 400, 'bad_request');
  });
});

describe('足りないとき', () => {
  it('残りが1回の上限より少なければ、残りの分までしか使わせない', async () => {
    await leave(aliceId, 50);
    await ok(ask());
    expect(await costs()).toEqual([200_000]);
    // いま書いている分で、残りはもうない。
    await expectError(ask(), 429, 'ai_busy');
    await work(database.db, scripted(['はい']), lastRun());

    // 答えを書くには足りないほど少なければ、使い切ったのと同じ。
    await leave(aliceId, 14);
    const refused = await ask();
    expect(refused).toMatchObject({ status: 429, body: { error: { code: 'ai_limit' } } });
    expect(JSON.stringify(refused.body)).toContain('残高');
    // ほかの人は使える。
    await ok(ask(bob));
  });

  it('お試しの人の全員で使える分がなくなっても、もらった残高と買った残高は使える', async () => {
    // お試しの全員で使える分は、20ドル。
    const api = startApi({}, { AI_TRIAL_TOTAL_MONTHLY_USD: 4 });
    await spend(bobId, 4);
    const refused = await ask(alice, api);
    expect(refused).toMatchObject({ status: 429, body: { error: { code: 'ai_limit' } } });
    await give(aliceId, 500);
    await ok(ask(alice, api));
    await work(database.db, scripted(['はい']), lastRun());
    expect((await balanceOf(alice)).given.map(({ kind, yen }) => [kind, yen < 500])).toEqual([
      ['trial', false],
      ['gift', true],
    ]);
  });

  it('全体の上限に達しても、買った残高だけは使える', async () => {
    const api = startApi({}, { AI_TOTAL_MONTHLY_USD: 4 });
    await spend(bobId, 3.9);
    // 残りが少なければ、その残りの分まで。
    await ok(ask(alice, api));
    expect(await costs()).toEqual([100_000]);
    await work(database.db, scripted(['はい']), lastRun());
    await spend(bobId, 0.1);

    await give(aliceId, 500);
    const refused = await ask(alice, api);
    expect(JSON.stringify(refused.body)).toContain('全員の利用量の合計');
    await give(aliceId, 500, 'deposit');
    await ok(ask(alice, api));
    await work(database.db, scripted(['はい']), lastRun());
    expect((await balanceOf(alice)).bought).toBeLessThan(500);
  });

  it('1人が、いくつものプロジェクトで同時に頼んで、ほかの人を待たせることはできない', async () => {
    await give(aliceId, 5_000);
    const askIn = async (name: string) => {
      const { slug } = await createBlankProject(alice, name);
      return call(alice, 'POST', `/projects/${slug}/chats`, { question: 'まとめて' });
    };
    for (let n = 1; n <= 5; n++) await ok(askIn(`${n}つ目`));
    await expectError(askIn('6つ目'), 429, 'ai_busy');
  });
});

/** 画面を通さずに、1回分を取り置く。どれも1ドルまで。 */
describe('取り置きと精算', () => {
  const policy = (): Policy => ({ ...policyOf(asking.env), autoDailyUsd: 100 });
  const start = async (
    change: { personId?: string; isAuto?: boolean; maxUsd?: number; jobId?: string } = {},
  ) => {
    const jobId = change.jobId ?? crypto.randomUUID();
    const held = await database.db.transaction((tx) =>
      hold(tx, policy(), {
        product: 'test',
        jobId,
        personId: aliceId,
        use: 'ask',
        isAuto: false,
        maxUsd: 1_000_000,
        ...change,
      }),
    );
    return { held, key: { product: 'test', jobId } };
  };
  const stateOf = ({ held }: { held: Hold }) => held.state;
  const finish = (key: { product: string; jobId: string }, usd: number | null) =>
    database.db.transaction((tx) => settle(tx, key, usd));
  const kinds = async () => {
    const { given, bought } = await balanceOf(alice);
    return [...given.map(({ kind, yen }) => [kind, yen]), ['deposit', bought]];
  };
  beforeEach(() => balanceOf(alice));

  it('お試し、もらった分、買った分の順に使う', async () => {
    await give(aliceId, 500, 'deposit');
    await give(aliceId, 100);
    for (const usd of [4_800_000, 400_000]) {
      const { key, held } = await start({ maxUsd: usd });
      expect(held).toMatchObject({ state: 'open', usd });
      await finish(key, usd);
    }
    // お試しの1,250円と、もらった100円のうち50円を使った。
    expect(await kinds()).toEqual([
      ['gift', 50],
      ['deposit', 500],
    ]);
    const { key } = await start();
    await finish(key, 1_000_000);
    expect(await kinds()).toEqual([['deposit', 300]]);
  });

  it('同じ仕事を2度始めても、2度終えても、引くのは1度だけ', async () => {
    const { key } = await start();
    await start({ jobId: key.jobId });
    await Promise.all([finish(key, 400_000), finish(key, 400_000)]);
    await finish(key, 400_000);
    expect((await balanceOf(alice)).yen).toBe(1_150);
    await expect(start({ jobId: key.jobId })).rejects.toThrow('すでに精算済みです');
  });

  it('取り置いた額より多くは引かない。かかった額がわからなければ、取り置いた額を引く', async () => {
    const { key } = await start();
    await finish(key, 3_000_000);
    expect((await balanceOf(alice)).yen).toBe(1_000);
    const another = await start();
    await finish(another.key, null);
    expect((await balanceOf(alice)).yen).toBe(750);
  });

  it('同時に始めても、残高を超えて取り置かない。取り消すと、戻る', async () => {
    const all = await Promise.all(Array.from({ length: 8 }, () => start()));
    const open = all.filter(({ held }) => held.state === 'open');
    expect(open).toHaveLength(5);
    expect(new Set(all.map(stateOf))).toEqual(new Set(['open', 'wait']));
    for (const { key } of open.slice(0, 2)) {
      await database.db.transaction((tx) => cancel(tx, key));
    }
    expect(stateOf(await start())).toBe('open');
    await Promise.all(open.slice(2).map(({ key }) => finish(key, 1_000_000)));
    expect((await balanceOf(alice)).yen).toBe(500);
  });

  it('終わらないまま6時間たった取り置きは、数えない', async () => {
    await leave(aliceId, 250);
    await start();
    expect(stateOf(await start())).toBe('wait');
    await database.pool.query("update account.jobs set expires_at = now() - interval '1 second'");
    expect(stateOf(await start())).toBe('open');
  });

  it('止めた人は始められない。残高は減らず、戻すとまた使える', async () => {
    await freezeAccount(database.db, aliceId);
    expect(stateOf(await start())).toBe('frozen');
    await unfreezeAccount(database.db, aliceId);
    expect(stateOf(await start())).toBe('open');
  });

  it('期限が過ぎた分は使えず、片付けると記録に残る', async () => {
    await give(aliceId, 500, 'deposit');
    await database.pool.query(
      "update account.credits set expires_at = now() - interval '1 second' where kind = 'trial'",
    );
    expect(await kinds()).toEqual([['deposit', 500]]);
    expect(await expireCredits(database.db)).toBe(1);
    expect(await expireCredits(database.db)).toBe(0);
    const { rows } = await database.pool.query(
      `select kind, yen::float8 / 1000000 as yen from account.entries order by created_at, id`,
    );
    expect(rows).toEqual([
      { kind: 'grant', yen: 1_250 },
      { kind: 'grant', yen: 500 },
      { kind: 'expire', yen: -1_250 },
    ]);
  });

  it('同じ出どころからは、1人に1度しか足さない', async () => {
    const pay = () =>
      grant(database.db, { personId: aliceId, kind: 'deposit', yen: 500, source: 'pay:1' });
    expect((await Promise.all([pay(), pay()])).sort()).toEqual([false, true]);
    expect((await balanceOf(alice)).bought).toBe(500);
  });

  it('増減の記録を全部足すと、いまの残高になる', async () => {
    await give(aliceId, 333);
    for (const usd of [123_456, 1, 999_999]) await finish((await start()).key, usd);
    const { rows } = await database.pool.query(
      'select sum(yen)::float8 / 1000000 as yen from account.entries where person_id = $1',
      [aliceId],
    );
    expect(rows[0].yen).toBeCloseTo((await balanceOf(alice)).yen, 6);
  });

  it('記録を残さずに残高が書き換えられたら、1日1回の確かめで、運営する人に知らせる', async () => {
    const alarms = vi.spyOn(log, 'error').mockClear();
    await give(aliceId, 2_000);
    await finish((await start()).key, 123_456);
    await purgeExpired(database.db);
    expect(alarms).not.toHaveBeenCalled();

    await database.pool.query(
      'update account.credits set remaining = amount where person_id = $1',
      [aliceId],
    );
    await purgeExpired(database.db);
    expect(alarms).toHaveBeenCalledExactlyOnceWith(
      { alarm: 'balance', mismatches: 1 },
      expect.stringContaining('1件'),
    );
    alarms.mockRestore();
  });

  it('価格を変えても、始めたときの価格で引く', async () => {
    const { key } = await start();
    await database.pool.query("update account.jobs set price = 200 where state = 'held'");
    await finish(key, 1_000_000);
    expect((await balanceOf(alice)).yen).toBe(1_050);
  });
});

describe('自動で動くAIの上限', () => {
  const limit = (yen: number, who = alice) =>
    call<AiAccount>(who, 'PUT', '/account/balance/auto-limit', { yen });
  /** 画面を通さずに、自動で1回、この額（円）まで動かそうとする。 */
  const auto = async (yen = 25) => {
    const held = await database.db.transaction((tx) =>
      hold(
        tx,
        { ...policyOf(asking.env), autoDailyUsd: 100 },
        {
          product: 'test',
          jobId: crypto.randomUUID(),
          personId: aliceId,
          use: 'agent',
          isAuto: true,
          maxUsd: yen * 4_000,
        },
      ),
    );
    return held.state === 'open' ? held.usd / 4_000 : held.state;
  };

  it('はじめは月500円まで。人が頼んだ分は数えず、先月の分も数えない', async () => {
    await spend(aliceId, 1);
    expect((await balanceOf(alice)).auto).toEqual({ limitYen: 500, usedYen: 0 });
    await spend(aliceId, 1.96, { isAuto: true });
    expect((await balanceOf(alice)).auto).toEqual({ limitYen: 500, usedYen: 490 });
    // 残りは10円。
    expect(await auto()).toBe(10);
    expect(await auto()).toBe('wait');
    await spend(aliceId, 0.01);
    await database.pool.query('delete from account.jobs where state = $1', ['held']);
    await database.pool.query("update account.jobs set created_at = now() - interval '32 days'");
    expect(await auto()).toBe(25);
  });

  it('上限は、0円から1万円まで、本人が決める。0円なら動かない', async () => {
    for (const yen of [-1, 10_001, 0.5]) await expectError(limit(yen), 400, 'bad_request');
    expect(await ok(limit(0))).toMatchObject({ auto: { limitYen: 0 } });
    expect(await auto()).toBe('auto');
    await ok(limit(10_000));
    expect(await auto()).toBe(25);
    expect((await balanceOf(bob)).auto.limitYen).toBe(500);
  });

  it('月の上限に達したことは、その月に1度だけ知らせる。上限を変えると、また知らせる', async () => {
    await ok(limit(10));
    await spend(aliceId, 0.04, { isAuto: true });
    expect(await notice()).toBeNull();
    expect(await auto()).toBe('auto');
    expect(await notice()).toBe('auto');
    await ok(call(alice, 'DELETE', '/account/notice/auto'));
    expect(await auto()).toBe('auto');
    expect(await notice()).toBeNull();
    await ok(limit(5));
    expect(await auto()).toBe('auto');
    expect(await notice()).toBe('auto');
  });

  it('残高が100円を切ると、自動では動かず、1度だけ知らせる。足すと、また動く', async () => {
    await leave(aliceId, 110);
    // 残しておく100円を超えた分までしか使わせない。
    expect(await auto()).toBe(10);
    await database.pool.query('delete from account.jobs');
    expect(await notice()).toBeNull();
    await spend(aliceId, 0.06);
    expect(await notice()).toBe('low');
    expect(await auto()).toBe('reserve');
    await ok(call(alice, 'DELETE', '/account/notice/low'));
    await spend(aliceId, 0.06);
    expect(await notice()).toBeNull();

    await give(aliceId, 500);
    expect(await auto()).toBe(25);
    await leave(aliceId, 20);
    expect(await auto()).toBe('reserve');
    expect(await notice()).toBe('low');
  });
});

describe('残高を使わないサーバー', () => {
  const env = { AI_YEN_PER_USD: undefined, AI_MONTHLY_USD: 5 };
  const view = (who: Person, api: ReturnType<typeof startApi>) =>
    ok(call<AiAccount>(who, 'GET', '/account/balance', undefined, api));

  it('1人が1か月に使える量だけを決める。退会して登録し直しても、使った分は戻らない', async () => {
    const api = startApi({}, env);
    const config = await ok(call<{ usesBalance: boolean }>(null, 'GET', '/config', undefined, api));
    expect(config.usesBalance).toBe(false);
    const id = await join(carol);
    const own = { ...asking.env, ...env };
    await spend(id, 4, { env: own });
    expect(await view(carol, api)).toEqual({
      kind: 'allowance',
      used: 0.8,
      resetsAt: expect.any(String),
    });
    await ok(ask(carol, api));
    await work(database.db, scripted(['はい']), lastRun());

    await ok(call(carol, 'DELETE', '/account', undefined, api));
    await join(carol);
    expect((await view(carol, api)) as { used: number }).toMatchObject({
      used: expect.closeTo(0.8, 2),
    });
    await spend((await ok(call<Me>(carol, 'POST', '/session'))).id, 0.95, { env: own });
    const refused = await ask(carol, api);
    expect(refused).toMatchObject({ status: 429, body: { error: { code: 'ai_limit' } } });
    expect(JSON.stringify(refused.body)).not.toContain('残高');
    await ok(ask(bob, api));
  });
});
