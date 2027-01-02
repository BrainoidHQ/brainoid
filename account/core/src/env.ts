import { termsVersionSchema } from '@brainoid/account-contract';
import { type Product, SIGN_IN_PROVIDERS, type Terms } from '@brainoid/shared-contract';
import { type Mode, optional } from '@brainoid/shared-server';
import { z } from 'zod';

/** Accountの設定。ログイン、登録、支払い、残高と、製品ごとのアドレス。 */

// ---- アドレス ----

export const address = z.url({ protocol: /^https?$/ });

export const addressShape = {
  /** 製品ごとのアドレス。1つのサーバーが、どのアドレスに来たかを見て、どの製品として答えるかを決める（http/places.ts）。 */
  NOTES_URL: address.default('http://localhost:5173'),
  ACCOUNT_URL: address.default('http://account.localhost:5173'),
  DRIVE_URL: address.default('http://drive.localhost:5173'),
};
export type AddressEnv = z.infer<z.ZodObject<typeof addressShape>>;

/** 製品ごとのアドレス。 */
export const urlsOf = (env: AddressEnv): Record<Product, string> => ({
  notes: env.NOTES_URL,
  account: env.ACCOUNT_URL,
  drive: env.DRIVE_URL,
});

/** cookieはアドレスごとに分かれる。アドレスが同じだと分けられず、httpだと、途中で読まれてしまう。 */
export function withSafeAddresses<T extends AddressEnv & { NODE_ENV: Mode }>(env: T): T {
  const urls = Object.values(urlsOf(env)).map((value) => new URL(value));
  if (new Set(urls.map(({ host }) => host)).size < urls.length) {
    throw new Error('NOTES_URL、ACCOUNT_URL、DRIVE_URL には、それぞれ異なるURLを設定してください');
  }
  if (env.NODE_ENV === 'production' && urls.some(({ protocol }) => protocol !== 'https:')) {
    throw new Error(
      '本番環境では、NOTES_URL、ACCOUNT_URL、DRIVE_URL に、httpsのURLを設定してください',
    );
  }
  return env;
}

// ---- ログインと登録 ----

const list = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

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

/** 運営する人。管理画面だけでなく、どのサーバーでも、止めてはいけない人を見分けるのに使う。 */
export const administrationShape = {
  /** このサービスを運営する人。招待なしで登録でき、管理画面（admin/api）を使える。 */
  ADMIN_EMAILS: emails,
};
export type Administration = z.infer<z.ZodObject<typeof administrationShape>>;

export const providerShape = {
  /** ログインに使えるサービス。Identity Platformで有効にしたものだけを書く。空なら、Googleだけ。 */
  SIGN_IN_PROVIDERS: providers,
};
export type ProviderEnv = z.infer<z.ZodObject<typeof providerShape>>;

/** ログインを確かめる、Identity Platform。 */
export const signInShape = {
  AUTH_PROJECT_ID: z.string().min(1),
  AUTH_API_KEY: z.string().min(1),
  AUTH_DOMAIN: z.string().min(1),
  AUTH_EMULATOR_URL: z.url().optional(),
  ...providerShape,
};
export type SignInEnv = z.infer<z.ZodObject<typeof signInShape>>;

export const signupShape = {
  SIGNUP_MODE: z.enum(['invite', 'open']).default('invite'),
  /** 招待もクーポンもなしで登録できる人。 */
  ALLOWED_EMAILS: emails,
  /** 使う人に同意してもらう文書の、版の一覧（people/terms.ts）。空なら、同意を求めない。 */
  TERMS: termsSchema,
  ...administrationShape,
};
export type SignupEnv = z.infer<z.ZodObject<typeof signupShape>>;

/** エミュレーターの通行証には署名がない。本番で受け付けると、誰にでもなりすませる。 */
export function withoutEmulatorInProduction<T extends SignInEnv & { NODE_ENV: Mode }>(env: T): T {
  if (env.NODE_ENV === 'production' && env.AUTH_EMULATOR_URL) {
    throw new Error('本番環境では AUTH_EMULATOR_URL を設定できません');
  }
  return env;
}

// ---- 残高と、Brainoid Plus ----

const dollars = z.coerce.number().nonnegative();

