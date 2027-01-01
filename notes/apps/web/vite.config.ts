import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, gzip } from 'node:zlib';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** 配るときに毎回圧縮しなくて済むよう、組み立てるときに圧縮しておく。 */
function precompress(): Plugin {
  return {
    name: 'precompress',
    apply: 'build',
    async writeBundle({ dir }) {
      const assets = join(dir ?? 'dist', 'assets');
      for (const file of await readdir(assets)) {
        if (!/\.(js|css|svg)$/.test(file)) continue;
        const content = await readFile(join(assets, file));
        await writeFile(join(assets, `${file}.br`), await promisify(brotliCompress)(content));
        await writeFile(join(assets, `${file}.gz`), await promisify(gzip)(content));
      }
    },
  };
}

/** 手元の開発でも、本番と同じく、Accountの住所ではAccountの画面を出す。 */
function pageByAddress(): Plugin {
  return {
    name: 'page-by-address',
    configureServer({ middlewares }) {
      middlewares.use((request, _response, next) => {
        const isPage = request.headers.accept?.includes('text/html');
        if (isPage && request.headers.host?.startsWith('account.')) request.url = '/account.html';
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [pageByAddress(), react(), precompress()],
  // 住所はそのまま渡す。APIは、それを見て、どの製品として答えるかを決める。
  server: { proxy: { '/api': { target: 'http://127.0.0.1:8080', changeOrigin: false } } },
  build: { sourcemap: false, rolldownOptions: { input: ['index.html', 'account.html'] } },
});
