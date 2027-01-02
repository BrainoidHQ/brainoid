import type { Me } from '@brainoid/shared-contract';
import { Logo } from '@brainoid/shared-web/parts/logo.tsx';
import { accountUrl, driveUrl } from '@brainoid/shared-web/urls.ts';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Link, matchPath, useMatch, useNavigate, useSearchParams } from 'react-router';
import { canAsk } from '../ai.ts';
import { serverHasFiles } from '../images/available.ts';
import { chatPath, newNotePath, searchPath } from '../links.ts';
import { Avatar } from '../parts/avatar.tsx';
import { useProject } from './in-project.tsx';

/** どの画面でも上にある帯。プロジェクトの中では、探すことと新しく書くことを、いつでも始められる。 */
export function TopBar({ me }: { me: Me }) {
  const slug = useMatch('/projects/:slug/*')?.params.slug;
  return (
    <header className="top">
      <Link to="/" className="wordmark">
        <Logo />
      </Link>
      {slug ? (
        <ProjectTools key={slug} slug={slug} />
      ) : (
        serverHasFiles() && (
          <a className="button" href={driveUrl()}>
            Driveを開く
          </a>
        )
      )}
      <a href={accountUrl()} aria-label="アカウント" title={me.displayName}>
        <Avatar name={me.displayName} photoUrl={me.photoUrl} />
      </a>
    </header>
  );
}

function ProjectTools({ slug }: { slug: string }) {
  const navigate = useNavigate();
  const project = useProject(slug);
  if (!project.data) return null;
  return (
    <>
      <SearchField slug={slug} />
      {canAsk(project.data) && (
        <Link className="button ask-ai" to={chatPath(slug)} aria-label="AIに聞く">
          AI<span>に聞く</span>
        </Link>
      )}
      <button
        type="button"
        className="primary new-note"
        onClick={() => navigate(newNotePath(slug))}
      >
        ＋<span> 新しいノート</span>
      </button>
    </>
  );
}

const SEARCH_DELAY_MS = 150;
const LIST = '/projects/:slug';
const IS_APPLE = /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * ノートを探す欄。結果は一覧の場所に出る。一覧では書いている間に、ほかの画面ではEnterで移ってから出す。
 * 探した言葉はURLに残す。結果を開いてから戻ったときに、続きから見られる。
 */
function SearchField({ slug }: { slug: string }) {
  const navigate = useNavigate();
  const isList = useMatch(LIST) !== null;
  const [params] = useSearchParams();
  const asked = isList ? (params.get('q') ?? '') : null;
  const [typed, setTyped] = useState(asked ?? '');
  const field = useRef<HTMLInputElement>(null);

  // 戻る、リンクを押すなどで言葉が変わったら、欄も合わせる。ここから送った言葉なら、書いている続きを残す。
  const sent = useRef(asked);
  useEffect(() => {
    if (asked === sent.current) return;
    sent.current = asked;
    setTyped(asked ?? '');
  }, [asked]);

  function search(words: string, isUpdate: boolean) {
    sent.current = words;
    navigate(searchPath(slug, words), { replace: isUpdate });
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: 文字が変わったときだけ動かす
  useEffect(() => {
    const words = typed.trim();
    if (!isList || words === asked) return;
    const timer = setTimeout(() => {
      // 結果を押して、もうほかの画面へ移り始めていたら、連れ戻さない。
      if (matchPath(LIST, window.location.pathname)) search(words, true);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed, isList]);

  // どの画面からでも、Ctrl+K（MacはCmd+K）で、ここへ移る。
  useEffect(() => {
    const go = (event: KeyboardEvent) => {
      const isShortcut = IS_APPLE ? event.metaKey : event.ctrlKey;
      if (!isShortcut || event.key.toLowerCase() !== 'k' || event.shiftKey || event.altKey) return;
      event.preventDefault();
      field.current?.focus();
      field.current?.select();
    };
    document.addEventListener('keydown', go);
    return () => document.removeEventListener('keydown', go);
  }, []);

  function submit(event: FormEvent) {
    event.preventDefault();
    const words = typed.trim();
    if (words) search(words, isList);
  }

  return (
    <search className="find">
      <form onSubmit={submit}>
        <input
          ref={field}
          type="search"
          aria-label="このプロジェクトのノートを探す"
          placeholder="ノートを探す"
          value={typed}
          onChange={(event) => setTyped(event.currentTarget.value)}
          autoComplete="off"
          enterKeyHint="search"
        />
      </form>
    </search>
  );
}
