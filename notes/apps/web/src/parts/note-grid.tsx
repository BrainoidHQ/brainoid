import type { ListedNote } from '@brainoid/contract';
import { useState } from 'react';
import { Link } from 'react-router';
import { KindMark, ProvisionalMark, PublishedMark } from './note-lines.tsx';

/** カードに見せるもの。外の人に見せる一覧では、印になるものは届かない。 */
type CardNote = Pick<ListedNote, 'title' | 'excerpt' | 'cover'> & Partial<ListedNote>;

interface NoteGridProps {
  notes: readonly CardNote[];
  pathOf(title: string): string;
}

/** ノートの一覧を、カバー画像とタイトルで並べる。画像のないノートは、本文の書き出しを見せる。 */
export const NoteGrid = ({ notes, pathOf }: NoteGridProps) => (
  <ul className="grid">
    {notes.map((note) => (
      <li key={note.id ?? note.title}>
        <Card note={note} path={pathOf(note.title)} />
      </li>
    ))}
  </ul>
);

function Card({ note, path }: { note: CardNote; path: string }) {
  const { title, kind = 'note', cover, excerpt, isProvisional, isPublic } = note;
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <Link className="card" to={path}>
      <span className="card-title">
        {title}
        <KindMark kind={kind} />
        {isProvisional && <ProvisionalMark />}
        {isPublic && <PublishedMark />}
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
