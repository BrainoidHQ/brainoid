import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { TYPE_NAME } from '@brainoid/contract';
import { createClaude } from '../../src/ai/claude.ts';
import { EFFORTS, type Effort, type Model, ModelError } from '../../src/ai/model.ts';
import { DOLLAR } from '../../src/ai/runs.ts';
import { readTidied, TOPIC_NAME } from '../../src/ai/tidying.ts';
import { parseWorkerEnv } from '../../src/env.ts';
import { CHECKS, SAMPLES, type Sample } from './samples.ts';
import { type Score, scoreOf, sourceOf } from './score.ts';

/**
 * 見本のノートを本物のモデルに整えさせて、正しさと費用を測る。1回で、Haikuなら10円ほどかかる。
 *
 *   pnpm --filter @brainoid/api eval:tidying --model claude-haiku-5-5 --effort low --out result.json
 *
 * ふつうはGoogle Cloudにつなぐ。`--via anthropic` を付けると、`ant auth login` でログインしたAnthropicにつなぐ。
 */

const { values: options } = parseArgs({
  options: {
    model: { type: 'string', default: 'claude-haiku-5-5' },
    effort: { type: 'string', default: 'low' },
    via: { type: 'string', default: 'google-cloud' },
    /** 名前の一部で、見本を絞る。 */
    only: { type: 'string', default: '' },
    /** 答えは毎回少し変わるので、同じ見本を何度も読ませて、ならして見る。 */
    times: { type: 'string', default: '1' },
    out: { type: 'string' },
  },
});
const effort = EFFORTS.find((one) => one === options.effort);
if (!effort) throw new Error(`--effort は、${EFFORTS.join('、')} のどれかにしてください`);

const model = connect(options.via, options.model);

function connect(via: string, name: string): Model {
  if (via === 'anthropic') {
    const location = process.env.AI_LOCATION ?? 'global';
    return createClaude({ provider: 'signed-in', model: name, location });
  }
  const env = parseWorkerEnv(process.env);
  if (via !== 'google-cloud' || env.AI_PROVIDER !== 'google-cloud') {
    throw new Error(
      'AI_PROVIDER=google-cloud と AI_PROJECT_ID を設定するか、--via anthropic を付けてください',
    );
  }
  return createClaude({
    provider: env.AI_PROVIDER,
    projectId: env.AI_PROJECT_ID,
    model: name,
    location: env.AI_LOCATION,
  });
}

const AT_ONCE = 5;
const LIMIT = 0.3 * DOLLAR;
const TIMEOUT_MS = 120_000;

interface Row extends Score {
  id: string;
  problem: string | null;
  cost: number;
  tokens: [input: number, output: number];
  refused: string[];
}

async function measure(sample: Sample, effort: Effort): Promise<Row> {
  const result = await readTidied(model, sourceOf(sample), {
    limit: LIMIT,
    effort,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    // 1件が断られても、ほかの結果は捨てない。
    explain: (error) => (error instanceof ModelError ? error.problem : null),
  });
  const { usage, cost, problem } = result;
  const tidied = result.problem === null ? result.tidied : { type: null, values: [], refused: [] };
  return {
    id: sample.id,
    problem,
    cost,
    tokens: [usage.input + usage.cacheWrite + usage.cacheRead, usage.output],
    refused: tidied.refused.map(({ name, value, quote }) => `${name}＝${value}（${quote}）`),
    ...scoreOf(sample, tidied),
  };
}

const samples = [...SAMPLES, ...CHECKS].filter(({ id }) => id.includes(options.only));
const waiting = Array.from({ length: Number(options.times) }, () => samples).flat();
const rows: Row[] = [];
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let sample = waiting.shift(); sample; sample = waiting.shift()) {
      rows.push(await measure(sample, effort));
    }
  }),
);
rows.sort((a, b) => a.id.localeCompare(b.id));

const percent = (part: number, whole: number) => `${((part / (whole || 1)) * 100).toFixed(1)}%`;
const sum = (read: (row: Row) => number) => rows.reduce((total, row) => total + read(row), 0);
const print = (line: string) => process.stdout.write(`${line}\n`);

for (const { id, problem, wrong, missed, refused } of rows) {
  if (!problem && !wrong.length && !missed.length) continue;
  print(`\n${id}${problem ? `（${problem}）` : ''}`);
  if (wrong.length) print(`  間違い：${wrong.join('　')}`);
  if (missed.length) print(`  入らなかった：${missed.join('　')}`);
  if (refused.length) print(`  確かめて外した：${refused.join('　')}`);
}
print(`\n${options.model}、effort ${effort}、見本 ${samples.length}件を${options.times}回`);
const isCheck = ({ id }: Row) => CHECKS.some((one) => one.id === id);
report('すべて', rows);
report('初めて見る見本（CHECKS）', rows.filter(isCheck));
report('型', rows, TYPE_NAME);
report('話題', rows, TOPIC_NAME);
print(`答えを読めなかったノート：${rows.filter((row) => row.problem).length}件`);
print(
  `1件あたり：$${(sum((row) => row.cost) / DOLLAR / rows.length).toFixed(5)}、入力${Math.round(sum((row) => row.tokens[0]) / rows.length)}、出力${Math.round(sum((row) => row.tokens[1]) / rows.length)}トークン`,
);
if (options.out) await writeFile(options.out, JSON.stringify(rows, null, 2));

/** 入れた値のうちの正しいものと、入れてほしい値のうちの入ったもの。 */
function report(label: string, of: readonly Row[], name = ''): void {
  const count = (key: keyof Score) =>
    of.flatMap((row) => row[key]).filter((one) => one.startsWith(name)).length;
  const [right, wrong, missed] = [count('right'), count('wrong'), count('missed')];
  const filled = right + wrong;
  print(
    `${label}：正しさ ${percent(right, filled)}（${filled}個のうち、間違い${wrong}個）、取りこぼし${missed}個`,
  );
}
