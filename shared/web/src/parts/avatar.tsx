import { useState } from 'react';

export interface AvatarProps {
  name: string;
  photoUrl: string | null;
}

/** 名前はいつも隣に文字で出すので、読み上げでは飛ばす。 */
export function Avatar({ name, photoUrl }: AvatarProps) {
  // 写真は、ログインに使ったサービスに置いてある。消されていて読めなければ、名前の1文字目にする。
  const [broken, setBroken] = useState<string | null>(null);
  return photoUrl && photoUrl !== broken ? (
    <img
      className="avatar"
      src={photoUrl}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => setBroken(photoUrl)}
    />
  ) : (
    <span className="avatar" aria-hidden="true">
      {[...name][0]?.toUpperCase()}
    </span>
  );
}
