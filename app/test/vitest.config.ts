import { defineConfig } from 'vitest/config';

/** サーバーの試験。製品ごとの試験は、それぞれの製品の test/api にある。 */
export default defineConfig({
  root: '../..',
  test: {
    include: ['*/test/api/**/*.test.ts'],
    // 1つの試験用データベースを共有するので、ファイルは順に走らせる。
    fileParallelism: false,
    env: { LOG_LEVEL: 'silent' },
  },
});
