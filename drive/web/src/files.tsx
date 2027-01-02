import type { ListFiles, StoredFile } from '@brainoid/drive/contract';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AddButton, Arriving } from './adding.tsx';
import { formatMonth, nameMonth, timeZone, useFiles, useMonths } from './listing.ts';
import { MoveButton } from './moving.tsx';
import { EmptyTrash, isNearlyFull, StorageBar, useStorageUse } from './storage.tsx';
import { Tile } from './tile.tsx';

/** 画像と録音の一覧。どれで絞っているかは、URLに残す。戻ったときも、送ったリンクでも、同じものが並ぶ。 */

interface View {
  name: string;
  where: Pick<ListFiles, 'in' | 'kind'>;
  /** 並んでいるものの説明。 */
  about?: string;
  empty: string;
  /** 何もなければ、画像を入れるように誘う。 */
  isInviting?: boolean;
}
const VIEWS: View[] = [
  {
    name: 'すべて',
    where: {},
    empty: 'まだ何もありません。ノートに入れた画像と録音が、ここに並びます。',
    isInviting: true,
  },
  { name: '画像', where: { kind: 'image' }, empty: 'まだ画像はありません。', isInviting: true },
  { name: '録音', where: { kind: 'recording' }, empty: 'まだ録音はありません。' },
  {
    name: 'つながっていない',
    where: { in: 'unlinked' },
    about: 'どのノートにも出ていないものです。',
    empty: 'どのノートにも出ていないものは、ありません。',
  },
  {
    name: 'ごみ箱',
    where: { in: 'trash' },
    about: '入れてから30日で、完全に消えます。',
    empty: 'ごみ箱は空です。',
  },
];
const isTrash = ({ where }: View) => where.in === 'trash';

/** 「元に戻す」を出しておく時間。 */
const UNDO_MS = 10_000;

export function FilesPage({ mayAdd }: { mayAdd: boolean }) {
  const [params] = useSearchParams();
  const view =
    VIEWS.find(
      ({ where }) =>
        (where.in ?? null) === params.get('in') && (where.kind ?? null) === params.get('kind'),
    ) ?? (VIEWS[0] as View);
  const month = isTrash(view) ? null : params.get('month');
  // 絞り方を変えたら、選んでいたものも忘れる。
  return <Files key={`${view.name} ${month}`} view={view} month={month} mayAdd={mayAdd} />;
}

interface FilesProps {
  view: View;
  month: string | null;
  mayAdd: boolean;
}

