import type { Member, ProjectSummary } from '@brainoid/contract';
import { serverHasAi, usesBalance } from '@brainoid/shared-web/ai.ts';
import { BALANCE_PATH } from '@brainoid/shared-web/links.ts';
import { useMe } from '@brainoid/shared-web/members.tsx';
import { Confirm } from '@brainoid/shared-web/parts/confirm.tsx';
import { formatDate, formatTime } from '@brainoid/shared-web/parts/format.ts';
import { FreshLink } from '@brainoid/shared-web/parts/fresh-link.tsx';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { accountUrl } from '@brainoid/shared-web/urls.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { serverCanTidy } from '../ai.ts';
import { api } from '../api.ts';
import { projectPath, settingsPath } from '../links.ts';
import { Avatar } from '../parts/avatar.tsx';
import { InProject } from './in-project.tsx';
import { PublishedNotes } from './publication.tsx';
import { DeletedNotes, Transfer } from './transfer.tsx';

export function SettingsRoute() {
  return <InProject>{(project) => <Settings project={project} />}</InProject>;
}

function Settings({ project }: { project: ProjectSummary }) {
  const isOwner = project.role === 'owner';
  return (
    <>
      <title>{`${project.name}の設定 | Brainoid Notes`}</title>
      <nav className="bar">
        <Link to={projectPath(project.slug)}>{project.name}</Link>
      </nav>
      <h1>設定</h1>
      <Members project={project} />
      {isOwner && <Invites project={project} />}
      <PublishedNotes project={project} />
      {serverHasAi() && <Ai project={project} />}
      {project.ai && serverCanTidy() && <Tidying project={project} />}
      {project.ai && <OutsideAi project={project} />}
      <Transfer project={project} />
      <DeletedNotes project={project} />
      {/* 名前が変わったら、入力欄も新しい値から始める。 */}
      {isOwner && <Names key={`${project.slug}/${project.name}`} project={project} />}
      <Leaving project={project} />
    </>
  );
}

function Members({ project }: { project: ProjectSummary }) {
  const members = useQuery({
    queryKey: ['projects', project.slug, 'members'],
    queryFn: () => api.listMembers(project.slug),
  });
  return (
    <section>
      <h2>参加している人</h2>
      <Notice error={members.error} onRetry={() => members.refetch()} />
      <ul className="lines">
        {members.data?.map((member) => (
          <MemberLine key={member.userId} project={project} member={member} />
        ))}
      </ul>
    </section>
  );
}

function MemberLine({ project, member }: { project: ProjectSummary; member: Member }) {
  const me = useMe();
  const queries = useQueryClient();
  const [removing, setRemoving] = useState(false);
  // 自分の役割が変わると画面全体が変わるので、プロジェクトごと読み直す。
  const refresh = () => queries.invalidateQueries({ queryKey: ['projects'] });
  const changeRole = useMutation({
    mutationFn: () =>
      api.changeRole(project.slug, member.userId, member.role === 'owner' ? 'member' : 'owner'),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api.removeMember(project.slug, member.userId),
    onSuccess: refresh,
  });
  const isOther = member.userId !== me.id;

  return (
    <li>
      <div className="line">
        <Avatar name={member.displayName} photoUrl={member.photoUrl} />
        <span className="body">
          {member.displayName}
          {/* 名前は、だれでも好きに付けられる。所有者には、確かめられた人かどうかがわかるようにする。 */}
          {(member.email || project.role === 'owner') && (
            <small>{member.email ?? '確かめられたメールアドレスなし'}</small>
          )}
        </span>
        {member.role === 'owner' && <span className="meta">所有者</span>}
        {project.role === 'owner' && isOther && (
          <>
            <button
              type="button"
              className="quiet"
              aria-label={`${member.displayName}を${member.role === 'owner' ? '所有者から外す' : '所有者にする'}`}
              disabled={changeRole.isPending}
              onClick={() => changeRole.mutate()}
            >
              {member.role === 'owner' ? '所有者から外す' : '所有者にする'}
            </button>
            <button
              type="button"
              className="quiet"
              aria-label={`${member.displayName}を外す`}
              onClick={() => setRemoving(true)}
            >
              外す
            </button>
          </>
        )}
      </div>
      <Notice error={changeRole.error} />
      {removing && (
        <Confirm
          title={`${member.displayName}を外しますか？`}
          action="外す"
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate()}
          onClose={() => setRemoving(false)}
        >
          このプロジェクトを開けなくなります。もう一度招待すれば、また参加できます。
        </Confirm>
      )}
    </li>
  );
}

