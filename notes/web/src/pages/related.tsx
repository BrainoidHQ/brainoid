import {
  type CollectedNote,
  type CollectionGroup,
  type LinkingNotes,
  type NoteSummary,
  noteKey,
  type SharedTarget,
} from '@brainoid/notes-contract';
import { Choice, Choices } from '@brainoid/shared-web/parts/choice.tsx';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api.ts';
import { connectionsKey, notePath } from '../links.ts';
import { type ListForm, ListFormChoices, useListForm } from '../parts/list-form.tsx';
import { NoteGrid } from '../parts/note-grid.tsx';
import { KindMark, NoteLines, ProvisionalMark } from '../parts/note-lines.tsx';
import { plainValue, ValueTexts } from '../parts/value-text.tsx';

interface RelatedProps {
  slug: string;
  title: string;
  /** まだないノート。同期サーバーから知らせが来ないので、ときどき見に行く。 */
  isDraft: boolean;
  /** もう上に並んでいるノート。ただのリンクとしては、重ねて並べない。 */
  shown?: ReadonlySet<string> | undefined;
}

/** 本文の下に出る、つながっているノート。何もつながっていなければ、何も出さない。 */
export function Related({ slug, title, isDraft, shown }: RelatedProps) {
  const [isAll, setIsAll] = useState(false);
  const related = useQuery({
    queryKey: [...connectionsKey(slug), 'related', title, isAll],
    queryFn: () => api.getRelated(slug, title, isAll),
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchInterval: isDraft ? 5_000 : false,
  });
  // 読めなくても本文は書ける。じゃまをせず、次に読めたときに出す。
  if (!related.data) return null;
  const { shared, collected } = related.data;
  const linking = shown?.size
    ? related.data.linking.flatMap((group) => withoutShown(group, shown))
    : related.data.linking;
  if (!linking.length && !shared.length && !collected) return null;

  return (
    <aside className="related" aria-label="つながっているノート">
      {collected > 0 && <Collection slug={slug} title={title} isDraft={isDraft} />}
      {linking.map((group) => (
        <Linking
          key={`linking ${group.relation}`}
          slug={slug}
          group={group}
          onShowAll={isAll ? null : () => setIsAll(true)}
        />
      ))}
      {shared.map((group) => (
        <Shared key={`shared ${group.title}`} slug={slug} group={group} />
      ))}
    </aside>
  );
}

function withoutShown(group: LinkingNotes, shown: ReadonlySet<string>): LinkingNotes[] {
  if (group.relation) return [group];
  const notes = group.notes.filter(({ id }) => !shown.has(id));
  const total = group.total - (group.notes.length - notes.length);
  return total > 0 ? [{ ...group, notes, total }] : [];
}

function Linking(props: { slug: string; group: LinkingNotes; onShowAll: (() => void) | null }) {
  const { slug, group, onShowAll } = props;
  const rest = group.total - group.notes.length;
  return (
    <section>
      <h2>
        {group.relation ? (
          <Link to={notePath(slug, group.relation)}>{group.relation}</Link>
        ) : (
          'このノートへのリンク'
        )}
      </h2>
      <NoteLines slug={slug} notes={group.notes} />
      {rest > 0 && <Rest count={rest} onShowAll={onShowAll} />}
    </section>
  );
}

function Rest({ count, onShowAll }: { count: number; onShowAll: (() => void) | null }) {
  return onShowAll ? (
    <button type="button" onClick={onShowAll}>
      残りの{count}件も表示
    </button>
  ) : (
    <p>ほかに{count}件あります。</p>
  );
}

function Shared({ slug, group }: { slug: string; group: SharedTarget }) {
  const rest = group.total - group.notes.length;
  return (
    <section>
      <h2>
        <Link to={notePath(slug, group.title)}>{group.title}</Link>
        <span className="meta">
          {group.relation ? `${group.relation}が同じ` : '同じリンクがある'}
        </span>
      </h2>
      <NoteLines slug={slug} notes={group.notes} />
      {rest > 0 && (
        <Link className="rest" to={notePath(slug, group.title)}>
          「{group.title}」で残りの{rest}件も見る
        </Link>
      )}
    </section>
  );
}

// ---- 型のノートと、関係名のノート ----

