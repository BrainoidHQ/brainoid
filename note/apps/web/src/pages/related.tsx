import type {
  CollectedPage,
  CollectionGroup,
  LinkingPages,
  PageSummary,
  SharedTarget,
} from '@brainoid/contract';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api.ts';
import { connectionsKey, pagePath } from '../links.ts';
import { KindMark, PageLines, ProvisionalMark } from '../parts/page-lines.tsx';
import { plainValue, ValueTexts } from '../parts/value-text.tsx';

interface RelatedProps {
  slug: string;
  title: string;
  /** まだないページ。同期サーバーから知らせが来ないので、ときどき見に行く。 */
  isDraft: boolean;
}

/** 本文の下に出る、つながっているページ。何もつながっていなければ、何も出さない。 */
export function Related({ slug, title, isDraft }: RelatedProps) {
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
  const { linking, shared, collected } = related.data;
  if (!linking.length && !shared.length && !collected) return null;

  return (
    <aside className="related" aria-label="つながっているページ">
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

function Linking(props: { slug: string; group: LinkingPages; onShowAll: (() => void) | null }) {
  const { slug, group, onShowAll } = props;
  const rest = group.total - group.pages.length;
  return (
    <section>
      <h2>
        {group.relation ? (
          <Link to={pagePath(slug, group.relation)}>{group.relation}</Link>
        ) : (
          'このページへのリンク'
        )}
      </h2>
      <PageLines slug={slug} pages={group.pages} />
      {rest > 0 && <Rest count={rest} onShowAll={onShowAll} />}
    </section>
  );
}

function Rest({ count, onShowAll }: { count: number; onShowAll: (() => void) | null }) {
  return onShowAll ? (
    <button type="button" onClick={onShowAll}>
      残りの{count}ページも表示
    </button>
  ) : (
    <p>ほかに{count}ページあります。</p>
  );
}

function Shared({ slug, group }: { slug: string; group: SharedTarget }) {
  const rest = group.total - group.pages.length;
  return (
    <section>
      <h2>
        <Link to={pagePath(slug, group.title)}>{group.title}</Link>
        <span className="meta">
          {group.relation ? `${group.relation}が同じ` : '同じリンクがある'}
        </span>
      </h2>
      <PageLines slug={slug} pages={group.pages} />
      {rest > 0 && (
        <Link className="rest" to={pagePath(slug, group.title)}>
          「{group.title}」で、残りの{rest}ページも見る
        </Link>
      )}
    </section>
  );
}

// ---- 型のページと、関係名のページ ----

/** 型に「本」を選んだページの一覧。まとめ方も並べ方もURLに残るので、そのまま人に渡せる。 */
function Collection({ slug, title, isDraft }: RelatedProps) {
  const [params, setParams] = useSearchParams();
  const by = params.get('by') ?? '';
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

  return (
    <section>
      <h2>
        {kind === 'type' ? `「${title}」のページ` : `${title}ごとのページ`}
        <span className="meta">{total}ページ</span>
      </h2>
      {relations.length > 0 && (
        // biome-ignore lint/a11y/useSemanticElements: 入力ではなく、見せ方の切り替え
        <div className="choices" role="group" aria-label="まとめ方">
          <Choice isChosen={!by} onChoose={() => groupBy('')}>
            新しい順
          </Choice>
          {relations.map((relation) => (
            <Choice key={relation} isChosen={by === relation} onChoose={() => groupBy(relation)}>
              {relation}別
            </Choice>
          ))}
        </div>
      )}
      {isGrouped ? (
        <Groups slug={slug} by={by || title} groups={groups} />
      ) : columns.length > 0 ? (
        <PageTable slug={slug} columns={columns} pages={groups[0]?.pages ?? []} />
      ) : (
        <PageLines slug={slug} pages={groups[0]?.pages ?? []} />
      )}
      {shown < total && <p>新しく書かれた{shown}ページを並べています。</p>}
    </section>
  );
}

function Choice(props: { isChosen: boolean; onChoose: () => void; children: ReactNode }) {
  return (
    <button type="button" className="quiet" aria-pressed={props.isChosen} onClick={props.onChoose}>
      {props.children}
    </button>
  );
}

function Groups(props: { slug: string; by: string; groups: CollectionGroup[] }) {
  const { slug, by, groups } = props;
  return (
    <ul className="groups">
      {groups.map((group) => (
        <li key={group.title ?? ''}>
          <h3>
            {group.title === null ? (
              `${by}のないページ`
            ) : (
              <Link to={pagePath(slug, group.title)}>{group.title}</Link>
            )}
          </h3>
          <Titles slug={slug} pages={group.pages} />
        </li>
      ))}
    </ul>
  );
}

function Titles({ slug, pages }: { slug: string; pages: PageSummary[] }) {
  return (
    <ul>
      {pages.map((page) => (
        <li key={page.id}>
          <Link to={pagePath(slug, page.title)}>{page.title}</Link>
          <KindMark kind={page.kind} />
          {page.isProvisional && <ProvisionalMark />}
        </li>
      ))}
    </ul>
  );
}

/** クラスのページで決めたプロパティを、列にして並べる。見出しを押すと、その順に並ぶ。 */
function PageTable(props: { slug: string; columns: readonly string[]; pages: CollectedPage[] }) {
  const { slug, columns, pages } = props;
  const [params, setParams] = useSearchParams();
  const sort = params.get('sort') ?? '';
  const isDescending = params.has('desc');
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
    <div className="page-table">
      <table>
        <thead>
          <tr>{[TITLE, ...columns].map(heading)}</tr>
        </thead>
        <tbody>
          {sortPages(pages, columns, sort, isDescending).map((page) => (
            <tr key={page.id}>
              <th scope="row">
                <Link to={pagePath(slug, page.title)}>{page.title}</Link>
                <KindMark kind={page.kind} />
                {page.isProvisional && <ProvisionalMark />}
              </th>
              {columns.map((name, index) => (
                <td key={name}>
                  <ValueTexts slug={slug} values={page.values[index] ?? []} />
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

function sortPages(
  pages: readonly CollectedPage[],
  columns: readonly string[],
  sort: string,
  isDescending: boolean,
): readonly CollectedPage[] {
  const index = columns.indexOf(sort);
  if (index === -1 && sort !== TITLE) return pages;
  const keyOf = (page: CollectedPage) =>
    index === -1 ? page.title : (page.values[index] ?? []).map(plainValue).join('、');
  return pages
    .map((page) => ({ page, key: keyOf(page) }))
    .toSorted((a, b) => {
      // まだ書いていないページは、どちらの順でも最後に置く。
      if (!a.key || !b.key) return Number(!a.key) - Number(!b.key);
      return order.compare(a.key, b.key) * (isDescending ? -1 : 1);
    })
    .map(({ page }) => page);
}
