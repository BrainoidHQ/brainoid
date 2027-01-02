import { AUTO_LIMIT_MAX } from '@brainoid/account-contract';
import { accountApi, balanceKey } from '@brainoid/account-web/api.ts';
import { useAutoLimit } from '@brainoid/account-web/balance.tsx';
import { type Schedule, timesPerMonth } from '@brainoid/notes-contract';
import { usesBalance } from '@brainoid/shared-web/ai.ts';
import { formatYen } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useQuery } from '@tanstack/react-query';

/** まだ動いたことがないときの、1回の費用の目安（円）。Webを調べると、読む量が増える。 */
const TYPICAL_YEN = { web: 50, notes: 10 };

interface AgentCostProps {
  /** 決まった時刻に働くなら、その時刻。ノートに起きることを待つならnull。 */
  schedule: Schedule | null;
  /** これまでの1回の平均（円）。 */
  averageYen: number | null;
  webSearch: boolean;
}

/** 自動で動くエージェントを承認する前に、費用の目安を見せる。上限に届きそうなら、その場で上げられる。 */
export function AgentCost({ schedule, averageYen, webSearch }: AgentCostProps) {
  const { data } = useQuery({
    queryKey: balanceKey,
    queryFn: accountApi.getBalance,
    enabled: usesBalance(),
  });
  const raise = useAutoLimit();
  if (data?.kind !== 'balance') return null;
  const { limitYen } = data.auto;
  const each = averageYen ?? (webSearch ? TYPICAL_YEN.web : TYPICAL_YEN.notes);
  const limit = `AIの自動実行の上限（月${formatYen(limitYen)}）`;
  if (!schedule) {
    return (
      <p>
        費用の目安は、1回{formatYen(each)}です。{limit}に達すると、来月まで停止します。
      </p>
    );
  }
  const times = timesPerMonth(schedule);
  const total = times * each;
  const enough = Math.min(AUTO_LIMIT_MAX, Math.ceil(total / 100) * 100);
  return (
    <>
      <p>
        費用の目安は、1回{formatYen(each)}で、月に{times}回なら{formatYen(total)}です。
        {total > limitYen && `${limit}を超えるため、月の途中で停止します。`}
      </p>
      {total > limitYen && enough > limitYen && (
        <button type="button" disabled={raise.isPending} onClick={() => raise.mutate(enough)}>
          上限を月{formatYen(enough)}に上げる
        </button>
      )}
      <Notice error={raise.error} />
    </>
  );
}