function Files({ view, month, mayAdd }: FilesProps) {
  const { list, files } = useFiles({ ...view.where, ...(month && { month }), timeZone });
  const use = useStorageUse();
  /** 選んでいるファイル。選んでいる途中でなければnull。 */
  const [chosen, setChosen] = useState<ReadonlyMap<string, StoredFile> | null>(null);
  const [moved, setMoved] = useState<readonly StoredFile[]>([]);
  useEffect(() => {
    if (!moved.length) return;
    const timer = setTimeout(() => setMoved([]), UNDO_MS);
    return () => clearTimeout(timer);
  }, [moved]);

  function toggle(file: StoredFile) {
    const next = new Map(chosen);
    if (!next.delete(file.id)) next.set(file.id, file);
    setChosen(next);
  }
  // 読んでから時間がたっていれば、見本を見るURLが切れている。
  const reread = () => {
    if (Date.now() - list.dataUpdatedAt > STALE_MS && !list.isFetching) void list.refetch();
  };

  const isFull = use.data !== undefined && isNearlyFull(use.data);
  const groups = isTrash(view)
    ? [{ name: null, files }]
    : [...Map.groupBy(files, (file) => formatMonth(new Date(file.createdAt)))].map(
        ([name, files]) => ({ name, files }),
      );
  const isEmpty = list.isSuccess && !files.length && !list.hasNextPage;
  const movable = files.filter(({ mayTrash }) => mayTrash);
  return (
    <>
      <title>{`${view.name === 'すべて' ? '' : `${view.name} | `}Brainoid Drive`}</title>
      <h1 className="unseen">画像と録音</h1>
      {isFull && <StorageBar />}
      <div className="filters">
        <nav className="choices" aria-label="見るもの">
          {VIEWS.map((one) => (
            <Link
              key={one.name}
              to={pathTo(one, month)}
              replace
              aria-current={one === view ? 'page' : undefined}
            >
              {one.name}
            </Link>
          ))}
        </nav>
        {isTrash(view) ? <EmptyTrash /> : <MonthField view={view} month={month} />}
        {(chosen || movable.length > 0) && (
          <button type="button" onClick={() => setChosen(chosen ? null : new Map())}>
            {chosen ? 'やめる' : '選ぶ'}
          </button>
        )}
        {mayAdd && !isTrash(view) && !chosen && <AddButton />}
      </div>
      {view.about && !isEmpty && <p className="about-view">{view.about}</p>}
      {!isTrash(view) && <Arriving />}
      {groups.map(({ name, files }) => (
        <section key={name} className="month">
          {name && <h2>{name}</h2>}
          <ul className="tiles">
            {files.map((file) => (
              <li key={file.id}>
                <Tile
                  file={file}
                  isChosen={chosen ? chosen.has(file.id) : null}
                  onChoose={() => toggle(file)}
                  onBroken={reread}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {isEmpty && (
        <p className="empty">
          {month ? '当てはまるものは、ありません。' : view.empty}
          {mayAdd &&
            !month &&
            view.isInviting &&
            '「画像を入れる」から、直接入れることもできます。'}
        </p>
      )}
      <More list={list} />
      {!isFull && <StorageBar />}
      {chosen ? (
        <div className="tray">
          <span role="status">
            {chosen.size ? `${chosen.size}件を選んでいます` : '片付けるものを選んでください'}
          </span>
          {chosen.size < movable.length && (
            <button
              type="button"
              className="quiet"
              onClick={() => setChosen(new Map(movable.map((file) => [file.id, file])))}
            >
              すべて選ぶ
            </button>
          )}
          <MoveButton
            files={[...chosen.values()]}
            isTrashed={isTrash(view)}
            onMoved={(files) => {
              setChosen(null);
              setMoved(files);
            }}
          />
        </div>
      ) : (
        moved.length > 0 && (
          <div className="tray">
            <span role="status">
              {moved.length}件を{isTrash(view) ? '元に戻しました' : 'ごみ箱に入れました'}
            </span>
            {!isTrash(view) && <MoveButton files={moved} isTrashed onMoved={() => setMoved([])} />}
          </div>
        )
      )}
    </>
  );
}

/** これより前に読んだ一覧なら、読み直せば見えるかもしれない。 */
const STALE_MS = 60_000;

/** 時期は、画像や録音に切り替えても、そのままにする。 */
function pathTo(view: View, month: string | null): string {
  const params = new URLSearchParams(view.where as Record<string, string>);
  if (month && !isTrash(view)) params.set('month', month);
  return params.size ? `/?${params}` : '/';
}

function MonthField({ view, month }: { view: View; month: string | null }) {
  const [, setParams] = useSearchParams();
  const months = useMonths({ kind: view.where.kind, timeZone });
  // 絞った月に、もう何もなくても、いま何で絞っているかは見せる。
  const names = [...new Set([...(month ? [month] : []), ...(months.data ?? [])])].sort().reverse();
  if (!names.length) return null;
  return (
    <select
      aria-label="時期"
      value={month ?? ''}
      onChange={({ currentTarget: { value } }) =>
        setParams(
          (params) => {
            if (value) params.set('month', value);
            else params.delete('month');
            return params;
          },
          { replace: true },
        )
      }
    >
      <option value="">すべての時期</option>
      {names.map((name) => (
        <option key={name} value={name}>
          {nameMonth(name)}
        </option>
      ))}
    </select>
  );
}

/** 下のほうまで見ると、続きを読む。自分で押してもよい。 */
function More({ list }: { list: ReturnType<typeof useFiles>['list'] }) {
  const button = useRef<HTMLButtonElement>(null);
  const { hasNextPage, isFetching, isError, fetchNextPage } = list;
  const canRead = hasNextPage && !isFetching && !isError;
  useEffect(() => {
    if (!canRead || !button.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage();
      },
      { rootMargin: '600px' },
    );
    observer.observe(button.current);
    return () => observer.disconnect();
  }, [canRead, fetchNextPage]);
  return (
    <>
      <Notice error={list.error} onRetry={() => list.refetch()} />
      {hasNextPage && (
        <button
          ref={button}
          type="button"
          className="more"
          disabled={isFetching}
          onClick={() => fetchNextPage()}
        >
          続きを表示
        </button>
      )}
    </>
  );
}
