import type { FileHome } from '@brainoid/drive-contract';
import { projectPath } from '@brainoid/shared-web/links.ts';
import { notesUrl } from '@brainoid/shared-web/urls.ts';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { driveApi } from './api.ts';

/**
 * どのプロジェクトを見ているか。
 *
 * プロジェクトを選ぶだけのページは作らない。一覧の見出しで切り替え、URLの `project` に残す。
 * 作ることと、参加する人を決めることは、Notesでする。
 */

const ALL = 'すべてのプロジェクト';

export function useHome() {
  const wanted = useSearchParams()[0].get('project');
  const { data: homes, error } = useQuery({ queryKey: ['homes'], queryFn: driveApi.listHomes });
  const found = homes?.find(({ slug }) => slug === wanted);
  return {
    homes,
    error,
    /** 絞っているプロジェクト。抜けたものや、なくなったものなら、絞らずにすべてを見せる。 */
    project: homes ? (found?.slug ?? null) : wanted,
    /** いま入れた画像が入るところ。決まらなければundefinedで、入れるときに聞く。 */
    home: found ?? (homes?.length === 1 ? homes[0] : undefined),
  };
}

/** 一覧の見出し。プロジェクトがいくつもあれば、押すと切り替えられる。childrenは、右に置く操作。 */
export function HomeHeading({ children }: { children: ReactNode }) {
  const { homes, error, project, home } = useHome();
  const name = home?.name ?? (homes?.length ? ALL : '画像と録音');
  return (
    <header className="place">
      {homes && homes.length > 1 ? (
        <h1 className="switch">
          <span aria-hidden="true">{name}</span>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m5 9 7 7 7-7" />
          </svg>
          <HomeField homes={homes} project={project} />
        </h1>
      ) : (
        <h1>{homes || error ? name : '\u00a0'}</h1>
      )}
      {children}
      {home ? <Who {...home} /> : !homes && project && <p className="who">&nbsp;</p>}
    </header>
  );
}

/** 見えている名前の上に、透明にして重ねる。押すと、その端末の選び方で選べる。 */
function HomeField({ homes, project }: { homes: readonly FileHome[]; project: string | null }) {
  const [, setParams] = useSearchParams();
  return (
    <select
      aria-label="プロジェクト"
      value={project ?? ''}
      onChange={({ currentTarget: { value } }) =>
        setParams(
          (params) => {
            if (value) params.set('project', value);
            else params.delete('project');
            return params;
          },
          { replace: true },
        )
      }
    >
      <option value="">{ALL}</option>
      {homes.map(({ slug, name }) => (
        <option key={slug} value={slug}>
          {name}
        </option>
      ))}
    </select>
  );
}

/** 一般公開したノートの画像は、だれでも見られる。だから「だけが見られます」とは書かない。 */
const Who = ({ slug, memberCount }: FileHome) => (
  <p className="who">
    {memberCount > 1 ? `${memberCount}人が参加しています` : '自分だけのプロジェクトです'}・
    <a href={notesUrl(projectPath(slug))}>Notesで開く</a>
  </p>
);
