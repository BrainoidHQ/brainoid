import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 1つの試験用データベースを共有するので、ファイルは順に走らせる。
    fileParallelism: false,
    env: { LOG_LEVEL: 'silent' },
  },
});
