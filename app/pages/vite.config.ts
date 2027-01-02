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

/** 管理画面のサーバーへ回すために、手元でだけ付ける目印。 */
const ADMIN_API = '/to-admin';

/** 手元の開発でも、本番と同じく、アドレスごとの画面を出す。管理画面のアドレスだけは、別のサーバーが答える。 */
function pageByAddress(): Plugin {
  return {
    name: 'page-by-address',
    configureServer({ middlewares }) {
      middlewares.use((request, _response, next) => {
        const place = request.headers.host?.match(/^(account|admin|drive)\./)?.[1];
        const isPage = request.headers.accept?.includes('text/html');
        if (place && isPage) request.url = `/${place}.html`;
        else if (place === 'admin' && request.url?.startsWith('/api/')) {
          request.url = ADMIN_API + request.url;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [pageByAddress(), react(), precompress()],
  // アドレスはそのまま渡す。APIは、それを見て、どの製品として答えるかを決める。
  server: {
    proxy: {
      ...Object.fromEntries(
        ['/api', '/mcp', '/.well-known'].map((path) => [
          path,
          { target: 'http://127.0.0.1:8080', changeOrigin: false },
        ]),
      ),
      [ADMIN_API]: {
        target: 'http://127.0.0.1:8083',
        changeOrigin: false,
        rewrite: (path) => path.slice(ADMIN_API.length),
      },
    },
  },
  build: {
    sourcemap: false,
    rolldownOptions: { input: ['index.html', 'account.html', 'admin.html', 'drive.html'] },
  },
});
