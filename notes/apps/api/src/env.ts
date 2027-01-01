import { SIGN_IN_PROVIDERS, type Terms, termsVersionSchema } from '@brainoid/contract';
import { z } from 'zod';

const list = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

/** 1つのサーバーが使う接続の数。データベースが受けられる数を、台数で分け合う。 */
const DB_POOL_MAX = z.coerce.number().int().positive().default(5);

const databaseSchema = z.union([
  // 手元とCI
  z.object({ DATABASE_URL: z.url(), DB_POOL_MAX }),
  // Cloud Run。パスワードを持たず、サービスアカウントの権限でつなぐ
  z.object({
    CLOUD_SQL_INSTANCE: z.string().min(1),
    DB_USER: z.string().min(1),
    DB_NAME: z.string().min(1),
    DB_POOL_MAX,
  }),
]);
export type DatabaseEnv = z.infer<typeof databaseSchema>;

const dollars = z.coerce.number().nonnegative();

/** 手元では空のままでよい。AIに関わるものは、何も出なくなる。 */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const queueName = z.string().regex(/^projects\/[^/]+\/locations\/[^/]+\/queues\/[^/]+$/);

/**
 * 相手のIPアドレスが書かれるヘッダー。手前の装置が必ず書くものだけを指定する。空なら、つないできた相手をそのまま見る。
 * Cloud Runなら、何も書かなくてよい（下の withCloudRun）。
 */
const CLIENT_IP_HEADER = z
  .string()
  .toLowerCase()
  .optional()
  .transform((value) => value || undefined);

/** 1人や1つの回線ごとの上限（limits/limits.ts）を、何倍にするか。仲間内だけで使うときや、試験で緩める。 */
const LIMITS_SCALE = z.coerce.number().positive().default(1);

/** ファイルの置き場（packages/drive）。どちらも空なら、ファイルに関わるものは、何も出なくなる。 */
const filesSchema = z.object({
  /** 録音を置く、Cloud Storageのバケット。消したものを控えに残さない設定にする。 */
  RECORDINGS_BUCKET: optional(z.string().regex(/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/)),
  /** 手元と試験で使う、このPCの中のフォルダ。APIとAIのサーバーで、同じ場所にする。 */
  FILES_DIR: optional(z.string()),
});
export type FilesEnv = z.infer<typeof filesSchema>;

const askingSchema = filesSchema.extend({
  /** AIを動かすサーバー。なければ、AIは使えない。 */
  WORKER_URL: optional(z.url()),
  /** 仕事を渡す列（Cloud Tasks）。なければ、WORKER_URLを直接呼ぶ。 */
  TASK_QUEUE: optional(queueName),
  /** エージェントの仕事の列。朝に集中しても、人への返事を待たせないように分ける。 */
  AGENT_TASK_QUEUE: optional(queueName),
  /** 列がworkerを呼ぶときに名乗る、サービスアカウント。 */
  TASK_ACCOUNT: optional(z.email()),
  /** 返事1つに使ってよい上限。超えそうになったら、調べるのをやめて答える。 */
  AI_REPLY_USD: dollars.default(0.3),
  /** エージェントの1回と、承認した人ごとの1日の上限。1日で、月の分を使い切らないようにする。 */
  AI_AGENT_RUN_USD: dollars.default(0.5),
  AI_AGENT_DAILY_USD: dollars.default(1),
  /** プランごとの、1人が1か月に使える分。返事とエージェントを合わせて数える。 */
  AI_FREE_MONTHLY_USD: dollars.default(0.5),
  AI_PLAN_MONTHLY_USD: dollars.default(5),
  /** 全員を合わせた月の上限。人が増えても、費用がここを超えないようにする。 */
  AI_TOTAL_MONTHLY_USD: dollars.default(50),
  /** そのうち、無料プランの人の全員が使える分。無料の登録がいくら増えても、AIプランの人の分は残る。 */
  AI_FREE_TOTAL_MONTHLY_USD: dollars.default(20),
});
export type AskingEnv = z.infer<typeof askingSchema>;

const emails = list.transform((values) => values.map((value) => value.toLowerCase()));

/** 画面に並ぶ順は、書いた順にかかわらず、いつも同じにする。 */
const providers = list
  .transform((values) => (values.length ? values : ['google']))
  .pipe(z.array(z.enum(SIGN_IN_PROVIDERS)))
  .transform((values) => SIGN_IN_PROVIDERS.filter((provider) => values.includes(provider)));

const text = z.string().trim().min(1);

