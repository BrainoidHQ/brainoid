import { useState } from 'react';

/** 読めなかった画像の代わりに出す。押すと、もとのURLを開いて確かめられる。 */
export const BROKEN_IMAGE = '画像を表示できません';

/** 外にある画像。どのノートで見ているかは、画像の置き場所に伝えない。 */
export function Picture({ url, alt }: { url: string; alt: string }) {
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
