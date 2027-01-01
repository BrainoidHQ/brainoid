import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { PORTAL, WEBHOOK_SECRET } from '../apps/api/test/stripe-stand-in.ts';

export const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgres://brainoid:brainoid@127.0.0.1:5432/brainoid_e2e';

const AUTH_PORT = 9199;
const PORT = 8180;
export const SYNC_PORT = 8181;
export const WORKER_URL = 'http://127.0.0.1:8182';
export const STRIPE_PORT = 8183;
export const APP_URL = `http://127.0.0.1:${PORT}`;

const shared = {
  DATABASE_URL,
  AUTH_PROJECT_ID: 'demo-brainoid',
  AUTH_EMULATOR_URL: `http://127.0.0.1:${AUTH_PORT}`,
  SIGN_IN_PROVIDERS: 'google,github',
  LOG_LEVEL: 'warn',
};
/** 認証の代役が覚えている人の一覧。 */
export const AUTH_ACCOUNTS_URL = `http://127.0.0.1:${AUTH_PORT}/emulator/v1/projects/demo-brainoid/accounts`;
/** 無料プランのままでも、試験の途中で使い切らないようにする。 */
const LIMITS = { AI_FREE_MONTHLY_USD: '5', AI_PLAN_MONTHLY_USD: '50' };
/** 録音の置き場。録音を受け取るサーバーと、文字にするワーカーで共有する。 */
const FILES_DIR = join(tmpdir(), 'brainoid-e2e-files');
/** 使い始める前に、同意してもらう規約。 */
export const TERMS = {
  version: '2026-01-15',
  url: 'https://example.com/terms',
  privacyUrl: 'https://example.com/privacy',
  points: ['18歳以上の人だけが使えます'],
  changes: '料金の決まりを足しました',
};
/** 試験の中で同期サーバーを止めて、起こし直せるようにする。 */
export const SYNC_ENV = { ...shared, PORT: String(SYNC_PORT) };

export default defineConfig({
  testMatch: '*.e2e.ts',
  // 1つのデータベースと認証を共有するので、順に走らせる。
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: APP_URL,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    trace: 'retain-on-failure',
    launchOptions: process.env.E2E_BROWSER ? { executablePath: process.env.E2E_BROWSER } : {},
  },
  // 本番と同じ、組み立て済みのファイルを動かす。先に pnpm build が必要。
  webServer: [
    {
      command: `pnpm exec firebase emulators:start --only auth --project demo-brainoid --config e2e/firebase.json`,
      cwd: '..',
      url: `http://127.0.0.1:${AUTH_PORT}`,
      timeout: 60_000,
    },
    {
      command: 'node apps/api/dist/jobs/migrate.js && node apps/api/dist/server.js',
      cwd: '..',
      url: `${APP_URL}/api/ready`,
      timeout: 30_000,
      env: {
        ...shared,
        PORT: String(PORT),
        AUTH_API_KEY: 'demo-key',
        AUTH_DOMAIN: 'demo-brainoid.firebaseapp.com',
        SYNC_URL: `ws://127.0.0.1:${SYNC_PORT}/sync`,
        WORKER_URL,
        ALLOWED_EMAILS: 'alice@example.com',
        ADMIN_EMAILS: 'alice@example.com',
        CONTACT_EMAIL: 'support@example.com',
        TERMS: JSON.stringify([TERMS]),
        ...LIMITS,
        FILES_DIR,
        // 同じ人が、続けていくつものプロジェクトを作る。
        LIMITS_SCALE: '10',
        // Stripeは代役（payments.e2e.tsが動かす）。
        APP_URL,
        STRIPE_API_URL: `http://127.0.0.1:${STRIPE_PORT}`,
        STRIPE_SECRET_KEY: 'rk_test_stand_in',
        STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
        STRIPE_PORTAL: PORTAL,
        AI_PLAN_YEN: '980',
        DISCLOSURE_URL: 'https://example.com/tokushoho',
        WEB_DIST: 'apps/web/dist',
      },
    },
    {
      // AIは代役。外にはつながない。
      command: 'node apps/api/dist/worker.js',
      cwd: '..',
      url: `${WORKER_URL}/health`,
      timeout: 30_000,
      env: {
        DATABASE_URL,
        LOG_LEVEL: 'error',
        PORT: new URL(WORKER_URL).port,
        WORKER_URL,
        AI_PROVIDER: 'stand-in',
        ...LIMITS,
        FILES_DIR,
      },
    },
  ],
});
