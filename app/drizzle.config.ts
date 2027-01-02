import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  // 表は製品ごとに決め、表を変えるSQLは、まとめてここに作る。データベースは1つなので、順番も1つにする。
  schema: [
    '../account/core/src/schema.ts',
    '../drive/core/src/schema.ts',
    '../notes/core/src/schema.ts',
  ],
  out: './migrations',
  casing: 'snake_case',
});
