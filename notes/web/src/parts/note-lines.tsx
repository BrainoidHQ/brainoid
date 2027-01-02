import {
  NOTE_KIND_NAMES,
  type NoteKind,
  type NoteSummary,
  type SearchResult,
} from '@brainoid/notes-contract';
import { formatDate } from '@brainoid/shared-web/parts/format.ts';
import { Link } from 'react-router';
import { notePath } from '../links.ts';

/** ノートの一覧。1行に、タイトルと、本文の書き出しか見つかった場所。 */
export function NoteLines(props: { slug: string; notes: readonly (NoteSummary | SearchResult)[] }) {
  return (
    <ul className="lines">
      {props.notes.map((note) => (
        <li key={note.id}>
          <Link className="line" to={notePath(props.slug, note.title)}>
            <span className="body">
              {note.title}
              <KindMark kind={note.kind} />
              {note.isProvisional && <ProvisionalMark />}
              {'isPublic' in note && note.isPublic && <PublishedMark />}
              <Preview note={note} />
            </span>
            <span className="meta">{formatDate(note.updatedAt)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** ただのノートではないものに付ける、種類の印。 */
export const KindMark = ({ kind }: { kind: NoteKind }) =>
  kind === 'note' ? null : (
    <span className="mark kind" data-kind={kind}>
      {NOTE_KIND_NAMES[kind]}
    </span>
  );

/** エージェントが書いて、まだだれも手を付けていないノートの印。 */
export const ProvisionalMark = () => <span className="mark">仮</span>;

/** 一般公開していて、だれでも読めるノートの印。 */
export const PublishedMark = () => <span className="mark">公開中</span>;

function Preview({ note }: { note: NoteSummary | SearchResult }) {
  if ('excerpt' in note) {
    return note.excerpt && <small className="excerpt">{note.excerpt}</small>;
  }
  if (!note.snippet.length) return null;
  return (
    <small className="snippet">
      {note.snippet.map(({ text, hit }, n) =>
        // biome-ignore lint/suspicious/noArrayIndexKey: 並びが変わらない、1回きりの文字
        hit ? <mark key={n}>{text}</mark> : <span key={n}>{text}</span>,
      )}
    </small>
  );
}
