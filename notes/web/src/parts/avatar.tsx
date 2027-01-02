import { isAiName } from '@brainoid/shared-contract';
import { type AvatarProps, Avatar as PersonAvatar } from '@brainoid/shared-web/parts/avatar.tsx';

/** ノートに名前が出る、人かAIの印。 */
export function Avatar(props: AvatarProps) {
  return isAiName(props.name) ? (
    <span className="avatar ai" aria-hidden="true">
      AI
    </span>
  ) : (
    <PersonAvatar {...props} />
  );
}
