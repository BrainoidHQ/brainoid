// 製品どうしの境目を守る。「pnpm lint」とCIから動かす。決まりの理由は CONTRIBUTING.md の「Boundaries between products」。
//   node .github/check-boundaries.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

/** 左の製品は、右の製品を読み込める。逆はできない。製品を足したら、ここに書く。 */
const ORDER = ['admin', 'notes', 'drive', 'account'];
/** サーバーの入口になる部品。 */
const ENTRANCES = ['api', 'sync', 'worker'];

/** パッケージは、すべて <製品>/<役割> にある。組み立てる app だけは、製品の外にある。 */
const split = (path) => {
  const [product, role = 'app'] = path.split('/');
  return { product, role };
};
const isBelow = (from, to) => ORDER.indexOf(from) <= ORDER.indexOf(to);

/** from から to を読み込んでよいか。 */
function isAllowed(from, to) {
  // 試験は、どこでも見てよい。
  if (from.role === 'test') return true;
  if (to.role === 'test' || to.product === 'app') return false;
  if (from.product === 'app') return from.role === 'pages' ? to.role === 'web' : to.role !== 'web';
  if (from.product === 'shared') return to.product === 'shared' && to.role === 'contract';
  const isPage = from.role === 'web';
  if (to.product === 'shared') {
    if (to.role === 'contract') return true;
    return from.role !== 'contract' && from.role !== 'document' && (to.role === 'web') === isPage;
  }
  switch (to.role) {
    // 画面とサーバーは、どの製品の約束も読んでよい。約束と処理は、向きを守る。
    case 'contract':
      return isPage || ENTRANCES.includes(from.role) || isBelow(from.product, to.product);
    case 'document':
      return from.product === to.product && from.role !== 'contract';
    case 'core':
      if (ENTRANCES.includes(from.role)) return true;
      return from.role === 'core' && isBelow(from.product, to.product);
    case 'web':
      return isPage;
    // 入口どうしは読み込まない。あとから、別のサーバーに分けられるようにする。
    default:
      return false;
  }
}

const problems = [];
const list = (...patterns) =>
  execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', ...patterns], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter((path) => path && existsSync(path));

const packages = new Map(
  list('*/package.json').map((path) => {
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    return [manifest.name, { path: dirname(path), manifest }];
  }),
);

const versions = new Map();
const edges = new Map();
for (const [name, { path, manifest }] of packages) {
  const expected = `@brainoid/${path.replaceAll('/', '-')}`;
  if (name !== expected) problems.push(`${path}/package.json: 名前を ${expected} にしてください`);
  const used = { ...manifest.dependencies, ...manifest.devDependencies };
  edges.set(name, []);
  for (const [dependency, version] of Object.entries(used)) {
    const target = packages.get(dependency);
    if (!target) {
      const first = versions.get(dependency);
      if (!first) versions.set(dependency, { version, path });
      else if (first.version !== version) {
        problems.push(
          `${path}/package.json: ${dependency} の版が、${first.path} と違います（${version} と ${first.version}）`,
        );
      }
      continue;
    }
    edges.get(name).push(dependency);
    if (!isAllowed(split(path), split(target.path))) {
      problems.push(`${path}/package.json: ${path} は、${target.path} を読み込めません`);
    }
  }
}

/** 互いに読み込み合うと、どちらも1つだけでは動かせなくなる。 */
const done = new Set();
function visit(name, trail) {
  if (trail.includes(name)) {
    const circle = [...trail.slice(trail.indexOf(name)), name].map(
      (each) => packages.get(each).path,
    );
    problems.push(`互いに読み込み合っています：${circle.join(' → ')}`);
    return;
  }
  if (done.has(name)) return;
  for (const next of edges.get(name)) visit(next, [...trail, name]);
  done.add(name);
}
for (const name of packages.keys()) visit(name, []);

const places = [...packages.values()].map(({ path }) => path).sort((a, b) => b.length - a.length);
const homeOf = (file) => places.find((place) => file.startsWith(`${place}/`));
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"\n]+)\1/g;

for (const file of list('*.ts', '*.tsx', '*.mjs')) {
  const home = homeOf(file);
  if (!home) continue;
  const from = split(home);
  for (const [, , target] of readFileSync(file, 'utf8').matchAll(IMPORT)) {
    // 道で直に読むと、package.json にも、見せるものの一覧にも残らない。AIの腕前を測る道具（eval）は、試験と同じ扱い。
    if (target.startsWith('.') && from.role !== 'test' && !file.includes('/eval/')) {
      const resolved = normalize(join(dirname(file), target));
      if (homeOf(resolved) !== home) {
        problems.push(
          `${file}: ${target} は、ほかのパッケージの中にあります。パッケージの名前で読み込んでください`,
        );
      }
    }
    // 表は、持ち主の製品だけが読み書きする。
    const owner = target.match(/^@brainoid\/(\w+)-core\/schema$/)?.[1];
    if (owner && owner !== from.product && from.product !== 'app' && from.role !== 'test') {
      problems.push(`${file}: ${owner} の表は、${owner}/core の関数を通して使ってください`);
    }
  }
}

for (const problem of problems) {
  const [file] = problem.split(': ');
  console.error(process.env.CI ? `::error file=${file}::${problem}` : problem);
}
process.exit(problems.length > 0 ? 1 : 0);
