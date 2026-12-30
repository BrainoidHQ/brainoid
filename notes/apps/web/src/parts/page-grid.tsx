import type { ListedPage } from '@brainoid/contract';
import { useState } from 'react';
import { Link } from 'react-router';
import { pagePath } from '../links.ts';
import { KindMark, ProvisionalMark } from './page-lines.tsx';

/** ページの一覧を、カバー画像とタイトルで並べる。画像のないページは、本文の書き出しを見せる。 */
export const PageGrid = ({ slug, pages }: { slug: string; pages: readonly ListedPage[] }) => (
  <ul className="grid">
    {pages.map((page) => (
      <li key={page.id}>
        <Card slug={slug} page={page} />
      </li>
    ))}
  </ul>
);

function Card({ slug, page }: { slug: string; page: ListedPage }) {
  const { title, kind, cover, excerpt, isProvisional } = page;
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <Link className="card" to={pagePath(slug, title)}>
      <span className="card-title">
        {title}
        <KindMark kind={kind} />
        {isProvisional && <ProvisionalMark />}
      </span>
      {cover && cover !== broken ? (
        <img
          src={cover}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBroken(cover)}
        />
      ) : (
        excerpt && <small>{excerpt}</small>
      )}
    </Link>
  );
}
