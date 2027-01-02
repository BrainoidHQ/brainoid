import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { accountUrl } from '@brainoid/shared-web/urls.ts';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { settingsPath } from '../links.ts';

/** 同意しない人が、書いたものを持って出られるようにする。 */
export function Leaving() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const active = projects.data?.filter((project) => !project.purgeAt) ?? [];
  return (
    <div className="aside">
      <p>
        同意しない場合は、<a href={accountUrl()}>アカウントの画面</a>から退会できます。
        {active.length > 0 && '退会する前に、プロジェクトの設定からノートを書き出せます。'}
      </p>
      {active.length > 0 && (
        <ul className="points">
          {active.map(({ id, slug, name }) => (
            <li key={id}>
              <Link to={settingsPath(slug)}>「{name}」の設定</Link>
            </li>
          ))}
        </ul>
      )}
      <Notice error={projects.error} onRetry={() => projects.refetch()} />
    </div>
  );
}
