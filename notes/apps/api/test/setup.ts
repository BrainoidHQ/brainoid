import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProjectSummary } from '@brainoid/contract';
import { parseMarkdown, takeFacts, withoutTaken } from '@brainoid/document';
import { type Bytes, createDocument } from '@brainoid/document/server';
import { type OpenedDrive, openDrive } from '@brainoid/drive';
import { exportJWK, generateKeyPair, type JWTVerifyGetKey, SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import type { AskingDependencies } from '../src/ai/runs.ts';
import { createVerifier } from '../src/auth/verify.ts';
import { type DatabaseHandle, openDatabase } from '../src/db/client.ts';
import { runMigrations } from '../src/db/migrate.ts';
import { parseServerEnv, type ServerEnv } from '../src/env.ts';
import { createApp } from '../src/http/app.ts';
import type { Limits } from '../src/limits/limits.ts';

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

const plenty = { burst: 1e12, perSecond: 1e9 };
/** 届かない上限。上限そのものは、limits.test.tsで確かめる。 */
export const NO_LIMITS: Limits = {
  visitor: plenty,
  signup: plenty,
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

export let database: DatabaseHandle;
/** AIに渡された仕事。failsをtrueにすると、渡せなくなる。 */
export const queue = { runs: [] as string[], fails: false };
let app: ReturnType<typeof createApp>;
/** ファイルの置き場。試験のあいだだけの、このPCの中のフォルダ。 */
export let files: OpenedDrive;
export let folder: string;
/** APIと同じ設定。時刻の見回りや、AIのサーバーを、試験から直接動かすときに使う。 */
export let asking: AskingDependencies;

export function useApi(): void {
  beforeAll(async () => {
    database = await openDatabase({ DATABASE_URL, DB_POOL_MAX: 5 });
    await runMigrations(database.pool, MIGRATIONS);
    const env = parseServerEnv({
      NODE_ENV: 'test',
      AUTH_PROJECT_ID: PROJECT_ID,
      AUTH_API_KEY: 'key',
      AUTH_DOMAIN: `${PROJECT_ID}.firebaseapp.com`,
      ALLOWED_EMAILS: ' Alice@Example.com , ',
      ADMIN_EMAILS: 'Alice@example.com',
      SYNC_URL: 'ws://localhost:3001/sync',
      AI_FREE_MONTHLY_USD: '5',
      AI_PLAN_MONTHLY_USD: '20',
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
    files = openDrive({ folder }) as OpenedDrive;
    app = createApp({ ...asking, env, files, verify, limits: NO_LIMITS });
  });
  beforeEach(async () => {
    Object.assign(queue, { runs: [], fails: false });
    await database.pool.query(
      'truncate users, projects, coupons, daily_writing, withdrawn_costs, retired_usernames, drive.files cascade',
    );
  });
  afterAll(async () => {
    await database.close();
    await rm(folder, { recursive: true, force: true });
  });
}

/** 上限や設定を変えたAPIを、もう1つ用意する。渡すのは、変えるものだけでよい。 */
export const startApi = (limits: Partial<Limits>, env: Partial<ServerEnv> = {}) =>
  createApp({
    ...asking,
    env: { ...(asking.env as ServerEnv), ...env },
    verify,
    limits: { ...NO_LIMITS, ...limits },
  });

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
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await api.request(`/api${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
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
