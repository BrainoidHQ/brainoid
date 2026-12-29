import { type Publication, type PublicationStop, STOP_REASON_MAX } from '@brainoid/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, Fragment, useState } from 'react';
import { Link, Navigate } from 'react-router';
import { api } from '../api.ts';
import { useMe } from '../app.tsx';
import { publicPagePath } from '../links.ts';
import { formatDate } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';

const stopsKey = ['publication-stops'];

/** 一般公開されたページのうち、問題のあるものを止める。運営する人だけが開ける。 */
export function PublicationsPage() {
  const { isAdmin } = useMe();
  return isAdmin ? <Publications /> : <Navigate to="/account" replace />;
}

function Publications() {
  const queries = useQueryClient();
  const find = useMutation({ mutationFn: api.findPublication });
  const stops = useQuery({ queryKey: stopsKey, queryFn: api.listPublicationStops });
  const lift = useMutation({
    mutationFn: ({ id }: PublicationStop) => api.liftPublicationStop(id),
    onSuccess: (_, { publicId }) => {
      if (find.data?.publicId === publicId) find.mutate(publicId);
      return queries.invalidateQueries({ queryKey: stopsKey });
    },
  });
  const [isUnreadable, setUnreadable] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const url = String(new FormData(event.currentTarget).get('url'));
    const publicId = url.match(/\/p\/([\w-]{22})(?![\w-])/)?.[1];
    setUnreadable(!publicId);
    if (publicId) find.mutate(publicId);
    else find.reset();
  }

  return (
    <>
      <title>公開ページ | Brainoid Note</title>
      <nav className="bar">
        <Link to="/account">アカウント</Link>
      </nav>
      <h1>公開ページ</h1>
      <p>
        問題があると知らせを受けたページの一般公開を、止められます。止めると、すぐに読めなくなり、所有者も公開し直せません。プロジェクトの中では、これまでどおり読み書きできます。
      </p>
      <form className="fields" onSubmit={submit}>
        <label>
          公開ページのURL
          <input
            name="url"
            required
            autoComplete="off"
            spellCheck={false}
            placeholder={`${location.origin}${publicPagePath('…')}`}
          />
        </label>
        {isUnreadable && (
          <p className="notice" role="alert">
            公開ページのURLではないようです。「{publicPagePath('')}
            」の後ろまで、すべて貼ってください
          </p>
        )}
        <Notice error={find.error} />
        <button type="submit" disabled={find.isPending}>
          ページを確かめる
        </button>
      </form>
      {find.data && (
        <Found
          key={find.data.publicId}
          publication={find.data}
          onStopped={() => {
            find.mutate(find.data.publicId);
            return queries.invalidateQueries({ queryKey: stopsKey });
          }}
        />
      )}
      <Notice error={stops.error} onRetry={() => stops.refetch()} />
      <Notice error={lift.error} />
      {stops.data && stops.data.length > 0 && (
        <section>
          <h2>止めた記録</h2>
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
  onStopped(): void;
}

function Found({ publication, onStopped }: FoundProps) {
  const { publicId, title, owners, stop } = publication;
  const halt = useMutation({
    mutationFn: (reason: string) => api.stopPublication(publicId, reason),
    onSuccess: onStopped,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    halt.mutate(String(new FormData(event.currentTarget).get('reason')));
  }

  return (
    <section>
      <h2>
        {stop
          ? '公開を止めたページ'
          : title === null
            ? 'いまは公開していないページ'
            : `「${title}」`}
      </h2>
      {title !== null && (
        <p>
          <a href={publicPagePath(publicId)} target="_blank" rel="noreferrer">
            公開しているページを開く
          </a>
        </p>
      )}
      {owners.length > 0 && (
        <p>
          所有者：
          {owners.map(({ displayName, email }, index) => (
            <Fragment key={email}>
              {index > 0 && '、'}
              {displayName}（<a href={`mailto:${email}`}>{email}</a>）
            </Fragment>
          ))}
        </p>
      )}
      {stop ? (
        <p role="status">{formatDate(stop.stoppedAt)}に止めました。所有者も、公開し直せません。</p>
      ) : (
        <form className="fields" onSubmit={submit}>
          <label>
            止める理由
            <textarea
              name="reason"
              rows={3}
              maxLength={STOP_REASON_MAX}
              required
              aria-describedby="reason-help"
            />
            <small id="reason-help">
              プロジェクトの参加者にも見えます。知らせてくれた人の名前や連絡先は、書かないでください。
            </small>
          </label>
          <Notice error={halt.error} />
          <button type="submit" className="danger" disabled={halt.isPending}>
            公開を止める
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
          <small>{publicPagePath(stop.publicId)}</small>
          <small>
            {formatDate(stop.stoppedAt)}に止めました。
            {stop.liftedAt && `${formatDate(stop.liftedAt)}に、公開してよいことにしました。`}
          </small>
        </span>
        {!stop.liftedAt && (
          <button
            type="button"
            className="quiet"
            aria-label={`「${stop.reason}」で止めたページを、公開してよいことにする`}
            disabled={isPending}
            onClick={onLift}
          >
            公開してよいことにする
          </button>
        )}
      </div>
    </li>
  );
}
