import {
  type Agent,
  type AgentRun,
  type AgentStatus,
  describeSchedule,
  describeTrigger,
  isActiveReply,
  type NoteChange,
  type NoteTrigger,
  nextRunAt,
  parseSchedule,
  parseTrigger,
  type ReplyProblem,
  SCHEDULE_EXAMPLES,
} from '@brainoid/notes-contract';
import { $readLines, type AgentNote, type FactsStore, readAgent } from '@brainoid/notes-document';
import { ApiError } from '@brainoid/shared-web/api.ts';
import { formatTime } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LexicalEditor } from 'lexical';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { notePath } from '../links.ts';
import { ProvisionalMark } from '../parts/note-lines.tsx';
import { Impossible, useInstructionCheck } from './agent-check.tsx';
import { AgentCost } from './agent-cost.tsx';
import { compareLines } from './compare-lines.ts';
import { useReading } from './use-reading.ts';

/**
 * 種類がエージェントのノートの下に出る。指示は本文に書き、ここでは動かすかどうかを決める。
 */

interface AgentPanelProps {
  slug: string;
  noteId: string | null;
  editor: LexicalEditor;
  facts: FactsStore;
  isOwner: boolean;
  /** 書いた分が保存されるのを待つ。保存できなければnull。 */
  whenSaved(): Promise<string | null>;
}

export const agentKey = (slug: string, noteId: string | null) => [
  'projects',
  slug,
  'agent',
  noteId,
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
      <h2>依頼したい内容を、このノートに書いてください</h2>
      <p>
        例：[[読書会]]に関わるニュースを3つまでまとめる。上の「いつ」の欄に「毎朝7時」、「[[本]]にノートが追加されたら」、「[[タスク]]の状態が完了になったら」のように書くと、そのときに実行します。ほかのノートから「@」のメンションで依頼することもできます。書いただけでは実行されず、所有者が承認すると有効になります。
      </p>
    </section>
  );
}

interface PermissionProps extends Omit<AgentPanelProps, 'editor' | 'facts'> {
  /** いま画面に見えている指示。 */
  agent: AgentNote;
}

function Permission({ slug, noteId, agent, isOwner, whenSaved }: PermissionProps) {
  const queries = useQueryClient();
  const queryKey = agentKey(slug, noteId);
  const known = useQuery({
    queryKey,
    queryFn: () => api.getAgent(slug, noteId ?? ''),
    enabled: noteId !== null,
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
      if (!savedId) throw new ApiError('offline', '本文が保存されていないため、変更できません');
      await send(savedId);
    },
    onSettled: () => queries.invalidateQueries({ queryKey }),
  });
  if (!data) return noteId ? <Notice error={known.error} onRetry={() => refetch()} /> : null;

  const status = data.status === 'active' && !isSame ? 'changed' : data.status;
  const isWorking = data.runs.some(isActiveReply);
  const trigger = agent.when === null ? null : parseTrigger(agent.when);
  const stop = () => change.mutate((id) => api.stopAgent(slug, id));
  return (
    <section className="agent" aria-label="エージェント">
      <h2>{STATUS[status]}</h2>
      {status === 'changed' && <Changes before={data.approvedText ?? ''} after={agent.text} />}
      {status === 'active' ? (
        <>
          <p>
            {trigger
              ? `${describeTrigger(trigger)}${data.waiting ? `現在、${data.waiting}件のノートが順番待ちです。` : ''}`
              : data.nextRunAt
                ? `次回は${formatTime(data.nextRunAt)}に実行します。`
                : '「今すぐ実行」を押すか、ノートの中で「@」のメンションを使って依頼すると実行します。'}
            {data.fillsProperties && '空のプロパティを埋めます。'}
            {data.webSearch ? 'Webも調べます。' : 'Webは調べません。'}
          </p>
          {isOwner && (
            <div className="choices">
              {/* きっかけになったノートがないと、何をするのかが決まらない。 */}
              {!trigger && (
                <button
                  type="button"
                  disabled={isWorking || change.isPending}
                  onClick={() => change.mutate((id) => api.runAgent(slug, id))}
                >
                  {isWorking ? '実行中です' : '今すぐ実行'}
                </button>
              )}
              <button type="button" className="quiet" disabled={change.isPending} onClick={stop}>
                停止
              </button>
            </div>
          )}
        </>
      ) : isOwner ? (
        <Approval
          slug={slug}
          noteId={noteId}
          agent={agent}
          trigger={trigger}
          before={data}
          isPending={change.isPending}
          onSend={change.mutate}
        />
      ) : (
        <p>所有者が承認すると有効になります。</p>
      )}
      <Notice error={change.error} />
      {data.runs.length > 0 && <Runs slug={slug} runs={data.runs} />}
    </section>
  );
}

