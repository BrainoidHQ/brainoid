import { isActiveReply, type Reply, type ReplyProblem, type ReplyStatus } from '@brainoid/contract';
import { replyIdOf } from '@brainoid/document';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, api } from '../api.ts';
import { pagePath } from '../links.ts';

/** AIへの質問と、返事の状態。返事の文章は本文として届くので、ここでは扱わない。 */

const NO_REPLIES: Reply[] = [];

/** 自分がいま聞いていること。ほかの人の返事のことは、知らせない。 */
interface Asking {
  question: string;
  /** 受け付けられたら入る。 */
  replyId: string | null;
  error: string | null;
}

export interface Replies {
  list: readonly Reply[];
  asking: Asking | null;
  ask(question: string): Promise<void>;
  stop(replyId: string): Promise<void>;
  dismiss(): void;
  refresh(): void;
}

interface RepliesOptions {
  slug: string;
  pageId: string | null;
  /** 本文にAIのアイコンがあるか。なければ、問い合わせもしない。 */
  isUsed: boolean;
  /** 書いた分が保存されるのを待つ。保存できなければnull。 */
  whenSaved(): Promise<string | null>;
}

export function useReplies({ slug, pageId, isUsed, whenSaved }: RepliesOptions): Replies {
  const queries = useQueryClient();
  const [asking, setAsking] = useState<Asking | null>(null);
  /** 続けて聞いたときは、いちばん新しい質問のことだけを知らせる。 */
  const latest = useRef(0);
  const cancelled = useRef(new Set<number>());
  const keyOf = (id: string | null) => ['projects', slug, 'replies', id];
  const replies = useQuery({
    queryKey: keyOf(pageId),
    queryFn: () => api.listReplies(slug, pageId ?? ''),
    enabled: isUsed && pageId !== null,
    staleTime: 0,
    // 知らせが届かなかったときの備え。書いている間だけ、ときどき見に行く。
    refetchInterval: ({ state }) => (state.data?.some(isActiveReply) ? 5_000 : false),
  });
  const list = replies.data ?? NO_REPLIES;

  async function ask(question: string): Promise<void> {
    const number = ++latest.current;
    const isCancelled = () => cancelled.current.has(number);
    const show = (change: Partial<Asking>) => {
      if (latest.current !== number || isCancelled()) return;
      setAsking({ question, replyId: null, error: null, ...change });
    };
    show({});
    try {
      const savedId = await whenSaved();
      if (isCancelled()) return;
      if (!savedId) throw new ApiError('offline', '質問を保存できなかったので、聞けませんでした');
      const reply = await api.ask(slug, savedId, question);
      queries.setQueryData<Reply[]>(keyOf(savedId), (before = []) => [
        reply,
        ...before.filter((one) => one.id !== reply.id),
      ]);
      show({ replyId: reply.id });
      // 受け付けられるまでの間にやめていた。
      if (isCancelled()) await api.stopReply(slug, savedId, reply.id);
      await queries.invalidateQueries({ queryKey: keyOf(savedId) });
    } catch (error) {
      const message =
        error instanceof ApiError ? error.message : 'AIに聞けませんでした。もう一度試してください';
      show({ error: message });
    }
  }

  return {
    list,
    asking,
    ask,
    async stop(replyId) {
      if (pageId) await api.stopReply(slug, pageId, replyId).catch(() => {});
    },
    dismiss() {
      cancelled.current.add(latest.current);
      setAsking(null);
    },
    refresh: () => void queries.invalidateQueries({ queryKey: keyOf(pageId) }),
  };
}

const PROBLEMS: Record<ReplyProblem, string> = {
  busy: 'AIが混み合っていて、返事をもらえませんでした。少し待ってから、もう一度聞いてください',
  unavailable: 'いまはAIにつながりません。続くようなら、運営に知らせてください',
  refused: 'AIが、この質問には答えられませんでした',
  too_long: '返事が長くなりすぎたので、途中で終わりました',
  interrupted: '返事が途中で止まりました',
  limit: 'AIの上限に達しました',
};

