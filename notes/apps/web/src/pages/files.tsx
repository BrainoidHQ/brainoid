import type { StorageUse, StoredFile } from '@brainoid/contract';
import { fileUrl } from '@brainoid/document';
import { Confirm } from '@brainoid/shared-web/parts/confirm.tsx';
import {
  formatDate,
  formatDay,
  formatMegabytes,
  formatTime,
} from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { api } from '../api.ts';
import { forgetImages } from '../images/images.ts';
import { FILES_PATH, notePath, projectPath, TRASH_PATH } from '../links.ts';
import { MoreButton } from '../parts/more-button.tsx';
import { BROKEN_IMAGE } from '../parts/picture.tsx';

/** 入れた画像と録音の一覧と、1つのファイルの画面。容量は人ごとに数えるので、プロジェクトの外に置く。 */

const filesKey = ['files'];

/** ごみ箱に入れたり、戻したりした。ノートの中の画像の見え方も変わる。 */
function refresh(queries: QueryClient) {
  forgetImages();
  return queries.invalidateQueries({ queryKey: filesKey });
}

export function FilesPage() {
  const [params] = useSearchParams();
  const isTrash = params.get('in') === 'trash';
  const list = useInfiniteQuery({
    queryKey: [...filesKey, 'list', isTrash],
    queryFn: ({ pageParam }) => api.listFiles(isTrash ? 'trash' : 'kept', pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    // 画像を見るURLが10分で切れるので、開くたびに受け取り直す。
    staleTime: 0,
  });
  const files = list.data?.pages.flatMap((page) => page.files) ?? [];
  return (
    <>
      <title>{`${isTrash ? 'ごみ箱' : '画像と録音'} | Brainoid Notes`}</title>
      <nav className="bar">
        <Link to="/">プロジェクト</Link>
      </nav>
      <h1>画像と録音</h1>
      <StorageBar />
      <nav className="choices" aria-label="見る場所">
        <Link to={FILES_PATH} replace aria-current={isTrash ? undefined : 'page'}>
          入れたもの
        </Link>
        <Link to={TRASH_PATH} replace aria-current={isTrash ? 'page' : undefined}>
          ごみ箱
        </Link>
      </nav>
      {isTrash && files.length > 0 && <EmptyTrash />}
      <ul className="lines">
        {files.map((file) => (
          <FileLine key={file.id} file={file} />
        ))}
      </ul>
      {list.isSuccess && !files.length && (
        <p className="empty">
          {isTrash
            ? 'ごみ箱は空です。'
            : 'まだ何もありません。ノートに入れた画像と録音が、ここに並びます。'}
        </p>
      )}
      <MoreButton list={list} />
    </>
  );
}

const useStorageUse = () =>
  useQuery({ queryKey: [...filesKey, 'use'], queryFn: api.getStorageUse, staleTime: 0 });

/** どれだけ使っているか。プロジェクトの一覧にも出す。 */
export function StorageBar() {
  const use = useStorageUse();
  if (!use.data) return <Notice error={use.error} />;
  const { used, trashed, limit } = use.data;
  return (
    <div className="storage">
      <meter min={0} max={limit} value={used} high={limit * 0.9} aria-label="使っている容量" />
      <p>
        {formatBytes(limit)}のうち、{formatBytes(used)}を使っています
        {trashed > 0 && `（ごみ箱の${formatBytes(trashed)}を含む）`}
      </p>
      {isNearlyFull(use.data) && (
        <p>
          いっぱいになると、新しい画像と録音を入れられません。入っているものは、そのまま見られます。
        </p>
      )}
    </div>
  );
}

const isNearlyFull = ({ used, limit }: StorageUse) => used > limit * 0.9;

const GB = 1024 ** 3;
const gigabytes = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 });
const formatBytes = (bytes: number) =>
  bytes >= GB ? `${gigabytes.format(bytes / GB)}GB` : formatMegabytes(bytes);

function FileLine({ file }: { file: StoredFile }) {
  const { id, kind, name, size, createdAt, project, notes, purgeAt, smallUrl } = file;
  const [note] = notes;
  // 録音は、ノートの中で聞き、消す。
  const path =
    kind === 'image' ? fileUrl(id) : project && note ? notePath(project.slug, note) : null;
  const label = (
    <>
      <span className="file-name">{name}</span>
      <small>
        {[
          purgeAt ? `${formatDate(purgeAt)}に完全に消えます` : formatDay(createdAt),
          formatBytes(size),
          project ? project.name : '削除したプロジェクト',
          notes.length
            ? notes.map((title) => `「${title}」`).join('')
            : '使っているノートはありません',
        ].join('・')}
      </small>
    </>
  );
  return (
    <li>
      <div className="line">
        <span className="thumb" aria-hidden="true">
          {smallUrl ? <img src={smallUrl} alt="" loading="lazy" /> : '録音'}
        </span>
        {path ? (
          <Link className="body" to={path}>
            {label}
          </Link>
        ) : (
          <span className="body">{label}</span>
        )}
        {file.mayTrash && <TrashButton file={file} isQuiet />}
      </div>
    </li>
  );
}

