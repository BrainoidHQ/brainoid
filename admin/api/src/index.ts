/** 運営する人だけが使う、管理画面のサーバー。どの製品の管理も、ここに集める。 */

export { createAdminApp } from './app.ts';
export { type AdminEnv, parseAdminEnv } from './env.ts';
export { createOperatorVerifier } from './iap.ts';
