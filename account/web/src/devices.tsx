import type { LoginDevice } from '@brainoid/account/contract';
import { formatTime } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { accountApi } from './api.ts';

const KEY = ['devices'];

/** ログインしている端末。なくした端末や、心当たりのない端末を、ここから切る。 */
export function Devices() {
  const queries = useQueryClient();
  const devices = useQuery({ queryKey: KEY, queryFn: accountApi.listDevices });
  const onSuccess = () => queries.invalidateQueries({ queryKey: KEY });
  const signOutOthers = useMutation({ mutationFn: accountApi.signOutOthers, onSuccess });
  const others = devices.data?.filter(({ isCurrent }) => !isCurrent) ?? [];
  return (
    <section>
      <h2>ログインしている端末</h2>
      <p>ログアウトさせると、その端末では、どの製品もすぐに使えなくなります。</p>
      <Notice error={devices.error} onRetry={() => devices.refetch()} />
      <ul className="lines">
        {devices.data?.map((device) => (
          <DeviceLine key={device.id} device={device} onSuccess={onSuccess} />
        ))}
      </ul>
      {others.length > 1 && (
        <button
          type="button"
          className="quiet"
          disabled={signOutOthers.isPending}
          onClick={() => signOutOthers.mutate()}
        >
          ほかの端末を、すべてログアウト
        </button>
      )}
      <Notice error={signOutOthers.error} />
    </section>
  );
}

interface DeviceLineProps {
  device: LoginDevice;
  onSuccess(): Promise<void>;
}

function DeviceLine({ device, onSuccess }: DeviceLineProps) {
  const { id, name, seenAt, isCurrent } = device;
  const signOut = useMutation({ mutationFn: () => accountApi.signOutDevice(id), onSuccess });
  return (
    <li>
      <div className="line">
        <span className="body">
          {name}
          <small>
            {isCurrent ? 'いま使っている端末' : `最後に使ったのは${formatTime(seenAt)}ごろ`}
          </small>
        </span>
        {!isCurrent && (
          <button
            type="button"
            className="quiet"
            aria-label={`${name}をログアウト`}
            disabled={signOut.isPending}
            onClick={() => signOut.mutate()}
          >
            ログアウト
          </button>
        )}
      </div>
      <Notice error={signOut.error} />
    </li>
  );
}
