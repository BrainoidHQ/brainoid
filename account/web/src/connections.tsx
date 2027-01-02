import type { ConnectableProject, Connection } from '@brainoid/account/contract';
import { CopyButton } from '@brainoid/shared-web/parts/copy-button.tsx';
import { formatTime } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { accountApi } from './api.ts';
import { useArrival } from './arrival.ts';
import { ProjectChoice } from './project-choice.tsx';

const KEY = ['connections'];

/** ノートを読ませている、外のアプリ。見せるプロジェクトを変えるのも、切るのも、ここでする。 */
export function Connections() {
  const list = useQuery({ queryKey: KEY, queryFn: accountApi.listConnections });
  const section = useArrival('#connections', list.isSuccess);
  return (
    <section ref={section}>
      <h2>外のAIにつなぐ</h2>
      <p>
        ClaudeやChatGPTなどが、あなたの選んだプロジェクトのノートを探して読み、元のノートへのリンクを付けて答えられるようになります。読むだけで、書き換えはできません。読まれた文章は、そのAIの会社に送られます。
      </p>
      <Notice error={list.error} onRetry={() => list.refetch()} />
      {list.data && (
        <>
          <p>
            次の住所を、つなぎたいアプリの、コネクタ（MCPサーバー）を追加する画面に入れてください。
          </p>
          <div className="to-copy">
            <code>{list.data.address}</code>
            <CopyButton text={list.data.address} />
          </div>
          {list.data.connections.length > 0 && (
            <ul className="lines" aria-label="つないでいるアプリ">
              {list.data.connections.map((connection) => (
                <ConnectionLine
                  key={connection.id}
                  connection={connection}
                  projects={list.data.projects}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

interface ConnectionLineProps {
  connection: Connection;
  projects: readonly ConnectableProject[];
}

function ConnectionLine({ connection, projects }: ConnectionLineProps) {
  const { id, app, seenAt, projectIds } = connection;
  const queries = useQueryClient();
  const [isChanging, setIsChanging] = useState(false);
  const end = useMutation({
    mutationFn: () => accountApi.endConnection(id),
    onSuccess: () => queries.invalidateQueries({ queryKey: KEY }),
  });
  const shown = projects.filter((project) => projectIds.includes(project.id));
  const readable = shown.filter(({ blocked }) => !blocked);
  return (
    <li>
      <div className="line">
        <span className="body">
          {app.name}
          <small>
            {app.host ?? 'コンピューターのアプリ'}。最後に使ったのは{formatTime(seenAt)}ごろ
          </small>
          <small>
            {readable.length
              ? `見せているもの：${readable.map(({ name }) => name).join('、')}`
              : '見せているプロジェクトはありません'}
          </small>
        </span>
        <span className="pair">
          <button
            type="button"
            className="quiet"
            aria-label={`${app.name}に見せるプロジェクトを変える`}
            aria-expanded={isChanging}
            onClick={() => setIsChanging(!isChanging)}
          >
            変える
          </button>
          <button
            type="button"
            className="quiet"
            aria-label={`${app.name}を切る`}
            disabled={end.isPending}
            onClick={() => end.mutate()}
          >
            切る
          </button>
        </span>
      </div>
      <Notice error={end.error} />
      {isChanging && (
        <Changing
          id={id}
          projects={projects}
          before={shown.map((project) => project.id)}
          onClose={() => setIsChanging(false)}
        />
      )}
    </li>
  );
}

interface ChangingProps {
  id: string;
  projects: readonly ConnectableProject[];
  before: readonly string[];
  onClose(): void;
}

/** 見せるプロジェクトを選び直す。 */
function Changing({ id, projects, before, onClose }: ChangingProps) {
  const queries = useQueryClient();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set(before));
  const save = useMutation({
    mutationFn: () => accountApi.changeConnection(id, [...chosen]),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: KEY });
      onClose();
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate();
  }

  return (
    <form className="fields" onSubmit={submit}>
      <ProjectChoice
        projects={projects}
        chosen={chosen}
        disabled={save.isPending}
        onChange={setChosen}
      />
      <Notice error={save.error} />
      <div className="pair">
        <button type="submit" disabled={save.isPending || !chosen.size}>
          変更を保存
        </button>
        <button type="button" className="quiet" onClick={onClose}>
          やめる
        </button>
      </div>
    </form>
  );
}