const STATUS: Record<AgentStatus, string> = {
  new: 'この指示をエージェントに任せられます',
  active: 'エージェントは有効です',
  changed: '指示が変更されたため、停止しています',
  orphaned: '承認した人が所有者ではなくなったため、停止しています',
  stopped: '停止しています',
};

/** 動かす前に知っておいてほしい、きっかけの決まり。 */
const TRIGGER_NOTES: Record<NoteTrigger['event'], string> = {
  added: 'すでに型が付いているノートでは実行しません。',
  edited:
    'AIによる変更では実行しません。変更のたびに実行するため、費用の上限に早く達することがあります。',
  changed: 'AIが入力した値では実行しません。',
  filled: 'AIが入力した値では実行しません。',
  became: 'AIが入力した値や、すでにその値になっているノートでは実行しません。',
};

interface ApprovalProps extends Pick<PermissionProps, 'slug' | 'noteId' | 'agent'> {
  /** ノートに起きることを待つなら、そのできごと。 */
  trigger: NoteTrigger | null;
  /** 前に承認したときに許したこと。 */
  before: Pick<Agent, 'webSearch' | 'fillsProperties' | 'averageYen'>;
  isPending: boolean;
  onSend(send: (savedId: string) => Promise<void>): void;
}

/** 何を許すことになるのかを、動かす前に見せる。 */
function Approval(props: ApprovalProps) {
  const { slug, noteId, agent, trigger, before, isPending, onSend } = props;
  const [webSearch, setWebSearch] = useState(before.webSearch);
  // 自分で選ぶまでは、前に許したとおりにする。初めてなら、ノートに起きることを待つときだけ許す。
  const [chosen, setChosen] = useState<boolean | null>(null);
  const fillsProperties = chosen ?? before.fillsProperties ?? trigger !== null;
  const input = { text: agent.text, webSearch, fillsProperties };
  const queryKey = [...agentKey(slug, noteId), 'check'];
  const check = useInstructionCheck({ slug, noteId, queryKey, input });
  const schedule = agent.when === null ? null : parseSchedule(agent.when);
  const isUnreadable = agent.when !== null && !schedule && !trigger;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSend(async (id) => {
      if (await check.confirm(id)) await api.approveAgent(slug, id, { ...input, timeZone });
    });
  }
  return (
    <form onSubmit={submit}>
      <p>
        エージェントができるのは、このプロジェクトのノートを読むこと、新しいノートを「仮」として作成すること、つながりを提案すること
        {fillsProperties && '、空のプロパティを埋めること'}だけです。
        {fillsProperties ? '人が入力した値と本文は' : '既存のノートは'}書き換えません。
      </p>
      {isUnreadable ? (
        <p className="notice">
          「いつ」の欄の「{agent.when}」を読み取れません。{SCHEDULE_EXAMPLES}
          のように書いてください。
        </p>
      ) : trigger ? (
        <p>
          {describeTrigger(trigger)}
          {TRIGGER_NOTES[trigger.event]}
        </p>
      ) : schedule ? (
        <p>
          {describeSchedule(schedule)}に実行します。次は
          {formatTime(nextRunAt(schedule, new Date(), timeZone).toISOString())}です。
        </p>
      ) : (
        <p>
          「今すぐ実行」を押したときに実行します。上の「いつ」の欄に「毎朝7時」や「[[タスク]]の状態が完了になったら」のように書くと、そのときに実行します。
        </p>
      )}
      <p>
        承認すると、参加者全員がノートの中で「@」のメンションを使って依頼できるようになります。AIの料金は、依頼された分は依頼した人、自動で実行した分は承認した人の負担になります。
      </p>
      {(schedule || trigger) && (
        <AgentCost schedule={schedule} averageYen={before.averageYen} webSearch={webSearch} />
      )}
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
            {trigger && 'きっかけになったノートと、'}
            メンションで依頼されたノートだけが対象です。入力済みの値は変更しません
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
          <small>検索キーワードが外部の検索サービスに送信されます</small>
        </span>
      </label>
      <Impossible {...check} />
      <div className="choices">
        <button type="submit" className="primary" disabled={isPending || isUnreadable}>
          {check.isChecking
            ? '指示を確認しています'
            : check.impossible?.length || check.isUnknown
              ? 'このまま実行を許可'
              : 'この指示で実行を許可'}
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
            もう一度確認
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
          以前の履歴も見る
        </button>
      )}
    </>
  );
}