interface TrashButtonProps {
  file: StoredFile;
  /** 一覧では、行ごとに並ぶので目立たせない。 */
  isQuiet?: boolean;
}

/** ごみ箱に入れるか、元に戻す。どちらも、すぐにやり直せるので、確かめずに行う。 */
function TrashButton({ file: { id, name, purgeAt }, isQuiet }: TrashButtonProps) {
  const queries = useQueryClient();
  const isTrashed = purgeAt !== null;
  const move = useMutation({
    mutationFn: () => (isTrashed ? api.restoreFile(id) : api.trashFile(id)),
    onSuccess: () => refresh(queries),
  });
  const action = isTrashed ? '元に戻す' : 'ごみ箱に入れる';
  return (
    <>
      <button
        type="button"
        className={isQuiet ? 'quiet' : undefined}
        aria-label={`「${name}」を${action}`}
        disabled={move.isPending}
        onClick={() => move.mutate()}
      >
        {action}
      </button>
      <Notice error={move.error} />
    </>
  );
}

function EmptyTrash() {
  const queries = useQueryClient();
  const trashed = useStorageUse().data?.trashed ?? 0;
  const [isAsking, setAsking] = useState(false);
  const empty = useMutation({
    mutationFn: api.emptyTrash,
    onSuccess: async () => {
      setAsking(false);
      await refresh(queries);
    },
  });
  return (
    <p>
      <button type="button" className="danger" onClick={() => setAsking(true)}>
        ごみ箱を空にする
      </button>
      {isAsking && (
        <Confirm
          title="ごみ箱を空にしますか？"
          action="完全に消す"
          pending={empty.isPending}
          error={empty.error}
          onConfirm={() => empty.mutate()}
          onClose={() => {
            setAsking(false);
            empty.reset();
          }}
        >
          <p>{formatBytes(trashed)}が空きます。消した画像は、元に戻せません。</p>
        </Confirm>
      )}
    </p>
  );
}

// ---- 1つのファイル ----

export function FilePage() {
  const { fileId = '' } = useParams();
  const isId = /^[0-9a-f-]{36}$/.test(fileId);
  const file = useQuery({
    queryKey: [...filesKey, 'one', fileId],
    queryFn: () => api.getFile(fileId),
    enabled: isId,
    // 開いたり保存したりするURLが、10分で切れる。
    staleTime: 0,
    refetchInterval: 9 * 60_000,
  });
  const [broken, setBroken] = useState<string | null>(null);
  if (!isId) return <Navigate to={FILES_PATH} replace />;
  if (!file.data) return <Notice error={file.error} onRetry={() => file.refetch()} />;
  const { name, kind, size, createdAt, project, notes, purgeAt, mayTrash } = file.data;
  const { smallUrl, url, downloadUrl } = file.data;
  return (
    <>
      <title>{`${name} | Brainoid Notes`}</title>
      <nav className="bar">
        {project ? (
          <Link to={projectPath(project.slug)}>{project.name}</Link>
        ) : (
          <Link to={FILES_PATH}>画像と録音</Link>
        )}
      </nav>
      <article className="sheet file">
        <h1>{name}</h1>
        {purgeAt && (
          <p className="notice calm" role="status">
            ごみ箱に入っています。{formatDate(purgeAt)}に完全に消えます。
          </p>
        )}
        {kind === 'image' &&
          (smallUrl && broken !== smallUrl ? (
            <img src={smallUrl} alt={name} onError={() => setBroken(smallUrl)} />
          ) : (
            <p>{BROKEN_IMAGE}</p>
          ))}
        <dl className="fact-list">
          <Fact name="入れた日">{formatTime(createdAt)}</Fact>
          <Fact name="大きさ">{formatBytes(size)}</Fact>
          <Fact name="ノート">
            {notes.length && project
              ? notes.map((title, index) => (
                  <span key={title}>
                    {index > 0 && '、'}
                    <Link to={notePath(project.slug, title)}>{title}</Link>
                  </span>
                ))
              : '使っているノートはありません'}
          </Fact>
        </dl>
        <div className="actions">
          <a className="button" href={url} target="_blank" rel="noreferrer">
            元のファイルを開く
          </a>
          <a className="button" href={downloadUrl}>
            保存
          </a>
          {mayTrash && <TrashButton file={file.data} />}
        </div>
        {mayTrash && !purgeAt && notes.length > 0 && (
          <p className="file-help">ごみ箱に入れると、ノートの中でも見えなくなります。</p>
        )}
      </article>
    </>
  );
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="fact">
    <dt className="fact-name">{name}</dt>
    <dd>{children}</dd>
  </div>
);
