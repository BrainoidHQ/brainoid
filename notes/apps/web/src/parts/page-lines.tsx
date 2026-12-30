import {
  PAGE_KIND_NAMES,
  type PageKind,
  type PageSummary,
  type SearchResult,
} from '@brainoid/contract';
import { Link } from 'react-router';
import { pagePath } from '../links.ts';
import { formatDate } from './format.ts';

/** ページの一覧。1行に、タイトルと、本文の書き出しか見つかった場所。 */
export function PageLines(props: { slug: string; pages: readonly (PageSummary | SearchResult)[] }) {
  return (
    <ul className="lines">
      {props.pages.map((page) => (
        <li key={page.id}>
          <Link className="line" to={pagePath(props.slug, page.title)}>
            <span className="body">
              {page.title}
              <KindMark kind={page.kind} />
              {page.isProvisional && <ProvisionalMark />}
              <Preview page={page} />
            </span>
            <span className="meta">{formatDate(page.updatedAt)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** ただのページではないものに付ける、種類の印。 */
export const KindMark = ({ kind }: { kind: PageKind }) =>
  kind === 'page' ? null : (
    <span className="mark kind" data-kind={kind}>
      {PAGE_KIND_NAMES[kind]}
    </span>
  );

/** エージェントが書いて、まだだれも手を付けていないページの印。 */
export const ProvisionalMark = () => <span className="mark">仮</span>;

function Preview({ page }: { page: PageSummary | SearchResult }) {
  if ('excerpt' in page) {
    return page.excerpt && <small className="excerpt">{page.excerpt}</small>;
  }
  if (!page.snippet.length) return null;
  return (
    <small className="snippet">
      {page.snippet.map(({ text, hit }, n) =>
        // biome-ignore lint/suspicious/noArrayIndexKey: 並びが変わらない、1回きりの文字
        hit ? <mark key={n}>{text}</mark> : <span key={n}>{text}</span>,
      )}
    </small>
  );
}
