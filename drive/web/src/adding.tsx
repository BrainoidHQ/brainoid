import type { FileHome } from '@brainoid/drive-contract';
import { Explained } from '@brainoid/shared-web/api.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { notesUrl } from '@brainoid/shared-web/urls.ts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { filesKey } from './api.ts';
import {
  type Arrival,
  addTo,
  choose,
  giveUp,
  refreshWith,
  retry,
  useArrivals,
  useChosen,
} from './arrivals.ts';
import { useHome } from './home.tsx';
import { chooseImages, isFinal } from './sending.ts';
import { imagesIn } from './shrink.ts';

/**
 * 画像を、ノートを通さずに入れる。選ぶ、落とす、貼り付けるの、どれでも入れられる。
 *
 * 画像は、どれかのプロジェクトに入り、参加している人が見られる。1つのプロジェクトを見ているか、
 * 1つしかなければ、聞かずにそこへ入れる。そうでなければ、前に入れたところを選んだ形で、
 * 入れる前に1回だけ確かめる。
 */

export const AddButton = () => (
  <button type="button" className="primary" onClick={() => chooseImages(choose)}>
    画像を追加
  </button>
);

/** どの画面でも、画像を受け取れるようにする。 */
export function Adding() {
  const queries = useQueryClient();
  const chosen = useChosen();
  const { homes, error, home } = useHome();
  useEffect(() => refreshWith(() => queries.invalidateQueries({ queryKey: filesKey })), [queries]);
  useEffect(() => {
    if (chosen.length && home) addTo(home);
  }, [chosen, home]);
  return (
    <>
      <DropPlace name={home?.name} />
      {chosen.length > 0 && !home && (homes || error) && (
        <HomeDialog count={chosen.length} homes={homes ?? []} error={error} />
      )}
    </>
  );
}

/** ファイルを落とすか、貼り付けると、受け取る。nameは、聞かずに入れるプロジェクト。 */
function DropPlace({ name }: { name: string | undefined }) {
  const [isOver, setOver] = useState(false);
  useEffect(() => {
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      // 止めないと、ブラウザが、落としたファイルを開いてしまう。
      event.preventDefault();
      setOver(true);
    };
    const leave = (event: DragEvent) => {
      if (!event.relatedTarget) setOver(false);
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setOver(false);
      if (event.dataTransfer) choose(imagesIn(event.dataTransfer));
    };
    const paste = (event: ClipboardEvent) => {
      const files = event.clipboardData ? imagesIn(event.clipboardData) : [];
      if (files.length) choose(files);
    };
    const listeners = new AbortController();
    const { signal } = listeners;
    window.addEventListener('dragover', over, { signal });
    window.addEventListener('dragleave', leave, { signal });
    window.addEventListener('drop', drop, { signal });
    window.addEventListener('paste', paste, { signal });
    return () => listeners.abort();
  }, []);
  return isOver ? (
    <p className="drop-place">
      ここにドロップすると、{name ? `「${name}」` : 'Drive'}に追加されます
    </p>
  ) : null;
}

const LAST_HOME = 'brainoid-drive-home';
function readLastHome(): string | null {
  try {
    return localStorage.getItem(LAST_HOME);
  } catch {
    return null;
  }
}
function keepLastHome(slug: string): void {
  try {
    localStorage.setItem(LAST_HOME, slug);
  } catch {
    // 次に入れるときに、選び直すだけ。
  }
}

interface HomeDialogProps {
  count: number;
  homes: readonly FileHome[];
  error: unknown;
}

/** どのプロジェクトに入れるかを決める。 */
function HomeDialog({ count, homes, error }: HomeDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [slug, setSlug] = useState(readLastHome);
  const home = homes.find((one) => one.slug === slug) ?? homes[0];
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} aria-labelledby={titleId} onClose={() => choose([])}>
      <h2 id={titleId}>{count}件の画像を追加</h2>
      <Notice error={error} />
      {home ? (
        <div className="fields">
          <label>
            追加先のプロジェクト
            <select value={home.slug} onChange={(event) => setSlug(event.currentTarget.value)}>
              {homes.map((one) => (
                <option key={one.slug} value={one.slug}>
                  {one.name}
                </option>
              ))}
            </select>
          </label>
          <small role="status">
            {home.memberCount > 1
              ? `参加者${home.memberCount}人が閲覧できます`
              : '自分だけが閲覧できます'}
          </small>
        </div>
      ) : (
        !error && (
          <p className="about">
            画像はプロジェクトに追加されます。先に<a href={notesUrl()}>Notes</a>
            でプロジェクトを作成してください。
          </p>
        )
      )}
      <div className="actions">
        <button
          type="button"
          onClick={() => {
            dialog.current?.close();
            // 閉じた知らせは遅れて届く。待つと、その間に渡された画像まで消してしまう。
            choose([]);
          }}
        >
          キャンセル
        </button>
        {home && (
          <button
            type="button"
            className="primary"
            onClick={() => {
              keepLastHome(home.slug);
              addTo(home);
            }}
          >
            追加
          </button>
        )}
      </div>
    </dialog>
  );
}

/** 入れている途中の画像。終わると、一覧に並ぶ。 */
export function Arriving() {
  const arrivals = useArrivals();
  const failed = arrivals.filter(({ error }) => error !== null);
  const moving = arrivals.filter(({ error }) => error === null);
  const done = moving.filter(({ isDone }) => isDone).length;
  const names = [...new Set(moving.map(({ home }) => `「${home.name}」`))].join('と');
  if (!arrivals.length) return null;
  return (
    <section className="arriving" aria-label="追加中の画像">
      {moving.length > 0 && (
        <>
          <p role="status">
            {names}に追加しています（{done}/{moving.length}）
          </p>
          <ul className="tiles">
            {moving.map((arrival) => (
              <li key={arrival.id}>
                <Arriver {...arrival} />
              </li>
            ))}
          </ul>
        </>
      )}
      {failed.length > 0 && <Failed arrivals={failed} />}
    </section>
  );
}

const Arriver = ({ file, url, progress, isDone }: Arrival) => (
  <div className="tile image arriver">
    {url && <img src={url} alt={file.name} />}
    {!isDone && <progress value={progress} aria-label={`「${file.name}」を送信しています`} />}
  </div>
);

/** 同じ理由のものは、まとめて知らせる。 */
function Failed({ arrivals }: { arrivals: readonly Arrival[] }) {
  const byReason = Map.groupBy(arrivals, ({ error }) =>
    error instanceof Explained ? error.message : 'もう一度試してください',
  );
  return (
    <div className="notice" role="alert">
      <ul>
        {[...byReason].map(([reason, [first, ...others]]) => (
          <li key={reason}>
            「{first?.file.name}」{others.length > 0 && `など${others.length + 1}枚`}
            を追加できませんでした。{reason}
          </li>
        ))}
      </ul>
      {arrivals.some(({ error }) => !isFinal(error)) && (
        <button type="button" onClick={retry}>
          再送信
        </button>
      )}
      <button type="button" onClick={giveUp}>
        閉じる
      </button>
    </div>
  );
}
