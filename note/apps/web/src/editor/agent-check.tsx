import { type AgentCheck, type ImpossiblePart, isActiveReply } from '@brainoid/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, api } from '../api.ts';

/**
 * 承認する前に、エージェントにできないことが指示に書かれていないかを確かめる。
 * 見つかれば、どこがなぜできないかを見せて、もう一度押すまで動かさない。
 */

interface CheckOptions {
  slug: string;
  pageId: string | null;
  queryKey: readonly unknown[];
  /** いま画面に見えている指示と、Webも調べるか。どちらかが変わると、前の結果は使わない。 */
  text: string;
  webSearch: boolean;
}

export interface InstructionCheck {
  /** できないこと。まだ確かめていなければnull。 */
  impossible: ImpossiblePart[] | null;
  /** 確かめようとして、できなかった。 */
  isUnknown: boolean;
  isChecking: boolean;
  /** 確かめる。できないことがなければtrue。 */
  look(savedId: string): Promise<boolean>;
  /** 動かしてよければtrue。まだ確かめていなければ、確かめてから決める。 */
  confirm(savedId: string): Promise<boolean>;
}

const WAIT_MS = 1_000;
const TRIES = 40;

export function useInstructionCheck(options: CheckOptions): InstructionCheck {
  const { slug, pageId, queryKey, text, webSearch } = options;
  const queries = useQueryClient();
  const { data } = useQuery({
    queryKey,
    queryFn: () => api.getAgentCheck(slug, pageId ?? ''),
    enabled: pageId !== null,
    staleTime: 0,
  });
  const [unknown, setUnknown] = useState<Pick<CheckOptions, 'text' | 'webSearch'> | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const isCurrent = (one: Pick<CheckOptions, 'text' | 'webSearch'> | null | undefined) =>
    one?.text === text && one.webSearch === webSearch;
  const impossible = (isCurrent(data) && data?.impossible) || null;
  const isUnknown = !impossible && isCurrent(unknown);

  /** できないことがないと確かめられたら、true。 */
  async function look(savedId: string): Promise<boolean> {
    setIsChecking(true);
    try {
      const check = await askForCheck(slug, savedId, { text, webSearch });
      setUnknown(check?.impossible ? null : { text, webSearch });
      if (check?.impossible) queries.setQueryData(queryKey, check);
      return check?.impossible?.length === 0;
    } finally {
      setIsChecking(false);
    }
  }
  return {
    impossible,
    isUnknown,
    // 結果は、待っている間に知らせで届くこともある。
    isChecking: isChecking && !impossible,
    look,
    // 結果を見せたあとに押されたなら、もう止めない。
    confirm: async (savedId) => impossible !== null || isUnknown || look(savedId),
  };
}

/** 確かめ終わるまで待つ。AIが使えないか、間に合わなければnull。 */
async function askForCheck(
  slug: string,
  pageId: string,
  input: { text: string; webSearch: boolean },
): Promise<AgentCheck | null> {
  let check: AgentCheck | null;
  try {
    check = await api.checkAgent(slug, pageId, input);
  } catch (error) {
    if (error instanceof ApiError && error.code.startsWith('ai_')) return null;
    throw error;
  }
  for (let tries = 0; check && isActiveReply(check); tries++) {
    if (tries === TRIES) return null;
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    check = await api.getAgentCheck(slug, pageId);
  }
  return check;
}

export function Impossible({ impossible, isUnknown }: InstructionCheck) {
  if (isUnknown) {
    return (
      <p className="notice" role="alert">
        エージェントにできないことが書かれていないかを、確かめられませんでした。このまま動かすこともできます。
      </p>
    );
  }
  if (!impossible) return null;
  if (!impossible.length)
    return <p>この指示に、エージェントにできないことは見つかりませんでした。</p>;
  return (
    <div className="impossible" role="alert">
      <p className="notice">この指示には、エージェントにできないことがあります。</p>
      <ul>
        {impossible.map(({ quote, reason }, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 同じ文字の指摘がありうる
          <li key={index}>
            {quote && <q>{quote}</q>}
            {reason}
          </li>
        ))}
      </ul>
      <p>指示を直してから動かすのが確実です。このまま動かすと、できないところは行われません。</p>
    </div>
  );
}
