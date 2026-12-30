import {
  PEOPLE_MAX,
  type PeopleView,
  type PersonUsage,
  PLAN_NAMES,
  STOP_REASON_MAX,
  USAGE_DAYS,
} from '@brainoid/contract';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api.ts';
import { getCardPlan } from '../../card-plan.ts';
import { getContactEmail } from '../../contact.ts';
import { ADMIN_PATH } from '../../links.ts';
import { Avatar } from '../../parts/avatar.tsx';
import { Choice, Choices } from '../../parts/choice.tsx';
import { Confirm } from '../../parts/confirm.tsx';
import { formatDate, formatDollars, formatMegabytes } from '../../parts/format.ts';
import { Notice } from '../../parts/notice.tsx';

const queryKey = ['people'];
const VIEWS: [PeopleView, string][] = [
  ['ai', 'AIの費用'],
  ['writing', '書いた量'],
  ['refusals', '上限に届いた時間'],
  ['stopped', '止めている人'],
];

/** だれが多く使っているかを見て、使いすぎる人の利用を止める。 */
export function PeoplePage() {
  const queries = useQueryClient();
  const [view, setView] = useState<PeopleView>('ai');
  const [query, setQuery] = useState('');
  const [stopping, setStopping] = useState<PersonUsage | null>(null);
  const [done, setDone] = useState('');
  const people = useQuery({
    queryKey: [...queryKey, view, query],
    queryFn: () => api.findPeople(view, query),
    placeholderData: keepPreviousData,
  });
  const finish = (message: string) => {
    setDone(message);
    return queries.invalidateQueries({ queryKey });
  };
  const restore = useMutation({
    mutationFn: ({ id }: PersonUsage) => api.restorePerson(id),
    onSuccess: (_, { displayName }) => finish(`${displayName}さんの利用を、元に戻しました`),
  });

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQuery(String(new FormData(event.currentTarget).get('query')).trim());
  }

  return (
    <>
      <title>利用者 | Brainoid Notes</title>
      <nav className="bar">
        <Link to={ADMIN_PATH}>管理画面</Link>
      </nav>
      <h1>利用者</h1>
      <p>
        この{USAGE_DAYS}日に使った量を、多い順に{PEOPLE_MAX}
        人まで見せます。使いすぎる人の利用を止められます。何を書いたかは、ここでは見えません。
      </p>
      <form className="fields" onSubmit={search}>
        <label>
          人を探す
          <input
            type="search"
            name="query"
            maxLength={200}
            autoComplete="off"
            spellCheck={false}
            aria-describedby="query-help"
          />
          <small id="query-help">
            名前、ユーザー名、メールアドレスの一部か、ログに残った番号で探します。空にすると、全員に戻ります。
          </small>
        </label>
        <button type="submit">探す</button>
      </form>
      <section>
        <Choices label="並べ方">
          {VIEWS.map(([key, name]) => (
            <Choice key={key} isChosen={view === key} onChoose={() => setView(key)}>
              {name}
            </Choice>
          ))}
        </Choices>
        <p role="status">{done}</p>
        <Notice error={people.error} onRetry={() => people.refetch()} />
        <Notice error={restore.error} />
        {people.data?.length === 0 && (
          <p className="empty">
            {query
              ? `「${query}」に合う人はいません`
              : view === 'stopped' && '利用を止めている人はいません'}
          </p>
        )}
        <ul className="lines">
          {people.data?.map((person) => (
            <PersonLine
              key={person.id}
              person={person}
              isPending={restore.isPending}
              onStop={() => setStopping(person)}
              onRestore={() => restore.mutate(person)}
            />
          ))}
        </ul>
      </section>
      {stopping && (
        <StopDialog
          person={stopping}
          onStopped={() => finish(`${stopping.displayName}さんの利用を止めました`)}
          onClose={() => setStopping(null)}
        />
      )}
    </>
  );
}

interface PersonLineProps {
  person: PersonUsage;
  isPending: boolean;
  onStop(): void;
  onRestore(): void;
}

function PersonLine({ person, isPending, onStop, onRestore }: PersonLineProps) {
  const { displayName, username, email, stopped } = person;
  return (
    <li>
      <div className="line">
        <Avatar name={displayName} photoUrl={person.photoUrl} />
        <span className="body">
          {displayName}
          <small>
            {username && `@${username}　`}
            {email && `${email}　`}
            {PLAN_NAMES[person.plan]}
          </small>
          <small>
            AIの費用 {formatDollars(person.aiDollars)}、書いた量{' '}
            {formatMegabytes(person.writtenBytes)}、上限に届いた時間 {person.refusedMinutes}分
          </small>
          {stopped && (
            <small>
              {formatDate(stopped.at)}に止めました。{stopped.reason && `理由：${stopped.reason}`}
            </small>
          )}
        </span>
        {person.isAdmin && !stopped && <span className="meta">運営者</span>}
        {stopped ? (
          <button
            type="button"
            className="quiet"
            aria-label={`${displayName}さんの利用を元に戻す`}
            disabled={isPending}
            onClick={onRestore}
          >
            元に戻す
          </button>
        ) : (
          !person.isAdmin && (
            <button
              type="button"
              className="quiet danger"
              aria-label={`${displayName}さんの利用を止める`}
              onClick={onStop}
            >
              止める
            </button>
          )
        )}
      </div>
    </li>
  );
}

interface StopDialogProps {
  person: PersonUsage;
  onStopped(): Promise<void>;
  onClose(): void;
}

function StopDialog({ person, onStopped, onClose }: StopDialogProps) {
  const reason = useRef<HTMLTextAreaElement>(null);
  const stop = useMutation({
    mutationFn: () => api.stopPerson(person.id, reason.current?.value ?? ''),
    onSuccess: async () => {
      onClose();
      await onStopped();
    },
  });
  return (
    <Confirm
      title={`${person.displayName}さんの利用を止めますか？`}
      action="利用を止める"
      pending={stop.isPending}
      error={stop.error}
      onConfirm={() => stop.mutate()}
      onClose={onClose}
    >
      <p>
        すぐに、読むことも書くこともできなくなり、AIの仕事も止まります。書いたものは消えず、いつでも元に戻せます。
      </p>
      {getCardPlan() && (
        <p>
          カードで払っている人なら、次の引き落としも止まります。利用を元に戻しても、支払いは、本人が手続きするまで再開しません。
        </p>
      )}
      <p>
        一般公開しているノートは、そのまま読めます。止めるときは「公開ノート」の画面から、ノートごとに止めてください。
      </p>
      {!getContactEmail() && (
        <p className="notice" role="note">
          問い合わせの窓口（CONTACT_EMAIL）が決まっていないので、止められた人は、書き出しや退会をどこに頼めばよいかわかりません。先に決めておくことをおすすめします。
        </p>
      )}
      <div className="fields">
        <label>
          止める理由
          <textarea
            ref={reason}
            rows={3}
            maxLength={STOP_REASON_MAX}
            required
            aria-describedby="reason-help"
          />
          <small id="reason-help">{person.displayName}さんにも、そのまま見えます。</small>
        </label>
      </div>
    </Confirm>
  );
}
