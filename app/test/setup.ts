import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVerifier } from '@brainoid/account-api';
import type { AiAccount, AiBalance, CreditKind } from '@brainoid/account-contract';
import type { Limits } from '@brainoid/account-core';
import {
  createClientFinder,
  ensureAccount,
  grant,
  hold,
  type Login,
  openLogin,
  policyOf,
  settle,
  startSession,
} from '@brainoid/account-core';
import {
  type AdminEnv,
  createAdminApp,
  createOperatorVerifier,
  parseAdminEnv,
} from '@brainoid/admin-api';
import { type OpenedDrive, openDrive } from '@brainoid/drive-core';
import type { ProjectSummary } from '@brainoid/notes-contract';
import type { AskingDependencies } from '@brainoid/notes-core';
import { parseMarkdown, takeFacts, withoutTaken } from '@brainoid/notes-document';
import { type Bytes, createDocument } from '@brainoid/notes-document/server';
import { PERSON_HEADER, type Product } from '@brainoid/shared-contract';
import { type DatabaseHandle, openDatabase } from '@brainoid/shared-server';
import { exportJWK, generateKeyPair, type JWTVerifyGetKey, SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { IAP_HEADER, IAP_ISSUER } from '../../admin/api/src/iap.ts';
import { parseServerEnv, type ServerEnv } from '../src/parts/env.ts';
import { runMigrations } from '../src/parts/migrations.ts';
import { purgeExpired } from '../src/parts/purging.ts';
import { createApp } from '../src/parts/site.ts';
import { driveSettings } from '../src/parts/storage.ts';

export const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://brainoid:brainoid@127.0.0.1:5432/brainoid_test';
export const PROJECT_ID = 'test-project';
export const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

const signing = await generateKeyPair('RS256');
export const otherKey = (await generateKeyPair('RS256')).privateKey;
export const publicJwk = await exportJWK(signing.publicKey);
const keys: JWTVerifyGetKey = async () => signing.publicKey;

export interface Person {
  uid: string;
  name: string;
  email: string;
  /** ログインに使ったサービス。省くとGoogle。ほかのサービスのメールアドレスは、確かめられていない。 */
  provider?: 'github.com';
}
const person = (name: string): Person => ({
  uid: `uid-${name}`,
  name,
  email: `${name}@example.com`,
});
/** aliceだけが許可リストに入っていて、運営する人でもある。ほかの人は招待かクーポンが要る。 */
export const alice = person('alice');
export const bob = person('bob');
export const carol = person('carol');

/** 同じメールアドレスの、別のアカウント。GitHubでログインする。 */
export const viaGitHub = (who: Person): Person => ({
  ...who,
  uid: `${who.uid}-github`,
  provider: 'github.com',
});

export function signToken(
  who: Person,
  overrides: Record<string, unknown> = {},
  key = signing.privateKey,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    // 同じ人でも、毎回、別のログインになるようにする。
    jti: crypto.randomUUID(),
    sub: who.uid,
    email: who.email,
    email_verified: !who.provider,
    firebase: { sign_in_provider: who.provider ?? 'google.com' },
    name: who.name,
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    iat: now - 10,
    auth_time: now - 10,
    exp: now + 3600,
    ...overrides,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .sign(key);
}

export const verify = createVerifier({
  projectId: PROJECT_ID,
  keys,
  providers: ['google', 'github'],
});

// ---- ログイン ----

/** 製品ごとのアドレス。設定を省いたときの値（app/src/parts/env.ts）。 */
export const URLS: Record<Product, string> = {
  notes: 'http://localhost:5173',
  account: 'http://account.localhost:5173',
  drive: 'http://drive.localhost:5173',
};

/** Accountの画面でログインしたことにする。画面を通した本物の流れは、login.test.tsで確かめる。 */
export async function logIn(token: string): Promise<Login> {
  const identity = await verify(token);
  const { loginId } = await openLogin(database.db, identity, '試験');
  return { ...identity, loginId };
}

const screens = new Map<string, Promise<Record<string, string>>>();

/** ログインしている画面が、いつも付けるもの。同じ通行証は、同じログインとして扱う。 */
function headersFor(token: string): Promise<Record<string, string>> {
  const open = async () => {
    const { uid, loginId } = await logIn(token);
    const product = (name: Product) => startSession(database.db, loginId, name);
    return {
      [PERSON_HEADER]: uid,
      notes: await product('notes'),
      account: await product('account'),
      drive: await product('drive'),
    };
  };
  // 通行証がおかしければ、ログインしていない人と同じになる。
  const screen =
    screens.get(token) ??
    open().catch(() => ({ notes: 'broken', account: 'broken', drive: 'broken' }));
  screens.set(token, screen);
  return screen;
}

/** その問い合わせに答える製品。 */
const productFor = (path: string): Product =>
  path.startsWith('/api/account') ? 'account' : path.startsWith('/api/files') ? 'drive' : 'notes';

/** 試験では、署名した通行証を Authorization に入れて渡す。ここで、本物の画面と同じ形に替える。 */
function withLogins(api: ReturnType<typeof createApp>): ReturnType<typeof createApp> {
  const request = api.request.bind(api);
  api.request = async (path, init, ...rest) => {
    if (typeof path !== 'string' || !path.startsWith('/')) return request(path, init, ...rest);
    const product = productFor(path);
    const headers = new Headers(init?.headers);
    const token = headers.get('Authorization')?.slice('Bearer '.length);
    headers.delete('Authorization');
    if (token) {
      const { [PERSON_HEADER]: uid, [product]: cookie } = await headersFor(token);
      headers.set(PERSON_HEADER, uid ?? 'nobody');
      headers.set('Cookie', `brainoid-login=${cookie}`);
    }
    return request(URLS[product] + path, { ...init, headers }, ...rest);
  };
  return api;
}

// ---- 管理画面 ----

export const ADMIN_URL = 'http://admin.localhost:5173';
const IAP_AUDIENCE = '/projects/123456789/locations/asia-northeast1/services/brainoid-admin';
const entrance = await generateKeyPair('ES256');
export const otherEntranceKey = (await generateKeyPair('ES256')).privateKey;

/** 管理画面の入口が、通した人に付ける証明書。 */
export function passEntrance(
  email: string,
  overrides: Record<string, unknown> = {},
  key = entrance.privateKey,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    sub: `accounts.google.com:${email}`,
    email,
    iss: IAP_ISSUER,
    aud: IAP_AUDIENCE,
    iat: now - 10,
    exp: now + 590,
    ...overrides,
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'test' })
    .sign(key);
}

