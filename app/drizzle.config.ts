import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  // migrationは、ほかのパッケージの表の分も、まとめてここに作る。
  schema: [
    './src/db/schema.ts',
    '../../../drive/core/src/schema.ts',
    '../../../account/core/src/schema.ts',
  ],
  out: './migrations',
  casing: 'snake_case',
});
