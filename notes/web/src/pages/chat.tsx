import {
  CHAT_QUESTION_MAX,
  type Chat,
  type ChatTurn,
  isActiveReply,
  type ProjectSummary,
  type ReplyProblem,
} from '@brainoid/notes-contract';
import { ApiError } from '@brainoid/shared-web/api.ts';
import { Confirm } from '@brainoid/shared-web/parts/confirm.tsx';
import { CopyButton } from '@brainoid/shared-web/parts/copy-button.tsx';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { canAsk } from '../ai.ts';
import { api } from '../api.ts';
import { chatPath, notePath, projectPath } from '../links.ts';
import { MarkdownView } from '../parts/markdown-view.tsx';
import { InProject } from './in-project.tsx';

export function ChatRoute() {
  return <InProject>{(project) => <ChatPage key={project.id} project={project} />}</InProject>;
}

const POLL_MS = 700;

/** ノートを開かずに、プロジェクトの全体について聞く。会話は、話した本人にだけ見える。 */
function ChatPage({ project }: { project: ProjectSummary }) {
  const { slug, name } = project;
  const { chatId } = useParams();
  const navigate = useNavigate();
  const queries = useQueryClient();
  const [isRemoving, setRemoving] = useState(false);
  const listKey = ['projects', slug, 'chats'];
  const keyOf = (id: string | undefined) => [...listKey, id];

  const list = useQuery({ queryKey: listKey, queryFn: () => api.listChats(slug), staleTime: 0 });
  const chat = useQuery({
    queryKey: keyOf(chatId),
    queryFn: () => api.getChat(slug, chatId ?? ''),
    enabled: chatId !== undefined,
    staleTime: 0,
    refetchInterval: ({ state }) => (state.data?.turns.some(isActiveReply) ? POLL_MS : false),
  });
  const ask = useMutation({
    mutationFn: (question: string) => api.askInChat(slug, question, chatId ?? null),
    onSuccess: (asked) => {
      queries.setQueryData<Chat>(keyOf(asked.id), asked);
      void queries.invalidateQueries({ queryKey: listKey, exact: true });
      // 待っている間に、ほかの会話へ移っていたら、連れ戻さない。
      if (!chatId && window.location.pathname === chatPath(slug)) {
        void navigate(chatPath(slug, asked.id), { replace: true });
      }
    },
  });
  const stop = useMutation({ mutationFn: () => api.stopChat(slug, chatId ?? '') });
  const remove = useMutation({
    mutationFn: () => api.deleteChat(slug, chatId ?? ''),
    onSuccess: async () => {
      setRemoving(false);
      await navigate(chatPath(slug), { replace: true });
      queries.removeQueries({ queryKey: keyOf(chatId), exact: true });
      await queries.invalidateQueries({ queryKey: listKey, exact: true });
    },
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 会話を移ったら、前の会話での失敗を残さない
  useEffect(() => ask.reset(), [chatId]);

  const turns = chatId ? (chat.data?.turns ?? []) : [];
  const isAnswering = turns.some(isActiveReply);
  const isMissing = chat.error instanceof ApiError && chat.error.code === 'not_found';
  const others = list.data?.filter(({ id }) => id !== chatId) ?? [];
  return (
    <>
      <title>{`AIに聞く | ${name}`}</title>
      <nav className="bar">
        <Link to={projectPath(slug)}>{name}</Link>
      </nav>
      <h1>AIに聞く</h1>
      <div className="chat">
        <section aria-label="会話">
          {!chatId && (
            <p className="about">
              「{name}
              」のノートを検索して回答します。ノートに書かれていないことは、Webでも調べます。
              <br />
              会話はあなただけに表示されます。ノートには何も書き込まれません。
            </p>
          )}
          <Notice
            error={chat.error}
            {...(isMissing ? {} : { onRetry: () => void chat.refetch() })}
          />
          <Turns slug={slug} turns={turns} />
          {canAsk(project) ? (
            !isMissing && (
              <QuestionForm
                key={chatId ?? 'new'}
                isContinuing={turns.length > 0}
                isSending={ask.isPending}
                isAnswering={isAnswering}
                error={ask.error ?? stop.error}
                onAsk={(question) => ask.mutateAsync(question)}
                onStop={() => stop.mutate()}
              />
            )
          ) : (
            <p className="about">このプロジェクトでは、AIを使わない設定になっています。</p>
          )}
        </section>
        <aside aria-label="前の会話">
          {chatId && (
            <div className="buttons">
              <Link className="button" to={chatPath(slug)}>
                新しい会話
              </Link>
              {chat.data && (
                <button type="button" className="quiet danger" onClick={() => setRemoving(true)}>
                  この会話を削除
                </button>
              )}
            </div>
          )}
          <Notice error={list.error} />
          {others.length > 0 && (
            <>
              <h2>前の会話</h2>
              <ul>
                {others.map(({ id, title }) => (
                  <li key={id}>
                    <Link to={chatPath(slug, id)}>{title}</Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </aside>
      </div>
      {isRemoving && (
        <Confirm
          title="この会話を削除しますか？"
          action="削除"
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate()}
          onClose={() => setRemoving(false)}
        >
          質問と回答が削除されます。元に戻すことはできません。
        </Confirm>
      )}
    </>
  );
}

const PROBLEMS: Record<ReplyProblem, string> = {
  busy: 'AIが混み合っているため、回答を取得できませんでした。しばらく待ってから、もう一度質問してください',
  unavailable: '現在、AIに接続できません。この状態が続く場合は、運営者にお知らせください',
  refused: 'AIはこの質問に回答できませんでした',
  too_long: '回答が長くなりすぎたため、途中で終了しました',
  interrupted: '回答が途中で止まりました。もう一度質問してください',
  limit: 'AIの利用上限に達しました',
};

function Turns({ slug, turns }: { slug: string; turns: readonly ChatTurn[] }) {
  const last = useRef<HTMLLIElement>(null);
  const shown = useRef({ id: '', place: 0 });
  // 開いたときと、聞いたときに、最後の質問を画面の上へ寄せる。答えが短いうちは寄せきれないので、
  // 伸びるたびに続きを寄せる。人が画面を動かしたら、読んでいる場所を動かさない。
  useEffect(() => {
    const id = turns.at(-1)?.id;
    if (!last.current || !id) return;
    if (id === shown.current.id && window.scrollY !== shown.current.place) return;
    last.current.scrollIntoView({ block: 'start' });
    shown.current = { id, place: window.scrollY };
  }, [turns]);
  return (
    <ol className="turns">
      {turns.map((turn, index) => (
        <li key={turn.id} ref={index === turns.length - 1 ? last : null}>
          <p className="question">{turn.question}</p>
          <Answer slug={slug} turn={turn} />
        </li>
      ))}
    </ol>
  );
}

function Answer({ slug, turn }: { slug: string; turn: ChatTurn }) {
  const { answer, status, problem, reads } = turn;
  const isActive = isActiveReply(turn);
  return (
    <div className="answer">
      {answer && <MarkdownView slug={slug} markdown={answer} />}
      {isActive && (
        <p className="message" role="status">
          {answer
            ? 'AIが書いています'
            : reads.length > 0
              ? `${reads.length}件のノートを読んでいます`
              : 'AIが調べています'}
        </p>
      )}
      {status === 'stopped' && <p className="message">途中で停止した回答です</p>}
      {problem && <p role="alert">{PROBLEMS[problem]}</p>}
      {!isActive && (answer || reads.length > 0) && (
        <footer>
          {reads.length > 0 && (
            <span>
              読んだノート：
              {reads.map((note, index) => (
                <span key={note.id}>
                  {index > 0 && '、'}
                  <Link to={notePath(slug, note.title)}>{note.title}</Link>
                </span>
              ))}
            </span>
          )}
          {answer && <CopyButton text={answer} className="quiet" />}
        </footer>
      )}
    </div>
  );
}

interface QuestionFormProps {
  isContinuing: boolean;
  isSending: boolean;
  isAnswering: boolean;
  error: unknown;
  onAsk(question: string): Promise<unknown>;
  onStop(): void;
}

function QuestionForm(props: QuestionFormProps) {
  const { isContinuing, isSending, isAnswering, error, onAsk, onStop } = props;
  const [question, setQuestion] = useState('');
  const canSend = question.trim() !== '' && !isSending && !isAnswering;

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!canSend) return;
    // 受け付けられなかったら、書いた質問は欄に残す。
    onAsk(question.trim()).then(
      () => setQuestion(''),
      () => {},
    );
  }
  function handleKey(event: KeyboardEvent) {
    // 日本語の変換を決めるEnterでは、送らない。
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }
  return (
    <form className="ask" onSubmit={submit}>
      <Notice error={error} />
      <div>
        <textarea
          // biome-ignore lint/a11y/noAutofocus: 聞くために開いた画面
          autoFocus
          aria-label="質問"
          placeholder={isContinuing ? '続けて聞く' : '例：先月の読書会で決まったことは？'}
          rows={2}
          maxLength={CHAT_QUESTION_MAX}
          enterKeyHint="send"
          value={question}
          onChange={(event) => setQuestion(event.currentTarget.value)}
          onKeyDown={handleKey}
        />
        {isAnswering ? (
          <button type="button" onClick={onStop}>
            停止
          </button>
        ) : (
          <button type="submit" className="primary" disabled={!canSend}>
            聞く
          </button>
        )}
      </div>
    </form>
  );
}
