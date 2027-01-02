import { fileIdOf } from '@brainoid/notes-document';
import { driveUrl } from '@brainoid/shared-web/urls.ts';
import { type ReactNode, useContext, useState } from 'react';
import { reportBroken, type Shown, useImage } from '../images/images.ts';
import { PublicLinks } from './note-link.tsx';

/** 読めなかった画像の代わりに出す。押すと、もとのURLを開いて確かめられる。 */
export const BROKEN_IMAGE = '画像を表示できません';

/** 入れた画像を、まだ見せられないときの文。見せられるか、聞いている途中ならnull。 */
export function describeImage(shown: Shown): string | null {
  switch (shown.state) {
    case 'sending':
      if (shown.isFailed) return '画像を送信できませんでした';
      return `画像を送信しています ${Math.floor(shown.progress * 100)}%`;
    case 'uploading':
      return '画像の送信中です';
    case 'late':
      return '画像がまだ届いていません';
    case 'trashed':
      return 'ごみ箱に入っている画像です';
    case 'missing':
    case 'broken':
      return BROKEN_IMAGE;
    case 'asking':
    case 'ready':
      return null;
  }
}

interface PictureProps {
  slug: string;
  url: string;
  alt: string;
}

/** ノートに書かれた画像。入れた画像は、押すと、Driveのファイルの画面を開く。 */
export function Picture({ slug, url, alt }: PictureProps) {
  const isPublic = useContext(PublicLinks) !== null;
  const id = fileIdOf(url);
  if (!id) return <OutsidePicture url={url} alt={alt} />;
  if (isPublic) return <OutsidePicture url={publicImage(slug, id)} alt={alt} />;
  return (
    <a className="picture" href={driveUrl(url)}>
      <StoredImage slug={slug} id={id} alt={alt || '画像'} />
    </a>
  );
}

/** 一般公開したノートの画像は、ログインしなくても読める場所から、縮小版だけを受け取る。 */
const publicImage = (slug: string, id: string) =>
  `/api/public/projects/${encodeURIComponent(slug)}/images/${id}`;

/** 外にある画像。どのノートで見ているかは、画像の置き場所に伝えない。 */
function OutsidePicture({ url, alt }: { url: string; alt: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <a className="picture" href={url} target="_blank" rel="noreferrer">
      {broken === url ? (
        BROKEN_IMAGE
      ) : (
        <img
          src={url}
          alt={alt || '画像'}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBroken(url)}
        />
      )}
    </a>
  );
}

interface StoredImageProps {
  slug: string;
  id: string;
  alt: string;
  /** 見せられないときに、理由の代わりに見せるもの。 */
  fallback?: ReactNode;
}

function StoredImage({ slug, id, alt, fallback }: StoredImageProps) {
  const shown = useImage(slug, id);
  const url = 'url' in shown ? shown.url : null;
  const message = describeImage(shown);
  return (
    <>
      {url && (
        <img src={url} alt={alt} loading="lazy" onError={() => reportBroken(slug, id, url)} />
      )}
      {message !== null && (fallback ?? message)}
    </>
  );
}

interface CoverProps {
  slug: string;
  url: string;
  /** 読めないときに、代わりに見せるもの。 */
  children: ReactNode;
}

/** 一覧に見せる、ノートのカバー画像。 */
export function Cover({ slug, url, children }: CoverProps) {
  const isPublic = useContext(PublicLinks) !== null;
  const [broken, setBroken] = useState<string | null>(null);
  const id = fileIdOf(url);
  if (id && !isPublic) return <StoredImage slug={slug} id={id} alt="" fallback={children} />;
  if (broken === url) return children;
  return (
    <img
      src={id ? publicImage(slug, id) : url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(url)}
    />
  );
}
