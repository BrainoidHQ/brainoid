import {
  addDays,
  dayLabel,
  dayTitle,
  noteKey,
  readDayTitle,
  TASKS_TITLE,
  type Task,
} from '@brainoid/notes-contract';
import { scanReferences } from '@brainoid/notes-document';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useId, useState } from 'react';
import { Link } from 'react-router';
import { api, type TaskQuery } from '../api.ts';
import { connectionsKey, notePath } from '../links.ts';
import { useToday } from '../parts/today.ts';
import { ValueText } from '../parts/value-text.tsx';
import { Related } from './related.tsx';

/** 日付のないやることを、はじめに1つのノートから出す数。長い持ち物リストが、ほかを埋もれさせない。 */
const SHOWN_PER_NOTE = 5;

interface BelowProps {
  slug: string;
  title: string;
  /** まだないノートならnull。 */
  noteId: string | null;
}

/** 本文の下に並ぶもの。「やること」と日付のノートでは、つながっているノートの前に、やることが集まる。 */
export function Below({ slug, title, noteId }: BelowProps) {
  const day = readDayTitle(title);
  const isDraft = noteId === null;
  const related = (shown?: ReadonlySet<string>) => (
    <Related slug={slug} title={title} isDraft={isDraft} shown={shown} />
  );
  if (day) {
    return (
      <DayTasks key={day} slug={slug} noteId={noteId} day={day}>
        {related}
      </DayTasks>
    );
  }
  return (
    <>
      {noteKey(title) === noteKey(TASKS_TITLE) && <AllTasks slug={slug} noteId={noteId} />}
      {related()}
    </>
  );
}

// ---- 「やること」 ----

