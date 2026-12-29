import {
  type Agent,
  type AgentRun,
  type AgentStatus,
  describeSchedule,
  isActiveReply,
  nextRunAt,
  parseAdded,
  parseSchedule,
  type ReplyProblem,
  SCHEDULE_EXAMPLES,
} from '@brainoid/contract';
import { $readLines, type AgentPage, type FactsStore, readAgent } from '@brainoid/document';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LexicalEditor } from 'lexical';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, api } from '../api.ts';
import { pagePath } from '../links.ts';
import { formatTime } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';
import { ProvisionalMark } from '../parts/page-lines.tsx';
import { Impossible, useInstructionCheck } from './agent-check.tsx';
import { compareLines } from './compare-lines.ts';
import { useReading } from './use-reading.ts';

/**
 * 種類がエージェントのページの下に出る。指示は本文に書き、ここでは動かすかどうかを決める。
 */

interface AgentPanelProps {
  slug: string;
  pageId: string | null;
  editor: LexicalEditor;
  facts: FactsStore;
  isOwner: boolean;
  /** 書いた分が保存されるのを待つ。保存できなければnull。 */
  whenSaved(): Promise<string | null>;
}

export const agentKey = (slug: string, pageId: string | null) => [
  'projects',
  slug,
  'agent',
  pageId,
];

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function AgentPanel({ editor, facts, ...props }: AgentPanelProps) {
  const agent = useReading(
    editor,
    facts,
    useCallback(() => readAgent(facts.read(), $readLines()), [facts]),
  );
  if (!agent) return null;
  if (agent.text) return <Permission {...props} agent={agent} />;
  return (
    <section className="agent" aria-label="エージェント">
      <h2>頼みたいことを、このページに書いてください</h2>
      <p>
        例：[[読書会]]に関わるニュースを3つまでまとめる。上の「いつ」の欄に「毎朝7時」や「[[本]]にページが追加されたら」のように書くと、そのときに実行します。ほかのページから「@」のメンションで頼むこともできます。書いただけでは動かず、所有者が承認すると動きます。
      </p>
    </section>
  );
}

interface PermissionProps extends Omit<AgentPanelProps, 'editor' | 'facts'> {
  /** いま画面に見えている指示。 */
  agent: AgentPage;
}

function Permission({ slug, pageId, agent, isOwner, whenSaved }: PermissionProps) {
  const queries = useQueryClient();
  const queryKey = agentKey(slug, pageId);
  const known = useQuery({
    queryKey,
    queryFn: () => api.getAgent(slug, pageId ?? ''),
    enabled: pageId !== null,
    staleTime: 0,
    refetchInterval: ({ state }) => (state.data?.runs.some(isActiveReply) ? 5_000 : false),
  });
  const { data, refetch } = known;
  // 承認した文章に書き戻したら、サーバーに確かめ直す。
  const isSame = data?.approvedText === agent.text;
  const isBack = isSame && data?.status === 'changed';
  useEffect(() => {
    if (!isBack) return;
    const timer = setInterval(() => void refetch(), 1_000);
    return () => clearInterval(timer);
  }, [isBack, refetch]);

  /** 保存を待ってから頼む。画面で見ている文章と、サーバーにある文章をそろえるため。 */
  const change = useMutation({
    mutationFn: async (send: (savedId: string) => Promise<void>) => {
      const savedId = await whenSaved();
      if (!savedId) throw new ApiError('offline', '本文を保存できていないので、変えられません');
      await send(savedId);
    },
    onSettled: () => queries.invalidateQueries({ queryKey }),
  });
  if (!data) return pageId ? <Notice error={known.error} onRetry={() => refetch()} /> : null;

  const status = data.status === 'active' && !isSame ? 'changed' : data.status;
  const isWorking = data.runs.some(isActiveReply);
  const added = agent.when === null ? null : parseAdded(agent.when);
  const stop = () => change.mutate((id) => api.stopAgent(slug, id));
  return (
    <section className="agent" aria-label="エージェント">
      <h2>{STATUS[status]}</h2>
      {status === 'changed' && <Changes before={data.approvedText ?? ''} after={agent.text} />}
      {status === 'active' ? (
        <>
          <p>
            {added !== null
              ? `${describeAdded(added)}${data.waiting ? `いまは、${data.waiting}ページが順番を待っています。` : ''}`
              : data.nextRunAt
                ? `次は、${formatTime(data.nextRunAt)}に実行します。`
                : '「今すぐ実行」を押すか、ページの中で「@」のメンションで頼まれると、実行します。'}
            {data.fillsProperties && '空のプロパティを埋めます。'}
            {data.webSearch ? 'Webも調べます。' : 'Webは調べません。'}
          </p>
          {isOwner && (
            <div className="choices">
              {/* 追加されたページがないと、何をするのかが決まらない。 */}
              {added === null && (
                <button
                  type="button"
                  disabled={isWorking || change.isPending}
                  onClick={() => change.mutate((id) => api.runAgent(slug, id))}
                >
                  {isWorking ? '実行中です' : '今すぐ実行'}
                </button>
              )}
              <button type="button" className="quiet" disabled={change.isPending} onClick={stop}>
                止める
              </button>
            </div>
          )}
        </>
      ) : isOwner ? (
        <Approval
          slug={slug}
          pageId={pageId}
          agent={agent}
          added={added}
          before={data}
          isPending={change.isPending}
          onSend={change.mutate}
        />
      ) : (
        <p>所有者が承認すると、動きます。</p>
      )}
      <Notice error={change.error} />
      {data.runs.length > 0 && <Runs slug={slug} runs={data.runs} />}
    </section>
  );
}

