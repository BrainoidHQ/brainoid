import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { PORTAL, WEBHOOK_SECRET } from './stripe-stand-in.ts';

export const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgres://brainoid:brainoid@127.0.0.1:5432/brainoid_e2e';

const AUTH_PORT = 9199;
const PORT = 8180;
export const SYNC_PORT = 8181;
export const WORKER_URL = 'http://127.0.0.1:8182';
const ADMIN_PORT = 8183;
export const STRIPE_PORT = 8184;
/** 製品ごとのアドレス。localhostの下の名前は、ブラウザが自分のコンピューターにつなぐ。 */
export const NOTES_URL = `http://localhost:${PORT}`;
export const ACCOUNT_URL = `http://account.localhost:${PORT}`;
export const DRIVE_URL = `http://drive.localhost:${PORT}`;
const URLS = { NOTES_URL, ACCOUNT_URL, DRIVE_URL };
/** 管理画面だけは、別のサーバーが答える。入口（IAP）はないので、いつもaliceが使っていることになる。 */
export const ADMIN_URL = `http://admin.localhost:${ADMIN_PORT}`;
/** Nodeからは、localhostの下の名前につなげない。 */
export const ADMIN_SERVER = `http://127.0.0.1:${ADMIN_PORT}`;

const shared = {
  DATABASE_URL,
  SIGN_IN_PROVIDERS: 'google,github',
  LOG_LEVEL: 'warn',
};
/** 認証の代役が覚えている人の一覧。 */
export const AUTH_ACCOUNTS_URL = `http://127.0.0.1:${AUTH_PORT}/emulator/v1/projects/demo-brainoid/accounts`;
/** 定価の1ドル分を250円とする。お試しは、試験の途中で使い切らない額にする。 */
const PRICING = { AI_YEN_PER_USD: '250', AI_TRIAL_YEN: '1250', STORAGE_GB_WITH_PLUS: '30' };
/** Stripeは代役（payments.e2e.ts が動かす）。 */
const STRIPE = {
  STRIPE_API_URL: `http://127.0.0.1:${STRIPE_PORT}`,
  STRIPE_SECRET_KEY: 'rk_test_stand_in',
};
/** まだ出していない機能も試す。 */
const FEATURES = { AI_TIDYING: 'on' };
/** 録音と画像の置き場。受け取るサーバーと、録音を文字にするワーカーで共有する。 */
export const FILES_DIR = join(tmpdir(), 'brainoid-e2e-files');
/** 使い始める前に、同意してもらう規約。 */
export const TERMS = {
  version: '2026-01-15',
  url: 'https://example.com/terms',
  privacyUrl: 'https://example.com/privacy',
  points: ['18歳以上の人だけが使えます'],
  changes: '料金の決まりを足しました',
};
const ADMINS = { ADMIN_EMAILS: 'alice@example.com', CONTACT_EMAIL: 'support@example.com' };
/** 試験の中で同期サーバーを止めて、起こし直せるようにする。 */
export const SYNC_ENV = { ...shared, PORT: String(SYNC_PORT) };

export default defineConfig({
  // 製品ごとの試験は、それぞれの製品の test/browser にある。
  testDir: '../..',
  testMatch: '*/test/browser/**/*.e2e.ts',
  // 1つのデータベースと認証を共有するので、順に走らせる。
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: NOTES_URL,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    trace: 'retain-on-failure',
    launchOptions: process.env.E2E_BROWSER ? { executablePath: process.env.E2E_BROWSER } : {},
  },
  // 本番と同じ、組み立て済みのファイルを動かす。先に pnpm build が必要。
  webServer: [
    {
      command: `pnpm exec firebase emulators:start --only auth --project demo-brainoid --config app/test/firebase.json`,
      cwd: '../..',
      url: `http://127.0.0.1:${AUTH_PORT}`,
      timeout: 60_000,
    },
    {
      command: 'node dist/migrate.js && node dist/server.js',
      cwd: '..',
      url: `http://127.0.0.1:${PORT}/api/ready`,
      timeout: 30_000,
      env: {
        ...shared,
        PORT: String(PORT),
        ...URLS,
        AUTH_PROJECT_ID: 'demo-brainoid',
        AUTH_EMULATOR_URL: `http://127.0.0.1:${AUTH_PORT}`,
        AUTH_API_KEY: 'demo-key',
        AUTH_DOMAIN: 'demo-brainoid.firebaseapp.com',
        SYNC_URL: `ws://127.0.0.1:${SYNC_PORT}/sync`,
        WORKER_URL,
        ALLOWED_EMAILS: 'alice@example.com',
        ...ADMINS,
        TERMS: JSON.stringify([TERMS]),
        ...PRICING,
        ...STRIPE,
        STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
        STRIPE_PORTAL: PORTAL,
        DISCLOSURE_URL: 'https://example.com/tokushoho',
        ...FEATURES,
        FILES_DIR,
        // 同じ人が、続けていくつものプロジェクトを作る。
        LIMITS_SCALE: '10',
        WEB_DIST: 'pages/dist',
      },
    },
    {
      // AIは代役。外にはつながない。
      command: 'node dist/worker.js',
      cwd: '..',
      url: `${WORKER_URL}/health`,
      timeout: 30_000,
      env: {
        DATABASE_URL,
        LOG_LEVEL: 'error',
        PORT: new URL(WORKER_URL).port,
        WORKER_URL,
        AI_PROVIDER: 'stand-in',
        ...PRICING,
        ...FEATURES,
        FILES_DIR,
      },
    },
    {
      command: 'node dist/admin-server.js',
      cwd: '..',
      url: `${ADMIN_SERVER}/api/health`,
      timeout: 30_000,
      env: {
        DATABASE_URL,
        LOG_LEVEL: 'warn',
        PORT: String(ADMIN_PORT),
        ADMIN_URL,
        ...URLS,
        ...ADMINS,
        ...PRICING,
        ...STRIPE,
        WEB_DIST: 'pages/dist',
      },
    },
  ],
});