/** 型に「本」を選んだノートの一覧。まとめ方と並べ方はURLに残るので、そのまま人に渡せる。 */
function Collection({ slug, title, isDraft }: RelatedProps) {
  const [params, setParams] = useSearchParams();
  const by = params.get('by') ?? '';
  const [form, setForm] = useListForm(`${slug}/${noteKey(title)}`);
  const collection = useQuery({
    queryKey: [...connectionsKey(slug), 'collection', title, by],
    queryFn: () => api.getCollection(slug, title, by),
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchInterval: isDraft ? 5_000 : false,
  });
  if (!collection.data) return null;
  const { kind, relations, columns, groups, total, shown } = collection.data;
  const groupBy = (relation: string) =>
    setParams(relation ? { by: relation } : {}, { replace: true, preventScrollReset: true });
  const isGrouped = kind === 'relation' || Boolean(by);
  const notes = groups[0]?.notes ?? [];

  return (
    <section>
      <h2>
        {kind === 'type' ? `「${title}」のノート` : `${title}ごとのノート`}
        <span className="meta">{total}件</span>
      </h2>
      <div className="views">
        {relations.length > 0 && (
          <Choices label="表示方法">
            <Choice isChosen={!by} onChoose={() => groupBy('')}>
              新しい順
            </Choice>
            {relations.map((relation) => (
              <Choice key={relation} isChosen={by === relation} onChoose={() => groupBy(relation)}>
                {relation}別
              </Choice>
            ))}
          </Choices>
        )}
        <ListFormChoices form={form} onChoose={setForm} />
      </div>
      {isGrouped ? (
        <Groups slug={slug} by={by || title} groups={groups} form={form} />
      ) : form === 'grid' ? (
        // 表で並べ替えてから切り替えたら、その順のまま並べる。
        <NoteGrid
          slug={slug}
          pathOf={(title) => notePath(slug, title)}
          notes={sortNotes(notes, columns, params)}
        />
      ) : columns.length > 0 ? (
        <NoteTable slug={slug} columns={columns} notes={notes} />
      ) : (
        <NoteLines slug={slug} notes={notes} />
      )}
      {shown < total && <p>新しい順に{shown}件を表示しています。</p>}
    </section>
  );
}

interface GroupsProps {
  slug: string;
  by: string;
  groups: CollectionGroup[];
  form: ListForm;
}

function Groups({ slug, by, groups, form }: GroupsProps) {
  return (
    <ul className={form === 'grid' ? 'groups shelves' : 'groups'}>
      {groups.map((group) => (
        <li key={group.title ?? ''}>
          <h3>
            {group.title === null ? (
              `${by}のないノート`
            ) : (
              <Link to={notePath(slug, group.title)}>{group.title}</Link>
            )}
          </h3>
          {form === 'grid' ? (
            <NoteGrid slug={slug} pathOf={(title) => notePath(slug, title)} notes={group.notes} />
          ) : (
            <Titles slug={slug} notes={group.notes} />
          )}
        </li>
      ))}
    </ul>
  );
}

function Titles({ slug, notes }: { slug: string; notes: NoteSummary[] }) {
  return (
    <ul>
      {notes.map((note) => (
        <li key={note.id}>
          <Link to={notePath(slug, note.title)}>{note.title}</Link>
          <KindMark kind={note.kind} />
          {note.isProvisional && <ProvisionalMark />}
        </li>
      ))}
    </ul>
  );
}

/** クラスのノートで決めたプロパティを、列にして並べる。見出しを押すと、その順に並ぶ。 */
function NoteTable(props: { slug: string; columns: readonly string[]; notes: CollectedNote[] }) {
  const { slug, columns, notes } = props;
  const [params, setParams] = useSearchParams();
  const { sort, isDescending } = readSort(params);
  const sortBy = (name: string) => {
    // 同じ見出しを押すたびに、昇順、降順、もとの新しい順と変わる。
    const next: Record<string, string> =
      sort !== name ? { sort: name } : isDescending ? {} : { sort: name, desc: '' };
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const heading = (name: string) => (
    <th
      key={name}
      scope="col"
      aria-sort={sort !== name ? undefined : isDescending ? 'descending' : 'ascending'}
    >
      <button type="button" className="quiet" onClick={() => sortBy(name)}>
        {name}
        <span aria-hidden="true">{sort !== name ? '' : isDescending ? ' ↓' : ' ↑'}</span>
      </button>
    </th>
  );
  return (
    <div className="note-table">
      <table>
        <thead>
          <tr>{[TITLE, ...columns].map(heading)}</tr>
        </thead>
        <tbody>
          {sortNotes(notes, columns, params).map((note) => (
            <tr key={note.id}>
              <th scope="row">
                <Link to={notePath(slug, note.title)}>{note.title}</Link>
                <KindMark kind={note.kind} />
                {note.isProvisional && <ProvisionalMark />}
              </th>
              {columns.map((name, index) => (
                <td key={name}>
                  <ValueTexts slug={slug} values={note.values[index] ?? []} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const TITLE = 'タイトル';
const order = new Intl.Collator('ja', { numeric: true });

const readSort = (params: URLSearchParams) => ({
  sort: params.get('sort') ?? '',
  isDescending: params.has('desc'),
});

function sortNotes(
  notes: readonly CollectedNote[],
  columns: readonly string[],
  params: URLSearchParams,
): readonly CollectedNote[] {
  const { sort, isDescending } = readSort(params);
  const index = columns.indexOf(sort);
  if (index === -1 && sort !== TITLE) return notes;
  const keyOf = (note: CollectedNote) =>
    index === -1 ? note.title : (note.values[index] ?? []).map(plainValue).join('、');
  return notes
    .map((note) => ({ note, key: keyOf(note) }))
    .toSorted((a, b) => {
      // まだ書いていないノートは、どちらの順でも最後に置く。
      if (!a.key || !b.key) return Number(!a.key) - Number(!b.key);
      return order.compare(a.key, b.key) * (isDescending ? -1 : 1);
    })
    .map(({ note }) => note);
}