const STATUS: Record<AgentStatus, string> = {
  new: 'この指示を、エージェントに任せられます',
  active: 'エージェントが動いています',
  changed: '指示が変わったので、停止しています',
  orphaned: '承認した人が所有者でなくなったので、停止しています',
  stopped: '停止しています',
};

/** 入力が落ち着くのを1分待ち、1分ごとに見回るので、少し遅れて始まる。 */
const describeAdded = (type: string) =>
  `型が「${type}」のページが追加されると、入力が止まってから1〜2分後に実行します。`;

interface ApprovalProps extends Pick<PermissionProps, 'slug' | 'pageId' | 'agent'> {
  /** ページが追加されるのを待つなら、その型の名前。 */
  added: string | null;
  /** 前に承認したときに許したこと。 */
  before: Pick<Agent, 'webSearch' | 'fillsProperties'>;
  isPending: boolean;
  onSend(send: (savedId: string) => Promise<void>): void;
}

/** 何を許すことになるのかを、動かす前に見せる。 */
function Approval(props: ApprovalProps) {
  const { slug, pageId, agent, added, before, isPending, onSend } = props;
  const [webSearch, setWebSearch] = useState(before.webSearch);
  // 自分で選ぶまでは、前に許したとおりにする。初めてなら、ページの追加を待つときだけ許す。
  const [chosen, setChosen] = useState<boolean | null>(null);
  const fillsProperties = chosen ?? before.fillsProperties ?? added !== null;
  const input = { text: agent.text, webSearch, fillsProperties };
  const queryKey = [...agentKey(slug, pageId), 'check'];
  const check = useInstructionCheck({ slug, pageId, queryKey, input });
  const schedule = agent.when === null ? null : parseSchedule(agent.when);
  const isUnreadable = agent.when !== null && !schedule && added === null;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSend(async (id) => {
      if (await check.confirm(id)) await api.approveAgent(slug, id, { ...input, timeZone });
    });
  }
  return (
    <form onSubmit={submit}>
      <p>
        できるのは、このプロジェクトを読むこと、新しいページを「仮」として作ること、つながりを提案すること
        {fillsProperties && '、空のプロパティを埋めること'}だけです。
        {fillsProperties ? '人が書いた値と本文は' : 'いまあるページは'}書き換えません。
      </p>
      {isUnreadable ? (
        <p className="notice">
          「いつ」の欄の「{agent.when}」を読み取れません。{SCHEDULE_EXAMPLES}
          のように書いてください。
        </p>
      ) : added !== null ? (
        <p>{describeAdded(added)}もう型が付いているページでは、実行しません。</p>
      ) : schedule ? (
        <p>
          {describeSchedule(schedule)}に実行します。次は
          {formatTime(nextRunAt(schedule, new Date(), timeZone).toISOString())}です。
        </p>
      ) : (
        <p>
          「今すぐ実行」を押したときに実行します。上の「いつ」の欄に「毎朝7時」や「[[本]]にページが追加されたら」のように書くと、そのときに実行します。
        </p>
      )}
      <p>
        承認すると、参加者はだれでも、ページの中で「@」のメンションを使って頼めるようになります。
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={fillsProperties}
          disabled={isPending}
          onChange={(event) => setChosen(event.currentTarget.checked)}
        />
        <span>
          空のプロパティを埋める
          <small>
            {added === null ? '' : '追加されたページと、'}
            メンションで頼まれたページだけ。書いてある値は変えません
          </small>
        </span>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={webSearch}
          disabled={isPending}
          onChange={(event) => setWebSearch(event.target.checked)}
        />
        <span>
          Webも調べる
          <small>検索の言葉が、外の検索サービスに送られます</small>
        </span>
      </label>
      <Impossible {...check} />
      <div className="choices">
        <button type="submit" className="primary" disabled={isPending || isUnreadable}>
          {check.isChecking
            ? '指示を確かめています'
            : check.impossible?.length || check.isUnknown
              ? 'このまま動かす'
              : 'この指示で動かす'}
        </button>
        {check.isUnknown && (
          <button
            type="button"
            className="quiet"
            disabled={isPending}
            onClick={() =>
              onSend(async (id) => {
                await check.look(id);
              })
            }
          >
            もう一度確かめる
          </button>
        )}
      </div>
    </form>
  );
}