/** 規約の版の一覧。JSONで書く。知らせた日付と中身が食い違わないように、おかしな一覧では起動しない。 */
const termsSchema = z
  .string()
  .default('')
  .transform((value, context): unknown => {
    try {
      return JSON.parse(value || '[]');
    } catch {
      context.addIssue({ code: 'custom', message: 'TERMS は、JSONで書いてください' });
      return z.NEVER;
    }
  })
  .pipe(
    z.array(
      z.strictObject({
        version: termsVersionSchema,
        url: z.url(),
        privacyUrl: z.url(),
        points: z.array(text).nullish(),
        changes: text.nullish(),
      }),
    ),
  )
  .refine(
    (all) => all.every(({ version }, n) => n === 0 || version > (all[n - 1]?.version ?? '')),
    'TERMS は、version の古い順に並べてください',
  )
  .refine(
    (all) => all.every(({ changes }, n) => n === 0 || changes),
    'TERMS の2つ目からは、前の版から変わったことを changes に書いてください',
  )
  .transform((all): Terms[] =>
    all.map((terms) => ({
      ...terms,
      points: terms.points ?? [],
      changes: terms.changes ?? null,
    })),
  );

/** カードでの支払い（plans/stripe.ts）。空のままなら、支払いに関わるものは、何も出なくなる。 */
const paymentSchema = z.object({
  /** このサービスのURL。Stripeの画面から、ここに戻ってくる。 */
  APP_URL: optional(z.url()),
  STRIPE_SECRET_KEY: optional(z.string().regex(/^[rs]k_(test|live)_/)),
  /** Stripeからの知らせが、本物かを確かめる鍵。 */
  STRIPE_WEBHOOK_SECRET: optional(z.string().startsWith('whsec_')),
  /** 解約やカードの変更の画面の設定。infra/stripe.shが作る。 */
  STRIPE_PORTAL: optional(z.string().startsWith('bpc_')),
  /** AIプランの、1か月の料金（税込）。変えると、そのあとに申し込んだ人から変わる。 */
  AI_PLAN_YEN: optional(z.coerce.number().int().min(50)),
  /** 特定商取引法に基づく表記のURL。本物のカードで払ってもらうなら要る。 */
  DISCLOSURE_URL: optional(z.url()),
  /** 試験で使う、Stripeの代役。 */
  STRIPE_API_URL: optional(z.url()),
});

const serverSchema = askingSchema.extend(paymentSchema.shape).extend({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(8080),
  LOG_LEVEL: z.string().default('info'),
  APP_VERSION: z.string().default('dev'),
  AUTH_PROJECT_ID: z.string().min(1),
  AUTH_API_KEY: z.string().min(1),
  AUTH_DOMAIN: z.string().min(1),
  AUTH_EMULATOR_URL: z.url().optional(),
  /** ログインに使えるサービス。Identity Platformで有効にしたものだけを書く。空なら、Googleだけ。 */
  SIGN_IN_PROVIDERS: providers,
  /** 画面がつなぎに行く、同期サーバーのURL。 */
  SYNC_URL: z.url({ protocol: /^wss?$/ }),
  SIGNUP_MODE: z.enum(['invite', 'open']).default('invite'),
  /** 招待もクーポンもなしで登録できる人。 */
  ALLOWED_EMAILS: emails,
  /** このサービスを運営する人。登録でき、クーポンを作れて、ノートの一般公開を止められる。 */
  ADMIN_EMAILS: emails,
  /** 公開ノートなどの問題を、外の人が知らせる窓口。だれにでも見える。空なら、窓口の案内を出さない。 */
  CONTACT_EMAIL: optional(z.email()),
  /** 使う人に同意してもらう文書の、版の一覧（auth/terms.ts）。空なら、同意を求めない。 */
  TERMS: termsSchema,
  WEB_DIST: z.string().optional(),
  CLIENT_IP_HEADER,
  LIMITS_SCALE,
});
export type ServerEnv = z.infer<typeof serverSchema>;

const syncSchema = serverSchema.pick({
  NODE_ENV: true,
  PORT: true,
  APP_VERSION: true,
  AUTH_PROJECT_ID: true,
  AUTH_EMULATOR_URL: true,
  SIGN_IN_PROVIDERS: true,
  CLIENT_IP_HEADER: true,
  LIMITS_SCALE: true,
});
export type SyncEnv = z.infer<typeof syncSchema>;

