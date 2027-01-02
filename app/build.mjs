import { readFile, rm } from 'node:fs/promises';
import { build } from 'esbuild';

const { dependencies } = JSON.parse(await readFile('package.json', 'utf8'));

await rm('dist', { recursive: true, force: true });
await build({
  // srcと同じ配置で出す。jobs/migrateは、どちらからも ../../migrations を読む。
  entryPoints: [
    'src/server.ts',
    'src/sync-server.ts',
    'src/worker.ts',
    'src/admin-server.ts',
    'src/jobs/migrate.ts',
    'src/jobs/purge.ts',
  ],
  conditions: ['production'],
  outdir: 'dist',
  outbase: 'src',
  bundle: true,
  splitting: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  // まとめるのは自分たちのコードだけ。Google Cloudのライブラリは、自分の置き場所から
  // ファイルを読むので、まとめると本番でだけ動かなくなる。
  external: Object.keys(dependencies).filter((name) => !name.startsWith('@brainoid/')),
  logLevel: 'warning',
});
