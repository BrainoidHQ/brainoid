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

/** ノートを読ませている、外部のアプリ。見せるプロジェクトを変えるのも、切るのも、ここでする。 */
export function Connections() {
  const list = useQuery({ queryKey: KEY, queryFn: accountApi.listConnections });
  const section = useArrival('#connections', list.isSuccess);
  return (
    <section ref={section}>
      <h2>外部のAIとの連携</h2>
      <p>
        ClaudeやChatGPTなどの外部のAIが、あなたの選んだプロジェクトのノートを検索して読み、元のノートへのリンクを付けて回答できるようになります。読み取り専用のため、ノートが書き換えられることはありません。読み取られた内容は、そのAIの提供会社に送信されます。
      </p>
      <Notice error={list.error} onRetry={() => list.refetch()} />
      {list.data && (
        <>
          <p>
            連携したいアプリの、コネクタ（MCPサーバー）を追加する画面に、次のURLを入力してください。
          </p>
          <div className="to-copy">
            <code>{list.data.address}</code>
            <CopyButton text={list.data.address} />
          </div>
          {list.data.connections.length > 0 && (
            <ul className="lines" aria-label="連携中のアプリ">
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
            {app.host ?? 'パソコンのアプリ'}。最終利用：{formatTime(seenAt)}ごろ
          </small>
          <small>
            {readable.length
              ? `アクセスを許可中：${readable.map(({ name }) => name).join('、')}`
              : 'アクセスを許可しているプロジェクトはありません'}
          </small>
        </span>
        <span className="pair">
          <button
            type="button"
            className="quiet"
            aria-label={`${app.name}にアクセスを許可するプロジェクトを変更`}
            aria-expanded={isChanging}
            onClick={() => setIsChanging(!isChanging)}
          >
            変更
          </button>
          <button
            type="button"
            className="quiet"
            aria-label={`${app.name}との連携を解除`}
            disabled={end.isPending}
            onClick={() => end.mutate()}
          >
            連携を解除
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
          キャンセル
        </button>
      </div>
    </form>
  );
}