function Invites({ project }: { project: ProjectSummary }) {
  const queries = useQueryClient();
  const queryKey = ['projects', project.slug, 'invites'];
  const invites = useQuery({ queryKey, queryFn: () => api.listInvites(project.slug) });
  const refresh = () => queries.invalidateQueries({ queryKey });
  const create = useMutation({
    mutationFn: () => api.createInvite(project.slug),
    onSuccess: refresh,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeInvite(project.slug, id),
    onSuccess: refresh,
  });
  // 取り消した招待のリンクを、いつまでも見せておかない。
  const fresh = create.data?.id === revoke.variables ? undefined : create.data;

  return (
    <section>
      <h2>招待リンク</h2>
      <p>リンクを受け取った人は、7日の間、何人でも参加できます。</p>
      {/* 「#」より後ろはサーバーに送られないので、アクセスログに残らない。 */}
      {fresh && <FreshLink key={fresh.id} link={`${location.origin}/invite#${fresh.token}`} />}
      <ul className="lines">
        {invites.data?.map((invite) => (
          <li key={invite.id}>
            <div className="line">
              <span className="body">
                {formatDate(invite.createdAt)}に{invite.createdByName}が作成
                <small>
                  {formatDate(invite.expiresAt)}まで使えます。{invite.useCount}人が参加しました
                </small>
              </span>
              <button
                type="button"
                className="quiet"
                disabled={revoke.isPending}
                onClick={() => revoke.mutate(invite.id)}
              >
                取り消す
              </button>
            </div>
          </li>
        ))}
      </ul>
      <Notice error={invites.error ?? create.error ?? revoke.error} />
      <button type="button" disabled={create.isPending} onClick={() => create.mutate()}>
        招待リンクを作る
      </button>
    </section>
  );
}

/** AIの使い方。 */
function Ai({ project }: { project: ProjectSummary }) {
  const queries = useQueryClient();
  const change = useMutation({
    mutationFn: () => api.updateProject(project.slug, { ai: !project.ai }),
    onSuccess: (updated) => queries.setQueryData(['projects', project.slug], updated),
  });
  return (
    <section>
      <h2>AI</h2>
      {project.ai ? (
        <>
          <p>
            行に<code>@AI</code>
            と書いてEnterを押すと、下に返事が来ます。聞いたとき{project.tidyBy ? 'に' : 'だけ'}
            、そのノートと、つながっているノートの文章をAIに送ります。
          </p>
          <p>
            ノートだけではわからないときは、Webも調べ、返事に出典を付けます。検索の言葉は、外の検索サービスに送られます。
          </p>
          <p>
            文字を選んで「AIで直す」を押すと、書き直し、要約、翻訳の案が出ます。選ぶまで、本文は変わりません。
          </p>
          <p>
            上の「AIに聞く」を押すと、ノートを開かなくても、プロジェクトの全体について聞けます。会話は、聞いた本人にだけ見えます。
          </p>
          <p>
            タイトルの下の種類で「エージェント」を選び、本文に指示を書くと、そのとおりに働くエージェントになります。所有者が承認するまで動きません。承認したエージェントには、「@」のメンションでも頼めます。
          </p>
          <p>
            AIの費用は、聞いた人から引きます。エージェントが自動で動いた分は、承認した人から引きます。
            <Link to={BALANCE_PATH}>{usesBalance() ? '自分の残高を見る' : '自分の残りを見る'}</Link>
          </p>
        </>
      ) : (
        <p>このプロジェクトでは、AIを使わない設定になっています。</p>
      )}
      <Notice error={change.error} />
      {project.role === 'owner' && (
        <button type="button" disabled={change.isPending} onClick={() => change.mutate()}>
          {project.ai ? 'AIを使わないようにする' : 'AIを使えるようにする'}
        </button>
      )}
    </section>
  );
}

/** 書いたノートを、自動で整えるか。 */
function Tidying({ project }: { project: ProjectSummary }) {
  const queries = useQueryClient();
  const isOn = project.tidyBy !== null;
  const members = useQuery({
    queryKey: ['projects', project.slug, 'members'],
    queryFn: () => api.listMembers(project.slug),
  });
  const payer = members.data?.find(({ userId }) => userId === project.tidyBy);
  const change = useMutation({
    mutationFn: () => api.updateProject(project.slug, { tidies: !isOn }),
    onSuccess: (updated) => queries.setQueryData(['projects', project.slug], updated),
  });
  return (
    <section>
      <h2>自動で整える</h2>
      <p>
        {isOn
          ? '書く手が2分止まると、AIがそのノートを読み、型、空いている欄、話題を入れます。'
          : 'オンにすると、書く手が2分止まったときに、AIがそのノートを読み、型、空いている欄、話題を入れます。'}
        本文と、人が書いた値は変わりません。AIが入れた値には「✦」が付き、ノートごとに1回で元に戻せます。
      </p>
      <p>
        書いたノートの文章を、聞かなくてもAIに送ることになります。一般公開しているノートは送りません。費用は、
        {payer ? `オンにした${payer.displayName}` : 'オンにした人'}
        {usesBalance() ? 'の残高から引きます。' : 'の分に入ります。'}
        自動で動くAIの上限に達したら、休みます。
      </p>
      <Notice error={change.error} />
      {project.role === 'owner' && (
        <button type="button" disabled={change.isPending} onClick={() => change.mutate()}>
          {isOn ? '自動で整えるのをやめる' : '自動で整えるようにする'}
        </button>
      )}
    </section>
  );
}

