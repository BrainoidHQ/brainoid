import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Env, Hono } from 'hono';
import { AppError } from './errors.ts';

/** 決まったURLで配るファイル。 */
const FILES = ['/favicon.svg', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];

/**
 * 画面のファイルを配る。APIと同じイメージに入れるので、画面とAPIの版がずれず、
 * 前の版に戻すときも一緒に戻る。CDNを前に置けば、そのままキャッシュされる。
 */
export function serveWeb<E extends Env>(app: Hono<E>, directory: string): void {
  const root = resolve(directory);
  const page = readFileSync(join(root, 'index.html'), 'utf8');

  app.use(
    '/assets/*',
    serveStatic({
      root,
      precompressed: true,
      // ファイル名に内容のハッシュが入っているので、二度と変わらない。
      onFound: (_path, c) => c.header('Cache-Control', 'public, max-age=31536000, immutable'),
    }),
    // 古い画面が古いファイルを探しに来たとき、HTMLを返して混乱させない。
    () => {
      throw new AppError('not_found', 'ファイルがありません');
    },
  );
  for (const path of FILES) app.get(path, serveStatic({ root }));

  // それ以外のURLは画面側で振り分ける。
  app.get('*', (c) => {
    c.header('Cache-Control', 'no-cache');
    return c.html(page);
  });
}
