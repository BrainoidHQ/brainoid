import type { StoredFileDetail } from '@brainoid/drive/contract';
import { projectPath } from '@brainoid/shared-web/links.ts';
import { formatDate, formatDay, formatLength } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { notesUrl } from '@brainoid/shared-web/urls.ts';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { driveApi, filesKey } from './api.ts';
import { MoveButton } from './moving.tsx';
import { formatBytes } from './storage.tsx';

/** 1つのファイル。大きく見て、どのノートにつながっているかをたどる。 */
export function FilePage() {
  const { fileId = '' } = useParams();
  const isId = /^[0-9a-f-]{36}$/.test(fileId);
  const file = useQuery({
    queryKey: [...filesKey, 'one', fileId],
    queryFn: () => driveApi.getFile(fileId),
    enabled: isId,
    // 開いたり保存したりするURLが、10分で切れる。
    staleTime: 0,
    refetchInterval: 9 * 60_000,
  });
  if (!isId) return <Navigate to="/" replace />;
  return (
    <>
      <nav className="bar">
        <BackLink />
      </nav>
      {file.data ? (
        <FileView key={fileId} file={file.data} />
      ) : (
        <Notice error={file.error} onRetry={() => file.refetch()} />
      )}
    </>
  );
}

/** 一覧から来たときは、見ていた場所まで戻る。ノートから来たときは、一覧を新しく開く。 */
function BackLink() {
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from;
  return (
    <Link
      to={`/${from ?? ''}`}
      onClick={(event) => {
        if (from === undefined || event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        navigate(-1);
      }}
    >
      ← 一覧に戻る
    </Link>
  );
}

function FileView({ file }: { file: StoredFileDetail }) {
  const { id, name, kind, size, seconds, createdAt, owner, project, links, purgeAt } = file;
  const isImage = kind === 'image';
  const [isCopied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(`![](/files/${id})`).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  return (
    <div className="viewer">
      <title>{`${name} | Brainoid Drive`}</title>
      <div className="shown">{isImage ? <Photo file={file} /> : <Player url={file.url} />}</div>
      <div>
        <h1>{name}</h1>
        {purgeAt && (
          <p className="notice calm" role="status">
            ごみ箱に入っています。{formatDate(purgeAt)}に完全に削除されます。
          </p>
        )}
        <dl>
          {project && (
            <Fact name="ノート">
              {links.length
                ? links.map(({ title, path }) => (
                    <a key={path} href={notesUrl(path)}>
                      {title}
                    </a>
                  ))
                : 'どのノートでも使われていません'}
            </Fact>
          )}
          <Fact name="プロジェクト">
            {project ? (
              <a href={notesUrl(projectPath(project.slug))}>{project.name}</a>
            ) : (
              '削除したプロジェクト'
            )}
          </Fact>
          <Fact name="追加日">{formatDay(createdAt)}</Fact>
          {owner && (
            <Fact name="追加した人">
              {owner.displayName}
              {owner.isMe && '（自分）'}
            </Fact>
          )}
          {seconds !== null && <Fact name="長さ">{formatLength(seconds)}</Fact>}
          <Fact name="サイズ">{formatBytes(size)}</Fact>
        </dl>
        <div className="actions">
          {isImage && project && !purgeAt && (
            <button type="button" onClick={() => void copy()}>
              ノートに貼り付け用にコピー
            </button>
          )}
          <a className="button" href={file.url} target="_blank" rel="noreferrer">
            元のファイルを開く
          </a>
          <a className="button" href={file.downloadUrl}>
            保存
          </a>
          {file.mayTrash && <MoveButton files={[file]} isTrashed={purgeAt !== null} />}
        </div>
        <p className="about-view" role="status">
          {isCopied &&
            `コピーしました。「${project?.name}」のノートに貼り付けると、画像が表示されます。`}
        </p>
        {!isImage && <p className="about-view">録音は、追加先のノートで削除できます。</p>}
      </div>
    </div>
  );
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
);

/** 縮小版を見せる。読み直すたびにURLが変わるので、見えている間は、最初のものを使い続ける。 */
function Photo({ file: { name, smallUrl } }: { file: StoredFileDetail }) {
  const [url] = useState(smallUrl);
  const [isBroken, setBroken] = useState(false);
  if (!url || isBroken) return <p>画像を表示できません</p>;
  return <img src={url} alt={name} onError={() => setBroken(true)} />;
}

/** 聞いている途中でURLが切れたら、新しいURLで、続きから聞く。 */
function Player({ url }: { url: string }) {
  const [playing, setPlaying] = useState(url);
  const resumeAt = useRef(0);
  return (
    // biome-ignore lint/a11y/useMediaCaption: 話している言葉は、録音を入れたノートで読める
    <audio
      controls
      preload="metadata"
      aria-label="録音"
      src={playing}
      onError={({ currentTarget }) => {
        if (playing === url) return;
        resumeAt.current = currentTarget.currentTime;
        setPlaying(url);
      }}
      onLoadedMetadata={({ currentTarget }) => {
        if (!resumeAt.current) return;
        currentTarget.currentTime = resumeAt.current;
        resumeAt.current = 0;
        void currentTarget.play().catch(() => {});
      }}
    />
  );
}
