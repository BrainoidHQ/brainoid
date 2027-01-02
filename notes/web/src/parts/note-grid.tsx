import type { ListedNote } from '@brainoid/notes-contract';
import { Link } from 'react-router';
import { KindMark, ProvisionalMark, PublishedMark } from './note-lines.tsx';
import { Cover } from './picture.tsx';

/** カードに見せるもの。外部の人に見せる一覧では、印になるものは届かない。 */
type CardNote = Pick<ListedNote, 'title' | 'excerpt' | 'cover'> & Partial<ListedNote>;

interface NoteGridProps {
  slug: string;
  notes: readonly CardNote[];
  pathOf(title: string): string;
}

/** ノートの一覧を、カバー画像とタイトルで並べる。画像のないノートは、本文の書き出しを見せる。 */
export const NoteGrid = ({ slug, notes, pathOf }: NoteGridProps) => (
  <ul className="grid">
    {notes.map((note) => (
      <li key={note.id ?? note.title}>
        <Card slug={slug} note={note} path={pathOf(note.title)} />
      </li>
    ))}
  </ul>
);

function Card({ slug, note, path }: { slug: string; note: CardNote; path: string }) {
  const { title, kind = 'note', cover, excerpt, isProvisional, isPublic } = note;
  const opening = excerpt && <small>{excerpt}</small>;
  return (
    <Link className="card" to={path}>
      <span className="card-title">
        {title}
        <KindMark kind={kind} />
        {isProvisional && <ProvisionalMark />}
        {isPublic && <PublishedMark />}
      </span>
      {cover ? (
        <Cover slug={slug} url={cover}>
          {opening}
        </Cover>
      ) : (
        opening
      )}
    </Link>
  );
}
