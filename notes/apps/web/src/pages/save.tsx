import { MEMO_MAX, type ProjectSummary } from '@brainoid/contract';
import { readPageUrl, readShared, type SharedPage } from '@brainoid/document';
import { CopyButton } from '@brainoid/shared-web/parts/copy-button.tsx';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api.ts';
import { connectionsKey, notePath, SAVE_PATH } from '../links.ts';

/**
 * 読んでいるWebのページを、「Web記事」のノートにする。スマホの共有ボタンや、PCのブックマークから開く。
 *
 * 開いただけでは、何も保存しない。URLを開くだけで保存される作りだと、ほかのサイトのリンクを踏んだだけで、
 * 知らないノートができてしまう。
 */
export function SavePage() {
  const [params] = useSearchParams();
  const shared = readShared({
    url: params.get('url') ?? '',
    title: params.get('title') ?? '',
    text: params.get('text') ?? '',
  });
  const isShared = params.size > 0;
  return (
    <>
      <title>Web記事を保存 | Brainoid Notes</title>
      {/* 同じタブで続けて別のページを保存するときは、初めから書き直す。 */}
      <SaveForm key={params.toString()} shared={shared} />
      {!isShared && <Entrances />}
    </>
  );
}

function SaveForm({ shared }: { shared: SharedPage }) {
  const queries = useQueryClient();
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const active = projects.data?.filter((project) => !project.purgeAt);
  const [chosen, setChosen] = useState(readPlace);
  const project =
    active?.find(({ id }) => id === chosen) ?? (active?.length === 1 ? active[0] : undefined);

  const [page, setPage] = useState(shared);
  const write = (change: Partial<SharedPage>) => setPage((before) => ({ ...before, ...change }));
  /** もう保存してあるかを聞くURL。書いている途中では聞かない。 */
  const [asked, setAsked] = useState(shared.url);
  const known = useQuery({
    queryKey: [...connectionsKey(project?.slug ?? ''), 'page', asked],
    queryFn: () => api.findPage(project?.slug ?? '', asked),
    enabled: Boolean(project && asked),
    // わからなくても、保存するときにサーバーがもう一度確かめる。
    retry: false,
  });
  const save = useMutation({
    mutationFn: (to: ProjectSummary) => api.savePage(to.slug, page),
    onSuccess: async (_, to) => {
      keepPlace(to.id);
      await queries.invalidateQueries({ queryKey: ['projects', to.slug] });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (project) save.mutate(project);
  }

  const note = known.data;
  // 開いてすぐに形が変わらないように、最初だけは、もう保存してあるかがわかるまで待つ。
  const [isOpen, setOpen] = useState(false);
  if (!isOpen && active && !known.isLoading) setOpen(true);
  return (
    <>
      <h1>Web記事を保存</h1>
      <div role="status">
        {save.data && save.variables && (
          <>
            <p>
              「{save.variables.name}」の
              <Link to={notePath(save.variables.slug, save.data.note.title)}>
                {save.data.note.title}
              </Link>
              {save.data.isNew
                ? 'に保存しました。'
                : page.memo.trim()
                  ? 'に、ひとことを足しました。'
                  : 'に、もう保存してありました。'}
            </p>
            <p className="aside">この画面は、閉じてかまいません。</p>
          </>
        )}
      </div>
      <Notice error={projects.error} onRetry={() => projects.refetch()} />
      {active?.length === 0 && (
        <p>
          保存先のプロジェクトが、まだありません。
          <Link to="/">プロジェクトを作る</Link>
        </p>
      )}
      {isOpen && active && active.length > 0 && !save.data && (
        <form className="fields" onSubmit={submit}>
          {note && project ? (
            <p>
              このページは、
              <Link to={notePath(project.slug, note.title)}>{note.title}</Link>
              に、もう保存してあります。
              {note.isPublic &&
                '一般公開しているノートなので、足したひとことも、だれでも読めます。'}
            </p>
          ) : (
            <>
              <label>
                タイトル
                <textarea
                  rows={2}
                  required
                  value={page.title}
                  onChange={(event) =>
                    write({ title: event.currentTarget.value.replace(/\n/g, '') })
                  }
                  // biome-ignore lint/a11y/noAutofocus: タイトルが届かなかったときは、書いてもらう以外に、することがない
                  autoFocus={Boolean(shared.url && !shared.title)}
                />
              </label>
              <label>
                URL
                <input
                  type="url"
                  required
                  value={page.url}
                  onChange={(event) => write({ url: event.currentTarget.value })}
                  onBlur={() => setAsked(readPageUrl(page.url) ?? '')}
                />
              </label>
            </>
          )}
          <label>
            {note ? 'ひとこと' : 'ひとこと（なくてもよい）'}
            <textarea
              rows={3}
              maxLength={MEMO_MAX}
              required={Boolean(note)}
              value={page.memo}
              onChange={(event) => write({ memo: event.currentTarget.value })}
            />
          </label>
          {active.length === 1 ? (
            <p className="aside">保存先：{active[0]?.name}</p>
          ) : (
            <label>
              保存先
              <select
                required
                value={project?.id ?? ''}
                onChange={(event) => setChosen(event.currentTarget.value)}
              >
                {!project && <option value="">選んでください</option>}
                {active.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Notice error={save.error} />
          <button type="submit" className="primary" disabled={save.isPending}>
            {note ? 'ひとことを足す' : '保存'}
          </button>
        </form>
      )}
    </>
  );
}

/** 共有ボタンなどから、この画面を開けるようにする方法。何も届かずに開いたときだけ見せる。 */
function Entrances() {
  const address = `${location.origin}${SAVE_PATH}`;
  const forShortcut = `${address}?url=【1】&title=【2】`;
  const bookmark = `javascript:void open('${address}?'+new URLSearchParams({url:location.href,title:document.title}))`;
  return (
    <>
      <section>
        <h2>iPhoneの共有ボタンから開く</h2>
        <p>「ショートカット」アプリに、一度だけ用意します。</p>
        <ol className="points">
          <li>「ショートカット」アプリで「＋」を押し、名前を「Brainoidに保存」にします。</li>
          <li>下の「ⓘ」を押して、「共有シートに表示」をオンにします。</li>
          <li>
            次の5つのアクションを、この順に足します。
            <ol className="points">
              <li>「入力からURLを取得」。入力は「ショートカットの入力」にします。</li>
              <li>「URLエンコード」。</li>
              <li>「名前を取得」。対象を「ショートカットの入力」に変えます。</li>
              <li>「URLエンコード」。</li>
              <li>
                「URLを開く」。下の文字を貼り、【1】を1つめの「URLエンコード」の結果に、【2】を2つめの結果に入れ替えます。
                <Code text={forShortcut} />
              </li>
            </ol>
          </li>
          <li>Safariでこの画面を開き、ログインしておきます。</li>
        </ol>
        <p>
          記事を読んでいるときに、共有ボタンから「Brainoidに保存」を選ぶと、この画面に、URLとタイトルが入ります。
        </p>
      </section>
      <section>
        <h2>Androidの共有ボタンから開く</h2>
        <p>
          Chromeでこの画面を開いてログインし、Chromeのメニューの「ホーム画面に追加」から、インストールします。共有ボタンの一覧に「Brainoid」が加わり、選ぶと、この画面が開きます。
        </p>
      </section>
      <section>
        <h2>パソコンのブックマークから開く</h2>
        <p>
          ブックマークを1つ足して、URLの欄に下の文字を貼ります。読んでいるページでそのブックマークを押すと、この画面が開きます。
        </p>
        <Code text={bookmark} />
      </section>
    </>
  );
}

const Code = ({ text }: { text: string }) => (
  <span className="to-copy">
    <code>{text}</code>
    <CopyButton text={text} />
  </span>
);

const STORED = 'brainoid-save-to';

/**
 * 前に保存したプロジェクト。このブラウザに覚えておく。
 * 前に開いただけのプロジェクトにはしない。人と使っているところへ、自分だけのものを入れてしまわないように。
 */
function readPlace(): string | null {
  try {
    return localStorage.getItem(STORED);
  } catch {
    return null;
  }
}

function keepPlace(id: string): void {
  try {
    localStorage.setItem(STORED, id);
  } catch {
    // 次も、選んでもらうだけ。
  }
}
