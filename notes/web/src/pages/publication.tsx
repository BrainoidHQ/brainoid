import type { NoteSummary, ProjectSummary } from '@brainoid/notes-contract';
import { getContactEmail } from '@brainoid/shared-web/contact.ts';
import { ContactLink } from '@brainoid/shared-web/parts/contact-link.tsx';
import { CopyButton } from '@brainoid/shared-web/parts/copy-button.tsx';
import { formatDate } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { notePath, previewPath, projectPath } from '../links.ts';

const publishedKey = (slug: string) => ['projects', slug, 'published'];

interface PublicationProps {
  project: ProjectSummary;
  note: NoteSummary;
  onChanged(note: NoteSummary): void;
}

/** 一般公開していることと、運営する人に止められたことを、参加者のだれにでも、ノートの上で知らせる。 */
export function PublicMark(props: PublicationProps) {
  const [isOpen, setOpen] = useState(false);
  const { isPublic, isPublicationStopped } = props.note;
  return (
    <>
      {(isPublic || isPublicationStopped) && (
        <button
          type="button"
          className={isPublicationStopped ? 'public-mark danger' : 'public-mark'}
          onClick={() => setOpen(true)}
        >
          {isPublicationStopped ? '公開が停止されています' : '公開中'}
        </button>
      )}
      {isOpen && <PublicationDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

/** 一般公開を切り替える。公開したら、そのままURLを見せる。 */
export function PublicationDialog({
  project,
  note,
  onChanged,
  onClose,
}: PublicationProps & { onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => dialog.current?.showModal(), []);
  const queries = useQueryClient();
  const change = useMutation({
    mutationFn: (isPublic: boolean) =>
      isPublic ? api.publishNote(project.slug, note.id) : api.unpublishNote(project.slug, note.id),
    onSuccess: (changed) => {
      onChanged(changed);
      if (!changed.isPublic) dialog.current?.close();
      return queries.invalidateQueries({ queryKey: publishedKey(project.slug) });
    },
  });
  const isOwner = project.role === 'owner';
  const { isPublic, isPublicationStopped } = note;
  const canPublish = isOwner && !isPublic && !isPublicationStopped;

  return (
    <dialog ref={dialog} aria-labelledby={titleId} onClose={onClose}>
      <h2 id={titleId}>
        {isPublicationStopped
          ? `「${note.title}」の一般公開は、運営者によって停止されています`
          : isPublic
            ? `「${note.title}」を一般公開しています`
            : `「${note.title}」を一般公開しますか？`}
      </h2>
      {isPublicationStopped ? (
        <Stopped slug={project.slug} noteId={note.id} />
      ) : isPublic ? (
        <Published path={notePath(project.slug, note.title)} isOwner={isOwner} />
      ) : (
        <Unpublished projectName={project.name} />
      )}
      <Notice error={change.error} />
      {/* 「公開する」を2回押しても、公開をやめてしまわないように、同じ場所には「閉じる」を置く。 */}
      <div className="actions">
        {isPublic && isOwner && (
          <button
            type="button"
            className="danger"
            disabled={change.isPending}
            onClick={() => change.mutate(false)}
          >
            公開を終了
          </button>
        )}
        <button type="button" onClick={() => dialog.current?.close()}>
          {canPublish ? 'キャンセル' : '閉じる'}
        </button>
        {canPublish && (
          <button
            type="button"
            className="primary"
            disabled={change.isPending}
            onClick={() => change.mutate(true)}
          >
            公開する
          </button>
        )}
      </div>
    </dialog>
  );
}

function Unpublished({ projectName }: { projectName: string }) {
  return (
    <div className="about">
      <p>
        ログインしていない人も含め、だれでも同じURLで閲覧できるようになります。編集はできません。
      </p>
      <p>
        プロジェクト名「{projectName}
        」と、公開中のノートの一覧も表示されます。このノートも一覧に載るため、URLを知らない人も開けます。
      </p>
      <p>
        タイトル、型とプロパティ、本文が表示されます。今後書き加えた内容やAIの返事も、そのまま表示されます。
      </p>
      <p>
        参加者、履歴、関連ノートは表示されません。メンションとアイコンの名前は「メンバー」と表示されます。
      </p>
      <p>公開していないノートへのリンクは開けなくなりますが、リンクの文字は表示されます。</p>
    </div>
  );
}

function Stopped({ slug, noteId }: { slug: string; noteId: string }) {
  const stop = useQuery({
    queryKey: ['projects', slug, 'publication-stop', noteId],
    queryFn: () => api.getPublicationStop(slug, noteId),
    staleTime: 0,
  });
  const contactEmail = getContactEmail();
  return (
    <>
      <Notice error={stop.error} onRetry={() => stop.refetch()} />
      <div className="about">
        {stop.data && (
          <p className="reason">
            {formatDate(stop.data.stoppedAt)}に停止しました。理由：{stop.data.reason}
          </p>
        )}
        <p>所有者も再公開できません。プロジェクト内では、これまでどおり読み書きできます。</p>
        {contactEmail && (
          <p>
            ご質問や異議がある場合は、
            <ContactLink email={contactEmail} about="一般公開の停止について" />
            までご連絡ください。
          </p>
        )}
      </div>
    </>
  );
}

function Published({ path, isOwner }: { path: string; isOwner: boolean }) {
  const url = `${location.origin}${path}`;
  // 公開した直後にも、開き直したときにも、そのままコピーできるようにする。
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  return (
    <>
      <div className="about">
        <p>
          ログインしていない人も含め、だれでもこのURLで現在の内容を閲覧できます。プロジェクトの参加者には、通常の編集画面が表示されます。
        </p>
      </div>
      <div className="fresh">
        <label>
          公開のURL
          <input
            ref={field}
            readOnly
            value={url}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
        <CopyButton text={url} />
      </div>
      <a href={previewPath(path)} target="_blank" rel="noreferrer">
        ほかの人にどう見えるかを確認
      </a>
      {isOwner && (
        <div className="about">
          <p>公開を終了すると、プロジェクトの参加者だけが読めるようになります。</p>
        </div>
      )}
    </>
  );
}

/** 設定の画面で見せる、一般公開しているノートと、運営する人に止められたノート。 */
export function PublishedNotes({ project }: { project: ProjectSummary }) {
  const published = useQuery({
    queryKey: publishedKey(project.slug),
    queryFn: () => api.listPublishedNotes(project.slug),
    staleTime: 0,
  });
  if (!published.data?.length) return <Notice error={published.error} />;
  return (
    <section>
      <h2>一般公開しているノート</h2>
      {published.data.some(({ isPublic }) => isPublic) && (
        <p>
          ログインしていない人も含め、だれでも閲覧できます。プロジェクトのURLを開いた人には、
          <a href={previewPath(projectPath(project.slug))} target="_blank" rel="noreferrer">
            公開中のノートの一覧
          </a>
          が表示されます。
        </p>
      )}
      <ul className="lines">
        {published.data.map((note) => (
          <PublishedLine key={note.id} project={project} note={note} />
        ))}
      </ul>
    </section>
  );
}

function PublishedLine({ project, note }: { project: ProjectSummary; note: NoteSummary }) {
  const { slug } = project;
  const queries = useQueryClient();
  const unpublish = useMutation({
    mutationFn: () => api.unpublishNote(slug, note.id),
    onSuccess: () => queries.invalidateQueries({ queryKey: ['projects', slug] }),
  });
  return (
    <li>
      <div className="line">
        <span className="body">
          <Link to={notePath(slug, note.title)}>{note.title}</Link>
          {note.isPublicationStopped && <small>運営者が一般公開を停止しています。</small>}
        </span>
        {note.isPublic && (
          <a href={previewPath(notePath(slug, note.title))} target="_blank" rel="noreferrer">
            表示を確認
          </a>
        )}
        {note.isPublic && project.role === 'owner' && (
          <button
            type="button"
            className="quiet"
            aria-label={`「${note.title}」の公開を終了`}
            disabled={unpublish.isPending}
            onClick={() => unpublish.mutate()}
          >
            公開を終了
          </button>
        )}
      </div>
      <Notice error={unpublish.error} />
    </li>
  );
}