/** 聞いた人の画面の下にだけ出る、返事が来るまでの知らせ。 */
export function ReplyBar({ replies }: { replies: Replies }) {
  const { asking, list, ask, stop, dismiss } = replies;
  const reply = list.find((one) => one.id === asking?.replyId);
  const isOver = reply?.status === 'done' || reply?.status === 'stopped';
  // 書き終えたら、黙って消える。返事は、もう本文にある。
  useEffect(() => {
    if (isOver) dismiss();
  }, [isOver, dismiss]);
  if (!asking || isOver) return null;

  const problem = asking.error ?? (reply?.problem ? PROBLEMS[reply.problem] : null);
  if (problem) {
    return (
      <div className="reply-bar" role="alert">
        <span>{problem}</span>
        <button type="button" onClick={() => void ask(asking.question)}>
          もう一度聞く
        </button>
        <button type="button" className="quiet" onClick={dismiss}>
          閉じる
        </button>
      </div>
    );
  }
  return (
    <div className="reply-bar" role="status">
      <span>{reply?.status === 'writing' ? 'AIが書いています' : 'AIに聞いています'}</span>
      <button type="button" onClick={() => (reply ? void stop(reply.id) : dismiss())}>
        止める
      </button>
    </div>
  );
}

/** 押したAIのアイコンと、その場所。 */
export interface OpenIcon {
  refId: string;
  left: number;
  top: number;
}

interface ReplyPanelProps {
  slug: string;
  icon: OpenIcon;
  replies: Replies;
  onClose(): void;
}

/** AIのアイコンを押すと開く。返事なら読んだページを見せ、質問なら返事をもらえるようにする。 */
export function ReplyPanel({ slug, icon, replies, onClose }: ReplyPanelProps) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    panel.current?.focus();
    const outside = (event: Event) => {
      if (!panel.current?.contains(event.target as Node)) close.current();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);

  const replyId = replyIdOf(icon.refId);
  const reply = replies.list.find((one) => one.id === replyId);
  const ask = (question: string) => {
    onClose();
    void replies.ask(question);
  };
  const handleKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    onClose();
    document.querySelector<HTMLElement>('.text')?.focus();
  };
  return (
    <div
      ref={panel}
      className="reply-panel"
      role="dialog"
      aria-label={replyId ? 'AIの返事' : 'AIへの質問'}
      tabIndex={-1}
      style={{ left: icon.left, top: icon.top }}
      onKeyDown={handleKey}
    >
      {replyId === null ? (
        <button type="button" onClick={() => ask(icon.refId)}>
          この行に返事をもらう
        </button>
      ) : reply ? (
        <AboutReply slug={slug} reply={reply} onStop={replies.stop} onAsk={ask} />
      ) : (
        <p>この返事の記録は残っていません</p>
      )}
    </div>
  );
}

const ENDINGS: Partial<Record<ReplyStatus, string>> = {
  writing: '書いています',
  waiting: '順番を待っています',
  stopped: '途中で止めた返事です',
};

function AboutReply(props: {
  slug: string;
  reply: Reply;
  onStop(replyId: string): Promise<void>;
  onAsk(question: string): void;
}) {
  const { slug, reply, onStop, onAsk } = props;
  const note = reply.problem ? PROBLEMS[reply.problem] : ENDINGS[reply.status];
  const isActive = isActiveReply(reply);
  return (
    <>
      {note && <p>{note}</p>}
      {reply.reads.length > 0 ? (
        <>
          <h2>この返事のために読んだページ</h2>
          <ul>
            {reply.reads.map((page) => (
              <li key={page.id}>
                <Link to={pagePath(slug, page.title)}>{page.title}</Link>
              </li>
            ))}
          </ul>
        </>
      ) : (
        !isActive && <p>読んだのは、このページだけです</p>
      )}
      {isActive ? (
        <button type="button" onClick={() => void onStop(reply.id)}>
          止める
        </button>
      ) : (
        reply.status !== 'done' && (
          <button type="button" onClick={() => onAsk(reply.question)}>
            もう一度聞く
          </button>
        )
      )}
    </>
  );
}