/** AIの残高。管理画面のサーバーも、同じ値にする。 */
export const balanceShape = {
  /**
   * AIの定価1ドル分の価格（円）。書くと、1人ずつが残高を持ち、使った分だけ引く。
   * 空なら残高を使わず、1人が1か月に使える量（AI_MONTHLY_USD）だけを決める。自分や仲間だけで使うサーバーは、空のままでよい。
   */
  AI_YEN_PER_USD: optional(z.coerce.number().int().positive()),
  /** 登録した人に、1回だけ渡すお試しの残高（円）。 */
  AI_TRIAL_YEN: z.coerce.number().int().nonnegative().default(300),
  /** 残高を使わないときに、1人が1か月に使える分。返事とエージェントを合わせて数える。 */
  AI_MONTHLY_USD: dollars.default(5),
  /** 自動で動いた分の、1人あたりの1日の上限。1日で、月の分を使い切らないようにする。 */
  AI_AGENT_DAILY_USD: dollars.default(1),
  /** 全員を合わせた月の上限。人が増えても、費用がここを超えないようにする。買った残高は、達しても止めない。 */
  AI_TOTAL_MONTHLY_USD: dollars.default(50),
  /** そのうち、お試しの残高で、全員が使える分。登録がいくら増えても、ほかの人の分は残る。 */
  AI_TRIAL_TOTAL_MONTHLY_USD: dollars.default(20),
};
export type BalanceEnv = z.infer<z.ZodObject<typeof balanceShape>>;

// 削除したノートを戻せる日数（30日）より短いと、戻したノートの履歴が欠ける。
const historyDays = z.coerce.number().int().min(30);
const recordingMb = z.coerce.number().int().positive();

/** 1人が使える量の枠と、それを広げるBrainoid Plus。料金と一緒に決めるので、製品のものもここに置く。 */
export const plusShape = {
  /** 1人が入れておける、画像と録音を合わせた大きさ（GB）。 */
  STORAGE_GB_PER_PERSON: z.coerce.number().positive().default(1),
  /** 会費のBrainoid Plusの人が、入れておける大きさ（GB）。空なら、このサーバーにPlusはなく、画面に何も出ない。 */
  STORAGE_GB_WITH_PLUS: optional(z.coerce.number().positive()),
  /** ノートの前の版を残す日数。 */
  HISTORY_DAYS: historyDays.default(30),
  /** 持ち主がPlusの人なら、残す日数。 */
  HISTORY_DAYS_WITH_PLUS: historyDays.default(365),
  /** 議事録にする録音や動画の、1つの大きさ（MB）。途中で切れると初めから送り直すので、大きくしすぎない。 */
  RECORDING_MB: recordingMb.default(200),
  RECORDING_MB_WITH_PLUS: recordingMb.default(2048),
  /** Brainoid Plusの、1か月の会費（税込）。変えると、そのあとに申し込んだ人から変わる。 */
  PLUS_YEN: z.coerce.number().int().min(50).default(680),
};
export type PlusEnv = z.infer<z.ZodObject<typeof plusShape>>;

// ---- 支払い ----

/** カードでの支払い（account/core の payments）。どれも空なら、払ってもらえないだけで、ほかは同じに使える。 */
export const paymentShape = {
  STRIPE_SECRET_KEY: optional(z.string().regex(/^[rs]k_(test|live)_/)),
  /** Stripeからの知らせが、本物かを確かめる鍵。 */
  STRIPE_WEBHOOK_SECRET: optional(z.string().startsWith('whsec_')),
  /** 解約やカードの変更の画面の設定。account/infra/stripe.sh が作る。 */
  STRIPE_PORTAL: optional(z.string().startsWith('bpc_')),
  /** 特定商取引法に基づく表記のURL。本物のカードで払ってもらうなら要る。 */
  DISCLOSURE_URL: optional(z.url()),
  /** 試験で使う、Stripeの代役。 */
  STRIPE_API_URL: optional(z.url()),
};
export type PaymentEnv = z.infer<z.ZodObject<typeof paymentShape>>;

/** 支払いの設定が半端だと、払ったのに使えない人や、解約できない人が出る。 */
export function withWholePayment<T extends PaymentEnv>(env: T): T {
  const parts = [env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET, env.STRIPE_PORTAL];
  if (parts.some(Boolean) && !parts.every(Boolean)) {
    throw new Error(
      'STRIPE_SECRET_KEY、STRIPE_WEBHOOK_SECRET、STRIPE_PORTAL は、そろえて設定してください',
    );
  }
  if (env.STRIPE_SECRET_KEY?.includes('_live_') && !env.DISCLOSURE_URL) {
    throw new Error(
      'カードでの支払いを受け付けるには、DISCLOSURE_URL に特定商取引法に基づく表記のURLを設定してください',
    );
  }
  return env;
}

/** 代役は、だれが払ったことにもできる。 */
export function withoutStandIn<T extends { NODE_ENV: Mode; STRIPE_API_URL?: string | undefined }>(
  env: T,
): T {
  if (env.STRIPE_API_URL && env.NODE_ENV === 'production') {
    throw new Error('本番環境では STRIPE_API_URL を設定できません');
  }
  return env;
}
