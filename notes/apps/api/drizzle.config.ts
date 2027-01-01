import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  // migrationは、ほかのパッケージの表の分も、まとめてここに作る。
  schema: [
    './src/db/schema.ts',
    '../../packages/drive/src/schema.ts',
    '../../packages/account/src/schema.ts',
  ],
  out: './migrations',
  casing: 'snake_case',
});