/** ClaudeやChatGPTなど、外のAIのアプリに読ませること。つなぐのは、Accountの画面で、1人ずつする。 */
function OutsideAi({ project }: { project: ProjectSummary }) {
  const queries = useQueryClient();
  const queryKey = ['projects', project.slug, 'connections'];
  const connections = useQuery({ queryKey, queryFn: () => api.listConnections(project.slug) });
  const change = useMutation({
    mutationFn: () => api.updateProject(project.slug, { membersConnect: !project.membersConnect }),
    onSuccess: (updated) => {
      queries.setQueryData(['projects', project.slug], updated);
      return queries.invalidateQueries({ queryKey });
    },
  });
  return (
    <section>
      <h2>外のAI</h2>
      <p>
        ClaudeやChatGPTなどから、このプロジェクトのノートを探して読めます。読まれた文章は、ほかの人が書いたものも、そのAIの会社に送られます。
        <a href={accountUrl('/#connections')}>つなぎ方を見る</a>
      </p>
      <p>
        {project.membersConnect
          ? 'いまは、参加している人なら、だれでもつなげます。'
          : 'いまは、所有者だけがつなげます。'}
      </p>
      <Notice error={connections.error} onRetry={() => connections.refetch()} />
      {connections.data && connections.data.length > 0 && (
        <ul className="lines" aria-label="つないでいるアプリ">
          {connections.data.map(({ id, appName, host, displayName, seenAt }) => (
            <li key={id}>
              <div className="line">
                <span className="body">
                  {displayName}の{appName}
                  <small>
                    {host ?? 'コンピューターのアプリ'}。最後に使ったのは{formatTime(seenAt)}ごろ
                  </small>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Notice error={change.error} />
      {project.role === 'owner' && (
        <button type="button" disabled={change.isPending} onClick={() => change.mutate()}>
          {project.membersConnect ? '所有者だけがつなげるようにする' : '参加者もつなげるようにする'}
        </button>
      )}
    </section>
  );
}

function Names({ project }: { project: ProjectSummary }) {
  const navigate = useNavigate();
  const queries = useQueryClient();
  const save = useMutation({
    mutationFn: (changes: { name: string; slug: string }) =>
      api.updateProject(project.slug, changes),
    onSuccess: async (updated) => {
      queries.setQueryData(['projects', updated.slug], updated);
      navigate(settingsPath(updated.slug), { replace: true });
      await queries.invalidateQueries({ queryKey: ['projects'], exact: true });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    save.mutate({ name: String(form.get('name')), slug: String(form.get('slug')) });
  }

  return (
    <section>
      <h2>名前とURL</h2>
      <form className="fields" onSubmit={submit}>
        <label>
          プロジェクト名
          <input
            name="name"
            defaultValue={project.name}
            maxLength={60}
            required
            autoComplete="off"
          />
        </label>
        <label>
          URLの名前
          <input
            name="slug"
            defaultValue={project.slug}
            maxLength={32}
            required
            autoComplete="off"
            spellCheck={false}
            aria-describedby="slug-help"
          />
          <small id="slug-help">変えても、前のURLから、このプロジェクトに着きます。</small>
        </label>
        <Notice error={save.error} />
        <button type="submit" disabled={save.isPending}>
          変更を保存
        </button>
      </form>
    </section>
  );
}

function Leaving({ project }: { project: ProjectSummary }) {
  const me = useMe();
  const navigate = useNavigate();
  const queries = useQueryClient();
  const [asking, setAsking] = useState<'leave' | 'delete' | null>(null);
  const leaveOrDelete = useMutation({
    mutationFn: () =>
      asking === 'delete' ? api.deleteProject(project.slug) : api.removeMember(project.slug, me.id),
    onSuccess: async () => {
      navigate('/');
      queries.removeQueries({ queryKey: ['projects', project.slug] });
      await queries.invalidateQueries({ queryKey: ['projects'] });
    },
  });
  const close = () => {
    setAsking(null);
    leaveOrDelete.reset();
  };
  const shared = {
    pending: leaveOrDelete.isPending,
    error: leaveOrDelete.error,
    onConfirm: () => leaveOrDelete.mutate(),
    onClose: close,
  };

  return (
    <section className="leaving">
      <button type="button" className="quiet" onClick={() => setAsking('leave')}>
        プロジェクトから抜ける
      </button>
      {project.role === 'owner' && (
        <button type="button" className="quiet danger" onClick={() => setAsking('delete')}>
          プロジェクトを削除
        </button>
      )}
      {asking === 'leave' && (
        <Confirm title={`「${project.name}」から抜けますか？`} action="抜ける" {...shared}>
          もう一度参加するには、招待リンクが必要です。
        </Confirm>
      )}
      {asking === 'delete' && (
        <Confirm title={`「${project.name}」を削除しますか？`} action="削除" {...shared}>
          {project.memberCount > 1 && `参加している${project.memberCount}人全員が、`}
          すぐに開けなくなります。30日以内なら、アカウントの画面から元に戻せます。
        </Confirm>
      )}
    </section>
  );
}
