import { InnerAddressError } from '@brainoid/shared-server';
import { type Allowance, Meter } from '../limits/meter.ts';
import { alarm } from './alarms.ts';

/**
 * 攻撃の兆し。どれも、もう断ってある。ここでは数だけを見て、ふつうに使っていて起きる数を超えたら知らせる。
 *
 * 数えるのは、このサーバーの中だけ。相手が止まると忘れる。どこから来たかは、ログにも残さない。
 */
export type Sign =
  /** 管理画面の入口（IAP）を通らずに来た。入口が外れているか、別の道がある。 */
  | 'around-entrance'
  /** 入口は通ったのに、運営する人ではない。入口の設定と、ADMIN_EMAILSがずれている。 */
  | 'not-operator'
  /** ログインの通行証か、引換券がおかしい。 */
  | 'forged-login'
  /** ほかのサイトの画面が、利用者のブラウザから呼んできた。 */
  | 'foreign-page'
  /** 招待やクーポンの、ないリンクを試している。 */
  | 'guessed-link'
  /** 1人が、参加していないプロジェクトを、次々に開こうとしている。 */
  | 'prowling'
  /** ノートや外部のアプリに書いたURLで、社内のサーバーを読ませようとしている。 */
  | 'inner-address';

interface Watch {
  /** ふつうに使っていて起きる数。これを超えたら知らせる。ふだんは起きないものはnullで、1度で知らせる。 */
  usual: Allowance | null;
  message: string;
}

const HOUR = 3600;
const perHour = (count: number): Allowance => ({ burst: count, perSecond: count / HOUR });
const REFUSED = 'すべて拒否しています。';

const WATCHES: Record<Sign, Watch> = {
  'around-entrance': {
    usual: null,
    message:
      '正規の入口を通らない管理画面への接続がありました。拒否しましたが、通常は起こらないことです。手順書の「Someone reached the admin site」を開いて、入口の設定を確認してください',
  },
  'not-operator': {
    usual: null,
    message:
      '運営者ではないGoogleアカウントが、管理画面の入口を通過しました。アクセスは拒否しましたが、入口を通れる人の設定が変更されている可能性があります。手順書の「Someone reached the admin site」を開いてください',
  },
  'forged-login': {
    usual: perHour(60),
    message: `不正な認証情報によるログインの試みが増えています。${REFUSED}続く場合は、管理画面の「緊急」で全員をログアウトさせるか判断してください`,
  },
  'foreign-page': {
    usual: perHour(120),
    message: `ほかのサイトから利用者になりすました操作が増えています。${REFUSED}対応は不要です`,
  },
  'guessed-link': {
    usual: perHour(120),
    message: `存在しない招待やクーポンのリンクを試す操作が増えています。${REFUSED}リンクは推測できない長さなので、対応は不要です`,
  },
  prowling: {
    usual: perHour(100),
    message: `1人の利用者が、参加していないプロジェクトを次々に開こうとしています。${REFUSED}管理画面の「利用者」で末尾の番号の人を検索し、利用を停止するか判断してください`,
  },
  'inner-address': {
    usual: perHour(20),
    message: `ノートや外部のアプリのURLを使って、内部のサーバーを読み取らせようとする操作が増えています。${REFUSED}対応は不要です`,
  },
};

const meters = new Map(
  Object.entries(WATCHES).flatMap(([sign, { usual }]) =>
    usual ? [[sign as Sign, new Meter(usual)] as const] : [],
  ),
);
/** 同じことは、1時間に1度だけ知らせる。 */
const told = new Meter({ burst: 1, perSecond: 1 / HOUR });

/** 兆しを1つ数える。whoは、ログインしている人の番号。1人のことでなければ、全員を合わせて数える。 */
export function sawSign(sign: Sign, who?: string): void {
  if (meters.get(sign)?.take(who ?? '') === 0) return;
  if (told.take(sign) > 0) return;
  // Slackに届くのは文章だけなので、だれのことかも、文章に入れる。
  const message = WATCHES[sign].message + (who ? `（番号：${who}）` : '');
  alarm('attack', message, { sign, ...(who ? { uid: who } : {}) });
}

/** 人が決めたURLを読めなかった。社内のサーバーを指していたときだけ、数える。 */
export function sawUnreadable(error: unknown): void {
  if (error instanceof InnerAddressError) sawSign('inner-address');
}
