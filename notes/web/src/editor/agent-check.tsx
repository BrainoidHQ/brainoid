import {
  type AgentCheck,
  type AgentPermission,
  type ImpossiblePart,
  isActiveReply,
} from '@brainoid/notes-contract';
import { ApiError } from '@brainoid/shared-web/api.ts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.ts';

/**
 * 承認する前に、エージェントにできないことが指示に書かれていないかを確かめる。
 * 見つかれば、どこがなぜできないかを見せて、もう一度押すまで動かさない。
 */

/** 画面に見えている指示と、許すこと。どれかが変わると、前の結果は使わない。 */
type CheckInput = { text: string } & AgentPermission;

interface CheckOptions {
  slug: string;
  noteId: string | null;
  queryKey: readonly unknown[];
  input: CheckInput;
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
  const { slug, noteId, queryKey, input } = options;
  const queries = useQueryClient();
  const { data } = useQuery({
    queryKey,
    queryFn: () => api.getAgentCheck(slug, noteId ?? ''),
    enabled: noteId !== null,
    staleTime: 0,
  });
  const [unknown, setUnknown] = useState<CheckInput | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const isCurrent = (one: CheckInput | null | undefined) =>
    one?.text === input.text &&
    one.webSearch === input.webSearch &&
    one.fillsProperties === input.fillsProperties;
  const impossible = (isCurrent(data) && data?.impossible) || null;
  const isUnknown = !impossible && isCurrent(unknown);

  /** できないことがないと確かめられたら、true。 */
  async function look(savedId: string): Promise<boolean> {
    setIsChecking(true);
    try {
      const check = await askForCheck(slug, savedId, input);
      setUnknown(check?.impossible ? null : input);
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
  noteId: string,
  input: CheckInput,
): Promise<AgentCheck | null> {
  let check: AgentCheck | null;
  try {
    check = await api.checkAgent(slug, noteId, input);
  } catch (error) {
    if (error instanceof ApiError && error.code.startsWith('ai_')) return null;
    throw error;
  }
  for (let tries = 0; check && isActiveReply(check); tries++) {
    if (tries === TRIES) return null;
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    check = await api.getAgentCheck(slug, noteId);
  }
  return check;
}

export function Impossible({ impossible, isUnknown }: InstructionCheck) {
  if (isUnknown) {
    return (
      <p className="notice" role="alert">
        エージェントにできないことが指示に含まれていないか、確認できませんでした。このまま実行を許可することもできます。
      </p>
    );
  }
  if (!impossible) return null;
  if (!impossible.length)
    return <p>この指示に、エージェントにできないことは見つかりませんでした。</p>;
  return (
    <div className="impossible" role="alert">
      <p className="notice">この指示には、エージェントにできないことが含まれています。</p>
      <ul>
        {impossible.map(({ quote, reason }, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 同じ文字の指摘がありうる
          <li key={index}>
            {quote && <q>{quote}</q>}
            {reason}
          </li>
        ))}
      </ul>
      <p>
        指示を修正してから実行することをおすすめします。このまま実行すると、できない部分は行われません。
      </p>
    </div>
  );
}
