import type { ListedNote } from '@brainoid/contract';
import { useState } from 'react';
import { Link } from 'react-router';
import { notePath } from '../links.ts';
import { KindMark, ProvisionalMark } from './note-lines.tsx';

/** ノートの一覧を、カバー画像とタイトルで並べる。画像のないノートは、本文の書き出しを見せる。 */
export const NoteGrid = ({ slug, notes }: { slug: string; notes: readonly ListedNote[] }) => (
  <ul className="grid">
    {notes.map((note) => (
      <li key={note.id}>
        <Card slug={slug} note={note} />
      </li>
    ))}
  </ul>
);

function Card({ slug, note }: { slug: string; note: ListedNote }) {
  const { title, kind, cover, excerpt, isProvisional } = note;
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <Link className="card" to={notePath(slug, title)}>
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
