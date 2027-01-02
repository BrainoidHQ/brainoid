import { log } from '../log.ts';

/**
 * 運営する人に、すぐに見てほしいこと。ふつうのエラーとは別の知らせとして、Slackに届く
 * （infra/terraform の monitoring.tf が、alarmの付いたログを拾う）。
 *
 * 多いと見なくなるので、攻撃のおそれと、自動で止めたことと、緊急の操作だけに使う。文章だけが届くので、
 * 何が起きて、何をすればよいかまで書く。メールアドレスや、ノートの中身は入れない。
 */
export type Alarm =
  | 'attack'
  /** 1人の利用を、自動で止めた。 */
  | 'suspended'
  /** 運営する人が、緊急のページで操作した。本人でなければ、乗っ取られている。 */
  | 'emergency'
  /** 残高の記録が合わない。 */
  | 'balance';

export function alarm(kind: Alarm, message: string, facts: Record<string, unknown> = {}): void {
  log.error({ ...facts, alarm: kind }, message);
}