/** 承認したときからの違い。だれかが足した指示を、見落とさないようにする。 */
function Changes({ before, after }: { before: string; after: string }) {
  const changes = compareLines(before.split('\n'), after.split('\n'));
  return (
    <ul className="changes" aria-label="承認したときからの違い">
      {changes.map(({ kind, text }, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 同じ文字の行がありうる
        <li key={index}>
          {kind === 'added' ? <ins>{text || '（空の行）'}</ins> : <del>{text || '（空の行）'}</del>}
        </li>
      ))}
    </ul>
  );
}

const SHOWN_RUNS = 3;

function Runs({ slug, runs }: { slug: string; runs: AgentRun[] }) {
  const [isAll, setIsAll] = useState(false);
  const shown = isAll ? runs : runs.slice(0, SHOWN_RUNS);
  return (
    <>
      <h3>実行履歴</h3>
      <ul className="lines">
        {shown.map((run) => (
          <Run key={run.id} slug={slug} run={run} />
        ))}
      </ul>
      {shown.length < runs.length && (
        <button type="button" className="quiet" onClick={() => setIsAll(true)}>
          前の分も見る
        </button>
      )}
    </>
  );
}

const PROBLEMS: Record<ReplyProblem, string> = {
  busy: 'AIが混み合っていて、途中で終わりました。',
  unavailable: 'AIにつながりませんでした。続くようなら、運営に知らせてください。',
  refused: 'AIが、この指示では実行できませんでした。',
  too_long: '1回の上限に達したので、途中で終わりました。',
  interrupted: '途中で止まりました。',
  limit: '費用の上限に達しているので、実行しませんでした。',
};

function describeRun({ status, problem, note }: AgentRun): string {
  if (status === 'waiting') return '順番を待っています';
  if (status === 'writing') return '実行中です';
  const ending = problem ? PROBLEMS[problem] : status === 'stopped' ? '途中で止めました。' : '';
  return `${ending}${note}` || '終わりました。';
}

function Run({ slug, run }: { slug: string; run: AgentRun }) {
  const queries = useQueryClient();
  const undo = useMutation({
    mutationFn: () => api.undoRun(slug, run.id),
    onSuccess: () => queries.invalidateQueries({ queryKey: ['projects', slug] }),
  });
  const canUndo =
    !isActiveReply(run) &&
    !run.isUndone &&
    (run.pages.some((page) => page.isProvisional) ||
      run.filled.length > 0 ||
      run.suggested.length > 0);
  return (
    <li>
      <div className="line">
        <div className="body">
          {run.askedIn && (
            <small>
              <Link to={pagePath(slug, run.askedIn.title)}>{run.askedIn.title}</Link> で頼まれた仕事
            </small>
          )}
          {run.addedPage && (
            <small>
              <Link to={pagePath(slug, run.addedPage.title)}>{run.addedPage.title}</Link>{' '}
              が追加されたときの仕事
            </small>
          )}
          {describeRun(run)}
          {run.filled.length > 0 && !run.isUndone && (
            <small>埋めたプロパティ：{run.filled.join('、')}</small>
          )}
          {run.pages.length > 0 && (
            <ul className="written">
              {run.pages.map((page) => (
                <li key={page.id}>
                  <Link to={pagePath(slug, page.title)}>{page.title}</Link>
                  {page.isProvisional && <ProvisionalMark />}
                </li>
              ))}
            </ul>
          )}
          {run.suggested.length > 0 && (
            <small>
              つながりを提案したページ：
              {run.suggested.map((page, index) => (
                <span key={page.id}>
                  {index > 0 && '、'}
                  <Link to={pagePath(slug, page.title)}>{page.title}</Link>
                </span>
              ))}
            </small>
          )}
          {run.isUndone && <small>{describeUndone(undo.data?.kept ?? [])}</small>}
        </div>
        <span className="meta">{formatTime(run.startedAt)}</span>
        {canUndo && (
          <button
            type="button"
            className="quiet"
            disabled={undo.isPending}
            onClick={() => undo.mutate()}
          >
            取り消す
          </button>
        )}
      </div>
      <Notice error={undo.error} />
    </li>
  );
}

const describeUndone = (kept: string[]) =>
  kept.length
    ? `取り消しました。人が使い始めた${kept.map((title) => `「${title}」`).join('')}は残しました`
    : '取り消しました';
