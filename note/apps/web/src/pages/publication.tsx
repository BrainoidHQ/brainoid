import type { PageSummary, ProjectSummary } from '@brainoid/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { pagePath, publicPagePath } from '../links.ts';
import { CopyButton } from '../parts/copy-button.tsx';
import { Notice } from '../parts/notice.tsx';

const publishedKey = (slug: string) => ['projects', slug, 'published'];
const publicUrl = (publicId: string) => `${location.origin}${publicPagePath(publicId)}`;

interface PublicationProps {
  project: ProjectSummary;
  page: PageSummary;
  onChanged(page: PageSummary): void;
}

/** 一般公開していることを、参加者のだれにでも、ページの上で知らせる。押すと、URLが出る。 */
export function PublicMark(props: PublicationProps) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      {props.page.publicId && (
        <button type="button" className="public-mark" onClick={() => setOpen(true)}>
          公開中
        </button>
      )}
      {isOpen && <PublicationDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

/** 一般公開を切り替える。公開したら、そのままURLを見せる。 */
export function PublicationDialog({
  project,
  page,
  onChanged,
  onClose,
}: PublicationProps & { onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => dialog.current?.showModal(), []);
  const queries = useQueryClient();
  const change = useMutation({
    mutationFn: (isPublic: boolean) =>
      isPublic ? api.publishPage(project.slug, page.id) : api.unpublishPage(project.slug, page.id),
    onSuccess: (changed) => {
      onChanged(changed);
      if (!changed.publicId) dialog.current?.close();
      return queries.invalidateQueries({ queryKey: publishedKey(project.slug) });
    },
  });
  const isOwner = project.role === 'owner';
  const { publicId } = page;

  return (
    <dialog ref={dialog} aria-labelledby={titleId} onClose={onClose}>
      <h2 id={titleId}>
        {publicId
          ? `「${page.title}」を一般公開しています`
          : `「${page.title}」を一般公開しますか？`}
      </h2>
      {publicId ? <Published publicId={publicId} isOwner={isOwner} /> : <Unpublished />}
      <Notice error={change.error} />
      {/* 「公開する」を2回押しても、公開をやめてしまわないように、同じ場所には「閉じる」を置く。 */}
      <div className="actions">
        {publicId && isOwner && (
          <button
            type="button"
            className="danger"
            disabled={change.isPending}
            onClick={() => change.mutate(false)}
          >
            公開をやめる
          </button>
        )}
        <button type="button" onClick={() => dialog.current?.close()}>
          {publicId ? '閉じる' : 'やめる'}
        </button>
        {!publicId && isOwner && (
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

function Unpublished() {
  return (
    <div className="about">
      <p>
        URLを知っている人は、ログインしなくても読めるようになります。書き換えることはできません。
      </p>
      <p>
        タイトル、型とプロパティ、本文が見えます。このあとに書いたことや、AIの返事も、そのまま見えます。
      </p>
      <p>
        プロジェクトの名前、履歴、つながっているページは見えません。メンションとアイコンの名前は「メンバー」になります。
      </p>
      <p>公開していないページへのリンクは、押せなくなりますが、リンクの文字は残ります。</p>
    </div>
  );
}

function Published({ publicId, isOwner }: { publicId: string; isOwner: boolean }) {
  const url = publicUrl(publicId);
  // 公開した直後にも、開き直したときにも、そのままコピーできるようにする。
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  return (
    <>
      <div className="about">
        <p>このURLを知っている人は、ログインしなくても、いまの内容を読めます。</p>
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
      <a href={url} target="_blank" rel="noreferrer">
        ほかの人からの見え方を確かめる
      </a>
      {isOwner && (
        <div className="about">
          <p>公開をやめると、すぐに読めなくなります。もう一度公開すると、同じURLに戻ります。</p>
        </div>
      )}
    </>
  );
}

/** 設定の画面で見せる、一般公開しているページ。 */
export function PublishedPages({ project }: { project: ProjectSummary }) {
  const published = useQuery({
    queryKey: publishedKey(project.slug),
    queryFn: () => api.listPublishedPages(project.slug),
    staleTime: 0,
  });
  if (!published.data?.length) return <Notice error={published.error} />;
  return (
    <section>
      <h2>一般公開しているページ</h2>
      <p>URLを知っている人は、ログインしなくても読めます。</p>
      <ul className="lines">
        {published.data.map((page) => (
          <PublishedLine key={page.id} project={project} page={page} />
        ))}
      </ul>
    </section>
  );
}

function PublishedLine({ project, page }: { project: ProjectSummary; page: PageSummary }) {
  const { slug } = project;
  const queries = useQueryClient();
  const unpublish = useMutation({
    mutationFn: () => api.unpublishPage(slug, page.id),
    onSuccess: () => queries.invalidateQueries({ queryKey: ['projects', slug] }),
  });
  return (
    <li>
      <div className="line">
        <span className="body">
          <Link to={pagePath(slug, page.title)}>{page.title}</Link>
        </span>
        {page.publicId && (
          <a href={publicPagePath(page.publicId)} target="_blank" rel="noreferrer">
            見え方を確かめる
          </a>
        )}
        {project.role === 'owner' && (
          <button
            type="button"
            className="quiet"
            aria-label={`「${page.title}」の公開をやめる`}
            disabled={unpublish.isPending}
            onClick={() => unpublish.mutate()}
          >
            公開をやめる
          </button>
        )}
      </div>
      <Notice error={unpublish.error} />
    </li>
  );
}
