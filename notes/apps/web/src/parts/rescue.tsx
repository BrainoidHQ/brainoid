import { Component, type ReactNode } from 'react';
import { offline } from '../api.ts';
import { isReplaced } from '../replaced.ts';
import { Notice } from './notice.tsx';

interface RescueProps {
  /** ここが変わったら、もう一度描いてみる。 */
  place?: string;
  /** 案内を置く枠。 */
  frame?: (notice: ReactNode) => ReactNode;
  children: ReactNode;
}
interface RescueState {
  isBroken: boolean;
  /** 案内する失敗。調べ終わるまではnull。 */
  error: unknown;
}
const FINE: RescueState = { isBroken: false, error: null };

/**
 * 画面を描けなかったときに、真っ白にせず、案内を出す。
 *
 * よくあるのは、前の版の画面を開いたままにしていたとき。まだ読み込んでいなかった部分は、
 * もうサーバーにない。開き直せば直るので、案内せずに開き直す。
 * 書きかけの本文は、ブラウザの中に控えてあるので、消えない。
 */
export class Rescue extends Component<RescueProps, RescueState> {
  override state = FINE;

  static getDerivedStateFromError(): RescueState {
    return { isBroken: true, error: null };
  }

  override componentDidCatch(error: unknown): void {
    void this.reopen((isNewer) => {
      // 版が同じなら、開き直しても同じ所で止まるかもしれない。繰り返さないように、人に任せる。
      if (isNewer) location.reload();
      else this.setState({ error });
    });
  }

  override componentDidUpdate({ place }: RescueProps, { isBroken }: RescueState): void {
    // 進んだ先で失敗したときも、placeは変わる。やり直すのは、案内を出したあとで、ほかへ進んだときだけ。
    if (isBroken && place !== this.props.place) this.setState(FINE);
  }

  /** つながらないまま開き直すと、ブラウザのエラーの画面になり、もう戻れない。先に確かめる。 */
  private async reopen(proceed: (isNewer: boolean) => void): Promise<void> {
    const isNewer = await isReplaced().catch(() => null);
    if (isNewer === null) this.setState({ error: offline() });
    else proceed(isNewer);
  }

  override render(): ReactNode {
    const { frame = (notice) => notice, children } = this.props;
    const { isBroken, error } = this.state;
    if (!isBroken) return children;
    if (!error) return null;
    return frame(
      <>
        <h1>画面を開けませんでした</h1>
        <Notice error={error} onRetry={() => void this.reopen(() => location.reload())} />
      </>,
    );
  }
}
