import { readFile, rm } from 'node:fs/promises';
import { build } from 'esbuild';

const { dependencies } = JSON.parse(await readFile('package.json', 'utf8'));
// まとめるのは自分たちのコードだけ。Google Cloudのライブラリは、自分の置き場所からファイルを読むので、
// まとめると本番でだけ動かなくなる。製品が使うサーバーの部品は、この package.json の dependencies にも書く。
const external = Object.keys(dependencies).filter((name) => !name.startsWith('@brainoid/'));

await rm('dist', { recursive: true, force: true });
const { metafile } = await build({
  entryPoints: [
    'src/server.ts',
    'src/sync-server.ts',
    'src/worker.ts',
    'src/admin-server.ts',
    'src/migrate.ts',
    'src/purge.ts',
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
  external,
  metafile: true,
  logLevel: 'warning',
});

const swallowed = Object.keys(metafile.inputs).find((path) =>
  /node_modules\/(@google-cloud\/|google-|gcp-)/.test(path),
);
if (swallowed) {
  throw new Error(`${swallowed} の部品を、app/package.json の dependencies に足してください`);
}
