import { isAiName } from '@brainoid/contract';

interface AvatarProps {
  name: string;
  photoUrl: string | null;
}

/** 名前はいつも隣に文字で出すので、読み上げでは飛ばす。 */
export function Avatar({ name, photoUrl }: AvatarProps) {
  if (isAiName(name)) {
    return (
      <span className="avatar ai" aria-hidden="true">
        AI
      </span>
    );
  }
  return photoUrl ? (
    <img className="avatar" src={photoUrl} alt="" referrerPolicy="no-referrer" />
  ) : (
    <span className="avatar" aria-hidden="true">
      {[...name][0]?.toUpperCase()}
    </span>
  );
}