export const startAdmin = (env: Partial<AdminEnv> = {}) =>
  createAdminApp({
    db: database.db,
    env: {
      ...parseAdminEnv({
        NODE_ENV: 'test',
        ADMIN_EMAILS: 'Alice@example.com',
        ...PRICING,
      }),
      ...env,
    },
    verify: createOperatorVerifier({
      audience: IAP_AUDIENCE,
      keys: async () => entrance.publicKey,
    }),
  });

/** 管理画面のAPIを、aliceとして呼ぶ。だれが使えるかは、admin.test.tsで確かめる。 */
export async function manage<T = { error: { code: string; message: string } }>(
  method: string,
  path: string,
  body?: unknown,
  api = startAdmin(),
): Promise<Reply<T>> {
  const headers = new Headers({ [IAP_HEADER]: await passEntrance(alice.email) });
  return read(await api.request(`${ADMIN_URL}/api${path}`, withBody({ method, headers }, body)));
}

const plenty = { burst: 1e12, perSecond: 1e9 };
/** 届かない上限。上限そのものは、limits.test.tsで確かめる。 */
export const NO_LIMITS: Limits = {
  visitor: plenty,
  signup: plenty,
  guess: plenty,
  request: plenty,
  change: plenty,
  requestsAtOnce: 1_000,
  requestsWaiting: 1_000,
  work: plenty,
  connect: plenty,
  openingAtOnce: 1_000,
  connectionsPerPerson: 1_000,
  syncTraffic: plenty,
  dailyBytes: 1e15,
};

