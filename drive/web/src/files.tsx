import type { ListFiles, StoredFile } from '@brainoid/drive-contract';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AddButton, Arriving } from './adding.tsx';
import { HomeHeading, useHome } from './home.tsx';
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
    empty: 'まだ何もありません。ノートに追加した画像と録音がここに表示されます。',
    isInviting: true,
  },
  { name: '画像', where: { kind: 'image' }, empty: 'まだ画像はありません。', isInviting: true },
  { name: '録音', where: { kind: 'recording' }, empty: 'まだ録音はありません。' },
  {
    name: '未使用',
    where: { in: 'unlinked' },
    about: 'どのノートでも使われていないファイルです。',
    empty: '使われていないファイルはありません。',
  },
  {
    name: 'ごみ箱',
    where: { in: 'trash' },
    about: 'ごみ箱に入れてから30日後に、完全に削除されます。',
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
  const { homes, project, home } = useHome();
  const names = [view.name === 'すべて' ? null : view.name, project && home?.name];
  return (
    <>
      <title>{[...names, 'Brainoid Drive'].filter(Boolean).join(' | ')}</title>
      <HomeHeading>{mayAdd && !isTrash(view) && <AddButton />}</HomeHeading>
      {/* 絞り方を変えたら、選んでいたものも忘れる。 */}
      <Files
        key={`${view.name} ${project} ${month}`}
        view={view}
        project={project}
        month={month}
        mayAdd={mayAdd}
        isMixed={!project && homes !== undefined && homes.length > 1}
      />
    </>
  );
}

interface FilesProps {
  view: View;
  project: string | null;
  month: string | null;
  mayAdd: boolean;
  /** いくつものプロジェクトのものが並ぶ。どれに入っているかを、1つずつに出す。 */
  isMixed: boolean;
}

function Files({ view, project, month, mayAdd, isMixed }: FilesProps) {
  const narrowed = { ...(project && { project }), timeZone };
  const { list, files } = useFiles({ ...view.where, ...(month && { month }), ...narrowed });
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
      {isFull && <StorageBar />}
      <div className="filters">
        <nav className="choices" aria-label="表示するファイル">
          {VIEWS.map((one) => (
            <Link
              key={one.name}
              to={pathTo(one, project, month)}
              replace
              aria-current={one === view ? 'page' : undefined}
            >
              {one.name}
            </Link>
          ))}
        </nav>
        {!isTrash(view) && (
          <MonthField wanted={{ kind: view.where.kind, ...narrowed }} month={month} />
        )}
        {/* 空にすると、どのプロジェクトのものも消える。1つだけを見ているときは、押せないようにする。 */}
        {isTrash(view) && !project && <EmptyTrash />}
        {(chosen || movable.length > 0) && (
          <button type="button" onClick={() => setChosen(chosen ? null : new Map())}>
            {chosen ? 'キャンセル' : '選択'}
          </button>
        )}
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
                  home={isMixed ? file.project?.name : undefined}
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
          {month ? '該当するファイルはありません。' : view.empty}
          {mayAdd && !month && view.isInviting && '「画像を追加」から直接追加することもできます。'}
        </p>
      )}
      <More list={list} />
      {!isFull && <StorageBar />}
      {chosen ? (
        <div className="tray">
          <span role="status">
            {chosen.size ? `${chosen.size}件を選択中` : '整理するファイルを選択してください'}
          </span>
          {chosen.size < movable.length && (
            <button
              type="button"
              className="quiet"
              onClick={() => setChosen(new Map(movable.map((file) => [file.id, file])))}
            >
              すべて選択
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

/** プロジェクトと時期は、画像や録音に切り替えても、そのままにする。 */
function pathTo(view: View, project: string | null, month: string | null): string {
  const params = new URLSearchParams(view.where as Record<string, string>);
  if (project) params.set('project', project);
  if (month && !isTrash(view)) params.set('month', month);
  return params.size ? `/?${params}` : '/';
}

function MonthField({ wanted, month }: { wanted: ListFiles; month: string | null }) {
  const [, setParams] = useSearchParams();
  const months = useMonths(wanted);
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
