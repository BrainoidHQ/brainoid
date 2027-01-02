import { balanceShape, plusShape } from '@brainoid/account-core';
import { filesShape, withoutLocalFiles } from '@brainoid/drive-core';
import { askingShape, EFFORTS, withWholeQueue } from '@brainoid/notes-core';
import { serverShape } from '@brainoid/shared-server';
import { z } from 'zod';

/** AIのサーバーの設定。 */
export const workerSchema = z.object({
  ...serverShape,
  ...filesShape,
  ...plusShape,
  ...balanceShape,
  ...askingShape,
  /** 文字起こしのモデルと、動かす場所。AIの種類にかかわらず、Google Cloudのものを使う。 */
  TRANSCRIBE_MODEL: z.string().default('gemini-3.5-transcribe'),
  TRANSCRIBE_LOCATION: z.string().default('global'),
  /**
   * google-cloudは、GoogleのModel GardenにあるClaude。anthropicは、Anthropicと直接契約したClaudeで、記事も丸ごと読める。
   * stand-inは、手元と試験で使う代役。
   */
  AI_PROVIDER: z.enum(['google-cloud', 'anthropic', 'stand-in']).default('stand-in'),
  AI_MODEL: z.string().default('claude-sonnet-5-6'),
  /** ノートを自動で整えるモデルと、考える量。短い文章を何度も読むので、軽いものを使う。 */
  AI_TIDY_MODEL: z.string().default('claude-haiku-5-5'),
  AI_TIDY_EFFORT: z.enum(EFFORTS).default('low'),
  AI_LOCATION: z.string().default('global'),
  AI_PROJECT_ID: z.string().default(''),
  ANTHROPIC_ORGANIZATION_ID: z.string().default(''),
  ANTHROPIC_FEDERATION_RULE_ID: z.string().default(''),
  ANTHROPIC_SERVICE_ACCOUNT_ID: z.string().default(''),
  ANTHROPIC_WORKSPACE_ID: z.string().default(''),
});
export type WorkerEnv = z.infer<typeof workerSchema>;

/** anthropicのときに要る。どれも、鍵ではない。 */
const ANTHROPIC_IDS = [
  'ANTHROPIC_ORGANIZATION_ID',
  'ANTHROPIC_FEDERATION_RULE_ID',
  'ANTHROPIC_SERVICE_ACCOUNT_ID',
  'ANTHROPIC_WORKSPACE_ID',
] as const;

export function parseWorkerEnv(source: NodeJS.ProcessEnv): WorkerEnv {
  const env = withWholeQueue(withoutLocalFiles(workerSchema.parse(source)));
  if (env.AI_PROVIDER === 'google-cloud' && !env.AI_PROJECT_ID) {
    throw new Error('AI_PROJECT_ID に、Google CloudのプロジェクトIDを設定してください');
  }
  if (env.AI_PROVIDER === 'anthropic') {
    const missing = ANTHROPIC_IDS.filter((name) => !env[name]);
    if (missing.length) {
      throw new Error(`${missing.join('、')} に、Claude Consoleで作成したIDを設定してください`);
    }
    // 欧州に限る指定がない。黙って外に出さない。
    if (!['global', 'us'].includes(env.AI_LOCATION)) {
      throw new Error('Anthropicに直接接続するときは、AI_LOCATION を global か us にしてください');
    }
  }
  // 代役は、聞かれたことに答えない。気づかずに本番で動かさないようにする。
  if (env.AI_PROVIDER === 'stand-in' && env.NODE_ENV === 'production') {
    throw new Error('本番環境では、AIの代役を使えません');
  }
  return env;
}
