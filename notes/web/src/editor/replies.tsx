import {
  isActiveReply,
  type Reply,
  type ReplyProblem,
  type ReplyStatus,
} from '@brainoid/notes-contract';
import { ApiError } from '@brainoid/shared-web/api.ts';
import { formatYen } from '@brainoid/shared-web/parts/format.ts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { notePath } from '../links.ts';
import type { AskedLine } from './ask-watch.ts';

/** AIやエージェントへの頼みごとと、返事の状態。返事の文章は本文として届くので、ここでは扱わない。 */

const NO_REPLIES: Reply[] = [];

/** 自分がいま頼んでいること。ほかの人の返事のことは、知らせない。 */
interface Asking {
  request: AskedLine;
  /** 受け付けられたら入る。 */
  replyId: string | null;
  error: string | null;
}

export interface Replies {
  list: readonly Reply[];
  asking: Asking | null;
  ask(request: AskedLine): Promise<void>;
  stop(replyId: string): Promise<void>;
  dismiss(): void;
  refresh(): void;
}

interface RepliesOptions {
  slug: string;
  noteId: string | null;
  /** 本文に、AIの返事か、頼んだ行があるか。なければ、問い合わせもしない。 */
  isUsed: boolean;
  /** 書いた分が保存されるのを待つ。保存できなければnull。 */
  whenSaved(): Promise<string | null>;
}

export function useReplies({ slug, noteId, isUsed, whenSaved }: RepliesOptions): Replies {
  const queries = useQueryClient();
  const [asking, setAsking] = useState<Asking | null>(null);
  /** 続けて聞いたときは、いちばん新しい質問のことだけを知らせる。 */
  const latest = useRef(0);
  const cancelled = useRef(new Set<number>());
  const keyOf = (id: string | null) => ['projects', slug, 'replies', id];
  const replies = useQuery({
    queryKey: keyOf(noteId),
    queryFn: () => api.listReplies(slug, noteId ?? ''),
    enabled: isUsed && noteId !== null,
    staleTime: 0,
    // 知らせが届かなかったときの備え。書いている間だけ、ときどき見に行く。
    refetchInterval: ({ state }) => (state.data?.some(isActiveReply) ? 5_000 : false),
  });
  const list = replies.data ?? NO_REPLIES;

  async function ask(request: AskedLine): Promise<void> {
    const number = ++latest.current;
    const isCancelled = () => cancelled.current.has(number);
    const show = (change: Partial<Asking>) => {
      if (latest.current !== number || isCancelled()) return;
      setAsking({ request, replyId: null, error: null, ...change });
    };
    show({});
    try {
      const savedId = await whenSaved();
      if (isCancelled()) return;
      if (!savedId)
        throw new ApiError('offline', 'この行を保存できなかったため、依頼できませんでした');
      const reply = await api.ask(slug, savedId, request.question);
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
        error instanceof ApiError ? error.message : '依頼できませんでした。もう一度試してください';
      show({ error: message });
    }
  }

  return {
    list,
    asking,
    ask,
    async stop(replyId) {
      if (noteId) await api.stopReply(slug, noteId, replyId).catch(() => {});
    },
    dismiss() {
      cancelled.current.add(latest.current);
      setAsking(null);
    },
    refresh: () => void queries.invalidateQueries({ queryKey: keyOf(noteId) }),
  };
}

const PROBLEMS: Record<ReplyProblem, string> = {
  busy: 'AIが混み合っているため、返事を取得できませんでした。しばらく待ってから、もう一度質問してください',
  unavailable: '現在、AIに接続できません。この状態が続く場合は、運営者にお知らせください',
  refused: 'AIはこの質問に回答できませんでした',
  too_long: '返事が長くなりすぎたため、途中で終了しました',
  interrupted: '返事が途中で止まりました',
  limit: 'AIの利用上限に達しました',
};

/** 頼んだ人の画面の下にだけ出る、返事が来るまでの知らせ。 */
export function ReplyBar({ replies }: { replies: Replies }) {
  const { asking, list, ask, stop, dismiss } = replies;
  const reply = list.find((one) => one.id === asking?.replyId);
  const isOver = reply?.status === 'done' || reply?.status === 'stopped';
  // 書き終えたら、黙って消える。返事は、もう本文にある。
  useEffect(() => {
    if (isOver) dismiss();
  }, [isOver, dismiss]);
  if (!asking || isOver) return null;

  const { agent } = asking.request;
  const problem = asking.error ?? (reply?.problem ? PROBLEMS[reply.problem] : null);
  if (problem) {
    return (
      <div className="reply-bar" role="alert">
        <span>{problem}</span>
        <button type="button" onClick={() => void ask(asking.request)}>
          {agent === null ? 'もう一度聞く' : 'もう一度依頼する'}
        </button>
        <button type="button" className="quiet" onClick={dismiss}>
          閉じる
        </button>
      </div>
    );
  }
  return (
    <div className="reply-bar" role="status">
      <span>{describe(agent, reply?.status === 'writing')}</span>
      <button type="button" onClick={() => (reply ? void stop(reply.id) : dismiss())}>
        停止
      </button>
    </div>
  );
}

function describe(agent: string | null, isWorking: boolean): string {
  if (agent === null) return isWorking ? 'AIが書いています' : 'AIに聞いています';
  return isWorking ? `「${agent}」が作業しています` : `「${agent}」に依頼しています`;
}

/** 押した返事のアイコンと、その場所。 */
export interface OpenReply {
  replyId: string;
  left: number;
  top: number;
}

interface ReplyPanelProps {
  slug: string;
  open: OpenReply;
  replies: Replies;
  onClose(): void;
}

/** 返事の先頭のアイコンを押すと開く。だれの返事で、何を読んだかを見せる。 */
export function ReplyPanel({ slug, open, replies, onClose }: ReplyPanelProps) {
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

  const reply = replies.list.find((one) => one.id === open.replyId);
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
      aria-label="AIの返事"
      tabIndex={-1}
      style={{ left: open.left, top: open.top }}
      onKeyDown={handleKey}
    >
      {reply ? (
        <AboutReply slug={slug} reply={reply} onStop={replies.stop} />
      ) : (
        <p>この返事の記録は残っていません</p>
      )}
    </div>
  );
}

const ENDINGS: Partial<Record<ReplyStatus, string>> = {
  writing: '書いています',
  waiting: '順番を待っています',
  stopped: '途中で停止した返事です',
};

function AboutReply(props: { slug: string; reply: Reply; onStop(replyId: string): Promise<void> }) {
  const { slug, reply, onStop } = props;
  const ending = reply.problem ? PROBLEMS[reply.problem] : ENDINGS[reply.status];
  const isActive = isActiveReply(reply);
  return (
    <>
      {reply.agent !== null && (
        <p>
          <Link to={notePath(slug, reply.agent)}>{reply.agent}</Link> の返事です
        </p>
      )}
      {ending && <p>{ending}</p>}
      {reply.reads.length > 0 ? (
        <>
          <h2>この返事の作成時に読んだノート</h2>
          <ul>
            {reply.reads.map((note) => (
              <li key={note.id}>
                <Link to={notePath(slug, note.title)}>{note.title}</Link>
              </li>
            ))}
          </ul>
        </>
      ) : (
        !isActive && <p>読んだのはこのノートだけです</p>
      )}
      {reply.yen !== null && <small>利用額は{formatYen(reply.yen)}です</small>}
      {isActive && (
        <button type="button" onClick={() => void onStop(reply.id)}>
          停止
        </button>
      )}
    </>
  );
}