/** お試しの1,250円は、定価の5ドル分。 */
const PRICING = { AI_YEN_PER_USD: '250', AI_TRIAL_YEN: '1250', STORAGE_GB_WITH_PLUS: '30' };

export let database: DatabaseHandle;
/** AIに渡された仕事。failsをtrueにすると、渡せなくなる。 */
export const queue = { runs: [] as string[], fails: false };
let app: ReturnType<typeof createApp>;
/** ファイルの置き場。試験のあいだだけの、このPCの中のフォルダ。 */
export let files: OpenedDrive;
export let folder: string;
/** 外部のアプリが、自分のサイトに置いている説明。試験では、外にはつながない。 */
export const descriptions = new Map<string, unknown>();
const findClient = createClientFinder(async ({ href }) => descriptions.get(href));
/** APIと同じ設定。時刻の見回りや、AIのサーバーを、試験から直接動かすときに使う。 */
export let asking: AskingDependencies & { env: ServerEnv };

export function useApi(): void {
  beforeAll(async () => {
    database = await openDatabase({ DATABASE_URL, DB_POOL_MAX: 5 });
    await runMigrations(database.pool, MIGRATIONS);
    const env = parseServerEnv({
      NODE_ENV: 'test',
      AUTH_PROJECT_ID: PROJECT_ID,
      AUTH_API_KEY: 'key',
      AUTH_DOMAIN: `${PROJECT_ID}.firebaseapp.com`,
      SIGN_IN_PROVIDERS: 'google,github',
      ALLOWED_EMAILS: ' Alice@Example.com , ',
      ADMIN_EMAILS: 'Alice@example.com',
      SYNC_URL: 'ws://localhost:3001/sync',
      ...PRICING,
    });
    asking = {
      db: database.db,
      env,
      async enqueue({ id }) {
        if (queue.fails) throw new Error('列に入れられません');
        queue.runs.push(id);
      },
    };
    folder = await mkdtemp(join(tmpdir(), 'brainoid-files-'));
    files = openDrive(driveSettings({ ...env, FILES_DIR: folder })) as OpenedDrive;
    app = withLogins(
      createApp({ ...asking, env, files, verify, findClient, limits: NO_LIMITS, pausesFreshMs: 0 }),
    );
  });
  beforeEach(async () => {
    Object.assign(queue, { runs: [], fails: false });
    screens.clear();
    // 断った時間は、返事のあとで数える。前の試験の分がまだ終わっていなくても、互いに待ち合わないように、先に押さえる。
    await database.pool.query(
      `truncate daily_refusals, users, projects, daily_writing, retired_usernames, drive.files,
       account.accounts, account.coupons, account.logins, account.connections cascade`,
    );
  });
  afterAll(async () => {
    await database.close();
    await rm(folder, { recursive: true, force: true });
  });
}

/** 上限や設定を変えたAPIを、もう1つ用意する。渡すのは、変えるものだけでよい。 */
export const startApi = (limits: Partial<Limits>, env: Partial<ServerEnv> = {}) =>
  withLogins(
    createApp({
      ...asking,
      env: { ...asking.env, ...env },
      verify,
      findClient,
      limits: { ...NO_LIMITS, ...limits },
      pausesFreshMs: 0,
    }),
  );

/** 1日1回の片付けを、この時刻に動かす。 */
export const purge = (now?: Date) => purgeExpired(database.db, asking.env, now);

export interface Reply<T> {
  status: number;
  body: T;
}

