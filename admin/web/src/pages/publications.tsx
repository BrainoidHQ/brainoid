import { STOP_REASON_MAX } from '@brainoid/admin-contract';
import type { Publication, PublicationStop } from '@brainoid/notes-contract';
import { notePath, previewPath } from '@brainoid/shared-web/links.ts';
import { formatDate } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { openNotesUrl } from '@brainoid/shared-web/urls.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, Fragment, useState } from 'react';
import { Link } from 'react-router';
import { adminApi } from '../api.ts';

const stopsKey = ['publication-stops'];
const EXAMPLE = 'projects/…/notes/…';

/** 貼り付けたノートのURLから、名前を取り出す。ノートのURLでなければnull。 */
function readNoteUrl(text: string): { slug: string; title: string } | null {
  const path = URL.parse(text.trim())?.pathname ?? '';
  const [, slug, title] = path.match(/^\/projects\/([^/]+)\/notes\/([^/]+)\/?$/) ?? [];
  if (!slug || !title) return null;
  try {
    return { slug, title: decodeURIComponent(title) };
  } catch {
    return null;
  }
}

/** 一般公開されたノートのうち、問題のあるものを止める。 */
export function PublicationsPage() {
  const queries = useQueryClient();
  const [found, setFound] = useState<Publication | null>(null);
  const find = useMutation({ mutationFn: adminApi.findPublication, onSuccess: setFound });
  const stops = useQuery({ queryKey: stopsKey, queryFn: adminApi.listPublicationStops });
  const lift = useMutation({
    mutationFn: ({ id }: PublicationStop) => adminApi.liftPublicationStop(id),
    onSuccess: (_, { id }) => {
      if (found?.stop?.id === id) setFound(null);
      return queries.invalidateQueries({ queryKey: stopsKey });
    },
  });
  const [isUnreadable, setUnreadable] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const url = readNoteUrl(String(new FormData(event.currentTarget).get('url')));
    setUnreadable(!url);
    setFound(null);
    if (url) find.mutate(url);
    else find.reset();
  }

  return (
    <>
      <title>公開ノート | Brainoid Admin</title>
      <nav className="bar">
        <Link to="/">管理画面</Link>
      </nav>
      <h1>公開ノート</h1>
      <p>
        問題の報告があったノートの一般公開を停止できます。停止するとすぐに閲覧できなくなり、所有者も再公開できません。プロジェクト内では、これまでどおり読み書きできます。
      </p>
      <form className="fields" onSubmit={submit}>
        <label>
          公開ノートのURL
          <input
            name="url"
            required
            autoComplete="off"
            spellCheck={false}
            placeholder={openNotesUrl('/') + EXAMPLE}
          />
        </label>
        {isUnreadable && (
          <p className="notice" role="alert">
            ノートのURLではないようです。「/{EXAMPLE}」の形式のURL全体を貼り付けてください
          </p>
        )}
        <Notice error={find.error} />
        <button type="submit" disabled={find.isPending}>
          ノートを確認
        </button>
      </form>
      {found && (
        <Found
          key={found.noteId}
          publication={found}
          onStopped={(stopped) => {
            setFound(stopped);
            return queries.invalidateQueries({ queryKey: stopsKey });
          }}
        />
      )}
      <Notice error={stops.error} onRetry={() => stops.refetch()} />
      <Notice error={lift.error} />
      {stops.data && stops.data.length > 0 && (
        <section>
          <h2>停止の履歴</h2>
          <ul className="lines">
            {stops.data.map((stop) => (
              <StopLine
                key={stop.id}
                stop={stop}
                isPending={lift.isPending}
                onLift={() => lift.mutate(stop)}
              />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

interface FoundProps {
  publication: Publication;
  onStopped(publication: Publication): void;
}

function Found({ publication, onStopped }: FoundProps) {
  const { noteId, url, owners, stop } = publication;
  const halt = useMutation({
    mutationFn: (reason: string) => adminApi.stopPublication(noteId, reason),
    onSuccess: onStopped,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    halt.mutate(String(new FormData(event.currentTarget).get('reason')));
  }

  return (
    <section>
      <h2>{url ? `「${url.title}」` : '公開を停止したノート'}</h2>
      {url && (
        <p>
          <a
            href={openNotesUrl(previewPath(notePath(url.slug, url.title)))}
            target="_blank"
            rel="noreferrer"
          >
            公開中のノートを開く
          </a>
        </p>
      )}
      {owners.length > 0 && (
        <p>
          所有者：
          {owners.map(({ displayName, email }, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 見せるだけで、並びは変わらない。同じ名前の人もいる
            <Fragment key={index}>
              {index > 0 && '、'}
              {displayName}
              {email ? (
                <>
                  （<a href={`mailto:${email}`}>{email}</a>）
                </>
              ) : (
                '（確認済みのメールアドレスなし）'
              )}
            </Fragment>
          ))}
        </p>
      )}
      {stop ? (
        <p role="status">{formatDate(stop.stoppedAt)}に停止しました。所有者も再公開できません。</p>
      ) : (
        <form className="fields" onSubmit={submit}>
          <label>
            停止する理由
            <textarea
              name="reason"
              rows={3}
              maxLength={STOP_REASON_MAX}
              required
              aria-describedby="reason-help"
            />
            <small id="reason-help">
              プロジェクトの参加者にも表示されます。報告した人の名前や連絡先は書かないでください。
            </small>
          </label>
          <Notice error={halt.error} />
          <button type="submit" className="danger" disabled={halt.isPending}>
            公開を停止
          </button>
        </form>
      )}
    </section>
  );
}

interface StopLineProps {
  stop: PublicationStop;
  isPending: boolean;
  onLift(): void;
}

function StopLine({ stop, isPending, onLift }: StopLineProps) {
  return (
    <li>
      <div className="line">
        <span className="body">
          {stop.reason}
          <small>
            {stop.url
              ? `/projects/${stop.url.slug}/notes/${stop.url.title}`
              : 'ノートのURLは残っていません。'}
          </small>
          <small>
            {formatDate(stop.stoppedAt)}に停止しました。
            {stop.liftedAt && `${formatDate(stop.liftedAt)}に再公開を許可しました。`}
          </small>
        </span>
        {!stop.liftedAt && (
          <button
            type="button"
            className="quiet"
            aria-label={`「${stop.reason}」で停止したノートの再公開を許可`}
            disabled={isPending}
            onClick={onLift}
          >
            再公開を許可
          </button>
        )}
      </div>
    </li>
  );
}
