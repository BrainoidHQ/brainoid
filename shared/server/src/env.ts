import { z } from 'zod';

/** どのサーバーにもある設定。製品の設定は、それぞれの製品の env.ts にある。 */

/** 手元では空のままでよい。その設定に関わるものは、何も出なくなる。 */
export const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

export const serverShape = {
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(8080),
  APP_VERSION: z.string().default('dev'),
};
export type Mode = z.infer<typeof serverShape.NODE_ENV>;

/** 外から直接つながるサーバーの設定。 */
export const publicShape = {
  /**
   * 相手のIPアドレスが書かれるヘッダー。手前の装置が必ず書くものだけを指定する。空なら、つないできた相手をそのまま見る。
   * Cloud Runなら、何も書かなくてよい（下の withCloudRun）。
   */
  CLIENT_IP_HEADER: z
    .string()
    .toLowerCase()
    .optional()
    .transform((value) => value || undefined),
  /** 1人や1つの回線ごとの上限（account/core/src/limits/limits.ts）を、何倍にするか。仲間内だけで使うときや、試験で緩める。 */
  LIMITS_SCALE: z.coerce.number().positive().default(1),
};
export type PublicEnv = z.infer<z.ZodObject<typeof publicShape>>;

/**
 * Cloud Runは、つないできた相手のIPアドレスを、X-Forwarded-Forの最後に書き足す。
 * 何も指定しないと、手前の装置を1人の相手とみなし、全員をまとめて数えてしまう。K_SERVICEは、Cloud Runがいつも入れる。
 */
export const withCloudRun = (source: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...source,
  CLIENT_IP_HEADER: source.CLIENT_IP_HEADER || (source.K_SERVICE ? 'x-forwarded-for' : ''),
});

/** 画面も一緒に出すサーバーの設定。 */
export const siteShape = {
  /** 公開ノートなどの問題を、外部の人が知らせる窓口。だれにでも見える。空なら、窓口の案内を出さない。 */
  CONTACT_EMAIL: optional(z.email()),
  /** 組み立てた画面のファイルを置いたところ。空なら、APIだけを出す。 */
  WEB_DIST: z.string().optional(),
};

// ---- データベース ----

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

export const parseDatabaseEnv = (source: NodeJS.ProcessEnv): DatabaseEnv =>
  databaseSchema.parse(source);