const workerSchema = askingSchema.extend({
  /** 文字起こしのモデルと、動かす場所。AIの種類にかかわらず、Google Cloudのものを使う。 */
  TRANSCRIBE_MODEL: z.string().default('gemini-3.5-transcribe'),
  TRANSCRIBE_LOCATION: z.string().default('global'),
  NODE_ENV: serverSchema.shape.NODE_ENV,
  PORT: serverSchema.shape.PORT,
  APP_VERSION: serverSchema.shape.APP_VERSION,
  /**
   * google-cloudは、GoogleのModel GardenにあるClaude。anthropicは、Anthropicと直接契約したClaudeで、記事も丸ごと読める。
   * stand-inは、手元と試験で使う代役。
   */
  AI_PROVIDER: z.enum(['google-cloud', 'anthropic', 'stand-in']).default('stand-in'),
  AI_MODEL: z.string().default('claude-sonnet-5-6'),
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

export function parseDatabaseEnv(source: NodeJS.ProcessEnv): DatabaseEnv {
  return databaseSchema.parse(source);
}

export function parseServerEnv(source: NodeJS.ProcessEnv): ServerEnv {
  const env = serverSchema.parse(withCloudRun(source));
  return withWholePayment(withWholeQueue(withoutLocalFiles(withoutEmulatorInProduction(env))));
}

/**
 * Cloud Runは、つないできた相手のIPアドレスを、X-Forwarded-Forの最後に書き足す。
 * 何も指定しないと、手前の装置を1人の相手とみなし、全員をまとめて数えてしまう。K_SERVICEは、Cloud Runがいつも入れる。
 */
const withCloudRun = (source: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...source,
  CLIENT_IP_HEADER: source.CLIENT_IP_HEADER || (source.K_SERVICE ? 'x-forwarded-for' : ''),
});

/** 列の設定が半端だと、頼んだ仕事が、だれにも渡らないまま残る。 */
function withWholeQueue<T extends AskingEnv>(env: T): T {
  const parts = [env.TASK_QUEUE, env.AGENT_TASK_QUEUE, env.TASK_ACCOUNT];
  if (parts.some(Boolean) && !(parts.every(Boolean) && env.WORKER_URL)) {
    throw new Error(
      'TASK_QUEUE、AGENT_TASK_QUEUE、TASK_ACCOUNT、WORKER_URL は、そろえて設定してください',
    );
  }
  return env;
}

/** 支払いの設定が半端だと、払ったのに使えない人や、解約できない人が出る。 */
function withWholePayment(env: ServerEnv): ServerEnv {
  const parts = [
    env.STRIPE_SECRET_KEY,
    env.STRIPE_WEBHOOK_SECRET,
    env.STRIPE_PORTAL,
    env.AI_PLAN_YEN,
  ];
  if (parts.some(Boolean) && !(parts.every(Boolean) && env.APP_URL)) {
    throw new Error(
      'STRIPE_SECRET_KEY、STRIPE_WEBHOOK_SECRET、STRIPE_PORTAL、AI_PLAN_YEN、APP_URL は、そろえて設定してください',
    );
  }
  if (env.STRIPE_SECRET_KEY?.includes('_live_') && !env.DISCLOSURE_URL) {
    throw new Error(
      'カードで払ってもらうには、DISCLOSURE_URL に、特定商取引法に基づく表記のURLを入れてください',
    );
  }
  if (env.STRIPE_API_URL && env.NODE_ENV === 'production') {
    throw new Error('本番環境では STRIPE_API_URL を設定できません');
  }
  return env;
}

export function parseWorkerEnv(source: NodeJS.ProcessEnv): WorkerEnv {
  const env = withWholeQueue(withoutLocalFiles(workerSchema.parse(source)));
  if (env.AI_PROVIDER === 'google-cloud' && !env.AI_PROJECT_ID) {
    throw new Error('AI_PROJECT_ID に、Google CloudのプロジェクトIDを入れてください');
  }
  if (env.AI_PROVIDER === 'anthropic') {
    const missing = ANTHROPIC_IDS.filter((name) => !env[name]);
    if (missing.length) {
      throw new Error(`${missing.join('、')} に、Claude Consoleで作ったIDを入れてください`);
    }
    // 欧州に限る指定がない。黙って外に出さない。
    if (!['global', 'us'].includes(env.AI_LOCATION)) {
      throw new Error('Anthropicに直接つなぐときは、AI_LOCATION を global か us にしてください');
    }
  }
  // 代役は、聞かれたことに答えない。気づかずに本番で動かさないようにする。
  if (env.AI_PROVIDER === 'stand-in' && env.NODE_ENV === 'production') {
    throw new Error('本番環境では、AIの代役を使えません');
  }
  return env;
}

/** 掃除のジョブ。データベースがこの大きさ（GB）を超えたら知らせる。 */
export const parsePurgeEnv = (source: NodeJS.ProcessEnv) =>
  filesSchema.extend({ DATABASE_ALERT_GB: z.coerce.number().positive().default(20) }).parse(source);

/** Cloud Runの中のファイルは、いつ消えるかわからない。気づかずに録音を置かないようにする。 */
function withoutLocalFiles<T extends FilesEnv & { NODE_ENV: string }>(env: T): T {
  if (env.NODE_ENV === 'production' && env.FILES_DIR) {
    throw new Error('本番環境では FILES_DIR を設定できません。RECORDINGS_BUCKET を使ってください');
  }
  return env;
}

export function parseSyncEnv(source: NodeJS.ProcessEnv): SyncEnv {
  return withoutEmulatorInProduction(syncSchema.parse(withCloudRun(source)));
}

/** エミュレーターのトークンには署名がない。本番で受け付けると、誰にでもなりすませる。 */
function withoutEmulatorInProduction<T extends SyncEnv>(env: T): T {
  if (env.NODE_ENV === 'production' && env.AUTH_EMULATOR_URL) {
    throw new Error('本番環境では AUTH_EMULATOR_URL を設定できません');
  }
  return env;
}