const PROBLEMS: Record<ReplyProblem, string> = {
  busy: 'AIが混み合っているため、途中で終了しました。',
  unavailable: 'AIに接続できませんでした。この状態が続く場合は、運営者にお知らせください。',
  refused: 'AIはこの指示を実行できませんでした。',
  too_long: '1回の上限に達したため、途中で終了しました。',
  interrupted: '途中で止まりました。',
  limit: 'AIの自動実行の上限に達したか、残量が少ないため、実行しませんでした。',
};

function describeRun({ status, problem, summary }: AgentRun): string {
  if (status === 'waiting') return '順番を待っています';
  if (status === 'writing') return '実行中です';
  const ending = problem ? PROBLEMS[problem] : status === 'stopped' ? '途中で停止しました。' : '';
  return `${ending}${summary}` || '完了しました。';
}

function describeChange(change: NoteChange | null): string {
  if (!change) return 'が追加された';
  if (change.event === 'edited') return 'が変更された';
  const value = change.after.map((text) => text.replace(/^\[\[(.+)\]\]$/u, '$1')).join('、');
  return value
    ? `の「${change.property}」が「${value}」になった`
    : `の「${change.property}」が空になった`;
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
    (run.notes.some((note) => note.isProvisional) ||
      run.filled.length > 0 ||
      run.suggested.length > 0);
  return (
    <li>
      <div className="line">
        <div className="body">
          {run.askedIn && (
            <small>
              <Link to={notePath(slug, run.askedIn.title)}>{run.askedIn.title}</Link> での依頼
            </small>
          )}
          {run.triggeredBy && (
            <small>
              <Link to={notePath(slug, run.triggeredBy.title)}>{run.triggeredBy.title}</Link>{' '}
              {describeChange(run.change)}ときの実行
            </small>
          )}
          {describeRun(run)}
          {run.filled.length > 0 && !run.isUndone && (
            <small>埋めたプロパティ：{run.filled.join('、')}</small>
          )}
          {run.notes.length > 0 && (
            <ul className="written">
              {run.notes.map((note) => (
                <li key={note.id}>
                  <Link to={notePath(slug, note.title)}>{note.title}</Link>
                  {note.isProvisional && <ProvisionalMark />}
                </li>
              ))}
            </ul>
          )}
          {run.suggested.length > 0 && (
            <small>
              つながりを提案したノート：
              {run.suggested.map((note, index) => (
                <span key={note.id}>
                  {index > 0 && '、'}
                  <Link to={notePath(slug, note.title)}>{note.title}</Link>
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
    ? `取り消しました。すでに使われている${kept.map((title) => `「${title}」`).join('')}は残しました`
    : '取り消しました';
