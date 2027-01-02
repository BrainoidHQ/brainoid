/** 運営する人が止めているものについて、APIと画面が共有する約束。 */

/** 運営する人が、問題が起きたときに、1つずつ止められるもの。serviceを止めると、ほかも全部止まる。 */
export const PAUSABLE = [
  'ai',
  'outside',
  'signup',
  'payments',
  'files',
  'public',
  'service',
] as const;
export type Pausable = (typeof PAUSABLE)[number];
/** いま止めているもの。 */
export interface Pause {
  what: Pausable;
  pausedAt: string;
}