/** APIを1回呼ぶ。whoがnullならログインしていない人として呼ぶ。設定を変えたAPIは、startApiで用意して渡す。 */
export async function call<T = { error: { code: string; message: string } }>(
  who: Person | null,
  method: string,
  path: string,
  body?: unknown,
  api = app,
): Promise<Reply<T>> {
  const headers = new Headers();
  if (who) headers.set('Authorization', `Bearer ${await signToken(who)}`);
  return read(await api.request(`/api${path}`, withBody({ method, headers }, body)));
}

function withBody(init: { method: string; headers: Headers }, body: unknown): RequestInit {
  if (body === undefined) return init;
  init.headers.set('Content-Type', 'application/json');
  return { ...init, body: JSON.stringify(body) };
}

async function read<T>(response: Response): Promise<Reply<T>> {
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
}

export async function callWithToken(token: string, path = '/session', method = 'POST') {
  const response = await app.request(`/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  });
  return { status: response.status, body: (await response.json()) as { error?: { code: string } } };
}

export const rawRequest = (path: string, init?: RequestInit) => app.request(path, init);

export async function ok<T>(reply: Promise<Reply<T>>): Promise<T> {
  const { status, body } = await reply;
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body;
}

/** 使い方のノートも入っていない、空のプロジェクト。 */
export async function createBlankProject(who: Person, name: string): Promise<ProjectSummary> {
  const project = await ok(call<ProjectSummary>(who, 'POST', '/projects', { name }));
  await database.pool.query('delete from notes where project_id = $1', [project.id]);
  return project;
}

export async function expectError(reply: Promise<Reply<unknown>>, status: number, code: string) {
  expect(await reply).toMatchObject({ status, body: { error: { code } } });
}

/** Markdownから本文を作る。「著者:: [[宮沢賢治]]」と書いた行は、画面で打ったときと同じように、欄に入れる。 */
export function documentOf(markdown: string): Bytes {
  const lines = parseMarkdown(markdown);
  const found = takeFacts(lines);
  return createDocument(withoutTaken(lines, found), found.facts);
}

// ---- AIの残高 ----

export async function balanceOf(who: Person, api = app): Promise<AiBalance> {
  const account = await ok(call<AiAccount>(who, 'GET', '/account/balance', undefined, api));
  if (account.kind !== 'balance') throw new Error('残高を使わないサーバーです');
  return account;
}

/** 残高を足す。省くと、もらった残高。 */
export async function give(
  personId: string,
  yen: number,
  kind: CreditKind = 'gift',
): Promise<void> {
  await ensureAccount(asking.db, asking.env, personId);
  await grant(asking.db, { personId, kind, yen });
}

/** AIを、この額（ドル）だけ使ったことにする。残高から引く。 */
export async function spend(
  personId: string,
  dollars: number,
  { isAuto = false, env = asking.env } = {},
): Promise<void> {
  const key = { product: 'notes', jobId: crypto.randomUUID() };
  const usd = Math.round(dollars * 1_000_000);
  // 1日や全員の上限は、ここでは見ない。
  const policy = {
    ...policyOf(env),
    autoDailyUsd: 1e6,
    totalMonthlyUsd: 1e6,
    trialMonthlyUsd: 1e6,
  };
  await asking.db.transaction(async (tx) => {
    await ensureAccount(tx, env, personId);
    const held = await hold(tx, policy, { ...key, personId, use: 'ask', isAuto, maxUsd: usd });
    if (held.state !== 'open' || held.usd !== usd) {
      throw new Error(`使ったことにできません：${JSON.stringify(held)}`);
    }
    await settle(tx, key, usd);
  });
}

/** ほかの残高がない人の残高を、この額（円）にする。はじめは1,250円ある。 */
export async function leave(personId: string, yen: number): Promise<void> {
  await ensureAccount(asking.db, asking.env, personId);
  await database.pool.query('update account.credits set remaining = $2 where person_id = $1', [
    personId,
    yen * 1_000_000,
  ]);
}