function AllTasks({ slug, noteId }: { slug: string; noteId: string | null }) {
  const today = useToday();
  const list = useTasks(slug, noteId, {});
  if (!list.isLoaded) return null;
  const { rows } = list;
  const dated = rows.filter(({ task }) => task.day !== null);
  const due = dated.filter(({ task }) => (task.day ?? '') <= today);
  const coming = dated.filter(({ task }) => (task.day ?? '') > today);
  const undated = Map.groupBy(
    rows.filter(({ task }) => task.day === null),
    ({ task }) => task.noteId,
  );
  const render = (row: Row) => (
    <TaskRow key={row.id} slug={slug} row={row} today={today} onTick={list.tick} hasSource />
  );
  return (
    <aside className="related tasks" aria-label={TASKS_TITLE}>
      <Everyone list={list} />
      <Notice error={list.error} />
      {due.length > 0 && <Section title="今日まで">{due.map(render)}</Section>}
      {coming.length > 0 && <Section title="これから">{coming.map(render)}</Section>}
      {undated.size > 0 && (
        <section>
          <h2>日付なし</h2>
          {[...undated].map(([id, rows]) => (
            <Undated key={id} slug={slug} rows={rows} today={today} onTick={list.tick} />
          ))}
        </section>
      )}
      {list.rest > 0 && <p>ほかに{list.rest}件あります。</p>}
      {rows.length === 0 && (
        <p className="empty">
          すべてのノートから、完了していないチェックリストの項目がここに集まります。行の先頭で「[]」とスペースを入力すると、チェックリストになります。
        </p>
      )}
    </aside>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h2>{title}</h2>
    <ul className="task-list">{children}</ul>
  </section>
);

interface UndatedProps {
  slug: string;
  rows: readonly Row[];
  today: string;
  onTick: Tick;
}

/** 日付のないやること。書いたノートごとにまとめる。 */
function Undated({ slug, rows, today, onTick }: UndatedProps) {
  const [isOpen, setOpen] = useState(false);
  const title = rows[0]?.task.noteTitle ?? '';
  const shown = isOpen ? rows : rows.slice(0, SHOWN_PER_NOTE);
  return (
    <div className="task-source">
      <h3>
        <Link to={notePath(slug, title)}>{title}</Link>
      </h3>
      <ul className="task-list">
        {shown.map((row) => (
          <TaskRow key={row.id} slug={slug} row={row} today={today} onTick={onTick} />
        ))}
      </ul>
      {shown.length < rows.length && (
        <button type="button" className="quiet" onClick={() => setOpen(true)}>
          残りの{rows.length - shown.length}件も表示
        </button>
      )}
    </div>
  );
}

// ---- 日付のノート ----

interface DayTasksProps {
  slug: string;
  noteId: string | null;
  day: string;
  /** やることとして出したノートを受け取って、その下に並べるもの。 */
  children(shown: ReadonlySet<string>): ReactNode;
}

/** 今日なら、過ぎて残っているものも出す。昨日の残りを、書き写さなくて済む。 */
function DayTasks({ slug, noteId, day, children }: DayTasksProps) {
  const today = useToday();
  const isToday = day === today;
  const list = useTasks(slug, noteId, isToday ? { until: day } : { on: day });
  const { rows, others, rest, isAll, error } = list;
  // このノートを指している行が見えていれば、同じノートを、リンクとしてもう一度は並べない。
  const shown = new Set(rows.flatMap(({ task }) => (task.day === day ? [task.noteId] : [])));
  return (
    <>
      {(rows.length > 0 || others > 0 || isAll || error !== null) && (
        <aside className="related tasks" aria-label={TASKS_TITLE}>
          <section>
            <h2>{isToday ? '今日までのやること' : 'この日のやること'}</h2>
            <Notice error={error} />
            <ul className="task-list">
              {rows.map((row) => (
                <TaskRow
                  key={row.id}
                  slug={slug}
                  row={row}
                  today={isToday ? today : null}
                  onTick={list.tick}
                  hasSource
                />
              ))}
            </ul>
            {rest > 0 && <p>ほかに{rest}件あります。</p>}
            <div className="views">
              <Link className="rest" to={notePath(slug, TASKS_TITLE)}>
                「{TASKS_TITLE}」でほかの項目も見る
              </Link>
              <Everyone list={list} />
            </div>
          </section>
        </aside>
      )}
      {children(shown)}
    </>
  );
}

// ---- 1行 ----

interface TaskRowProps {
  slug: string;
  row: Row;
  /** 日付を出さなくてよい場所ではnull。 */
  today: string | null;
  onTick: Tick;
  /** どのノートに書いてあるかも出す。 */
  hasSource?: boolean;
}

function TaskRow({ slug, row, today, onTick, hasSource = false }: TaskRowProps) {
  const id = useId();
  const { task, isDone } = row;
  return (
    <li className="task" data-done={isDone || undefined}>
      {/* 四角の周りも押せるようにする。文の中にはリンクがあるので、文は押しても何も起きない。 */}
      <label>
        <input
          type="checkbox"
          aria-labelledby={id}
          checked={isDone}
          onChange={(event) => onTick(task, event.currentTarget.checked)}
        />
      </label>
      <span className="body">
        <span id={id} className="task-text">
          <ValueText slug={slug} text={task.day ? withoutDay(task.text, task.day) : task.text} />
        </span>
        {hasSource && (
          <Link className="task-from" to={notePath(slug, task.noteTitle)}>
            {task.noteTitle}
          </Link>
        )}
      </span>
      {task.day && today && <DayMark slug={slug} day={task.day} today={today} />}
    </li>
  );
}

function DayMark({ slug, day, today }: { slug: string; day: string; today: string }) {
  if (day === today) return <span className="meta">今日</span>;
  const isNear = addDays(today, -300) < day && day < addDays(today, 300);
  return (
    <Link className="meta" data-past={day < today || undefined} to={notePath(slug, dayTitle(day))}>
      {isNear ? dayLabel(day) : dayTitle(day)}
    </Link>
  );
}

/** 日付は行の右に出すので、文から離して書いてある日付のリンクは外す。文の一部なら、そのまま残す。 */
function withoutDay(text: string, day: string): string {
  const found = scanReferences(text).find(
    ({ start, end, target }) =>
      target.kind === 'note' &&
      readDayTitle(target.title) === day &&
      /^\s?$/u.test(text.slice(Math.max(start - 1, 0), start)) &&
      /^\s?$/u.test(text.slice(end, end + 1)),
  );
  if (!found) return text;
  const rest = [text.slice(0, found.start).trim(), text.slice(found.end).trim()];
  return rest.filter(Boolean).join(' ') || text;
}

/** ほかの人にだけ頼んだ行があるときだけ出す。1人で使っていれば、見ることはない。 */
function Everyone({ list: { others, isAll, showAll } }: { list: TaskRows }) {
  if (!others && !isAll) return null;
  return (
    <button type="button" className="quiet" aria-pressed={isAll} onClick={() => showAll(!isAll)}>
      ほかの人の分も見る{others > 0 && `（${others}件）`}
    </button>
  );
}

// ---- 読み取りと、印 ----

interface Row {
  id: string;
  task: Task;
  isDone: boolean;
}
type Tick = (task: Task, isDone: boolean) => void;
type TaskRows = ReturnType<typeof useTasks>;

/** この画面で押した行。印を付けた行も、画面を離れるまでは、線を引いて残す。 */
interface Held {
  task: Task;
  isDone: boolean;
  /** 元のノートに付け終えた時刻。その後に読んだ一覧は、これより正しい。 */
  savedAt: number | null;
}

/** ノートの並ぶ順。小さいほど前。 */
const NO_RANKS: ReadonlyMap<string, number> = new Map();

const idOf = ({ noteId, mark }: Task) => `${noteId} ${mark}`;

function useTasks(slug: string, noteId: string | null, range: Pick<TaskQuery, 'on' | 'until'>) {
  const queries = useQueryClient();
  const [isAll, setIsAll] = useState(false);
  const [held, setHeld] = useState<ReadonlyMap<string, Held>>(new Map());
  const [order, setOrder] = useState({ isAll: false, ranks: NO_RANKS });
  const query: TaskQuery = { ...range, from: noteId ?? undefined, isAll };
  const list = useQuery({
    queryKey: [...connectionsKey(slug), 'tasks', query],
    queryFn: () => api.listTasks(slug, query),
    placeholderData: keepPreviousData,
    staleTime: 0,
    // まだないノートには、同期サーバーから知らせが来ないので、ときどき見に行く。
    refetchInterval: noteId === null ? 5_000 : false,
  });

  const hold = (task: Task, next: Omit<Held, 'task'> | null) =>
    setHeld((before) => {
      const after = new Map(before);
      if (next) after.set(idOf(task), { task, ...next });
      else after.delete(idOf(task));
      return after;
    });
  const tick = useMutation({
    // 続けて押しても、押した順に届ける。
    scope: { id: `tasks ${slug}` },
    // つながらないときは、待たせずに、すぐ伝える。
    networkMode: 'always',
    mutationFn: ({ task, isDone }: { task: Task; isDone: boolean }) =>
      api.tickTask(slug, { noteId: task.noteId, mark: task.mark, isDone }),
    onSuccess: (_, { task, isDone }) => hold(task, { isDone, savedAt: Date.now() }),
    onError: (_, { task }) => hold(task, null),
    onSettled: () => void queries.invalidateQueries({ queryKey: connectionsKey(slug) }),
  });

  const tasks = list.data?.tasks ?? [];
  // 印を付けると、そのノートは「最近書いたノート」になる。見ている間に行が動かないよう、はじめの順を保つ。
  const isSameView = list.isPlaceholderData || order.isAll === isAll;
  const ranks = isSameView ? order.ranks : NO_RANKS;
  const added = [...new Set(tasks.map((task) => task.noteId))].filter((id) => !ranks.has(id));
  if (added.length || !isSameView) {
    const top = Math.min(0, ...ranks.values()) - added.length;
    const next = added.map((id, place) => [id, top + place] as const);
    setOrder({ isAll, ranks: new Map([...ranks, ...next]) });
  }
  const rankOf = (task: Task) => ranks.get(task.noteId) ?? 0;

  const isStale = ({ savedAt }: Held) => savedAt === null || savedAt >= list.dataUpdatedAt;
  const open = new Set(tasks.map(idOf));
  const rows: Row[] = tasks.map((task) => {
    const mine = held.get(idOf(task));
    return { id: idOf(task), task, isDone: Boolean(mine?.isDone && isStale(mine)) };
  });
  for (const [id, mine] of held) {
    if (!open.has(id) && (mine.isDone || isStale(mine))) {
      rows.push({ id, task: mine.task, isDone: mine.isDone });
    }
  }
  rows.sort(
    ({ task: a }, { task: b }) =>
      (a.day ?? '9999-12-31~').localeCompare(b.day ?? '9999-12-31~') ||
      rankOf(a) - rankOf(b) ||
      a.position - b.position,
  );

  return {
    isLoaded: list.data !== undefined,
    rows,
    rest: (list.data?.total ?? 0) - tasks.length,
    others: list.data?.others ?? 0,
    isAll,
    showAll: setIsAll,
    error: tick.error,
    tick(task: Task, isDone: boolean) {
      hold(task, { isDone, savedAt: null });
      tick.mutate({ task, isDone });
    },
  };
}
