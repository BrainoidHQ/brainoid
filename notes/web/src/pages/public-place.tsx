import { lazy, type ReactNode, Suspense } from 'react';
import { useMatch } from 'react-router';

const PublicView = lazy(async () => ({
  default: (await import('./public-view.tsx')).PublicView,
}));

interface PublicPlaceProps {
  /** 見せるときに、上の帯などで囲む。 */
  frame?: (shown: ReactNode) => ReactNode;
  /** ここで公開しているものがないときに見せるもの。 */
  children: ReactNode;
}

/**
 * いまのURLで一般公開しているものがあれば見せ、なければchildrenを見せる。
 * 参加者が書く画面と同じURLなので、参加者ではないとわかってから使う。
 */
export function PublicPlace({ frame = (shown) => shown, children }: PublicPlaceProps) {
  const list = useMatch('/projects/:slug');
  const note = useMatch('/projects/:slug/notes/:title');
  const { slug, title } = { title: undefined, ...(note ?? list)?.params };
  if (!slug) return children;
  return (
    <Suspense>
      <PublicView slug={slug} title={title} frame={frame}>
        {children}
      </PublicView>
    </Suspense>
  );
}
