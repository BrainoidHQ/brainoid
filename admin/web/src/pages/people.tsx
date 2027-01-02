import {
  GIFT_MAX,
  GIVEN_MONTHS,
  PEOPLE_MAX,
  type PeopleView,
  type PersonUsage,
  USAGE_DAYS,
} from '@brainoid/account-contract';
import { STOP_REASON_MAX } from '@brainoid/admin-contract';
import { getContactEmail } from '@brainoid/shared-web/contact.ts';
import { Avatar } from '@brainoid/shared-web/parts/avatar.tsx';
import { Choice, Choices } from '@brainoid/shared-web/parts/choice.tsx';
import { Confirm } from '@brainoid/shared-web/parts/confirm.tsx';
import {
  formatDate,
  formatDay,
  formatDollars,
  formatMegabytes,
  formatTime,
  formatYen,
} from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useRef, useState } from 'react';
import { Link } from 'react-router';
import { adminApi } from '../api.ts';

const queryKey = ['people'];
const VIEWS: [PeopleView, string][] = [
  ['ai', 'AIの費用'],
  ['writing', '書き込み量'],
  ['refusals', '上限に達した時間'],
  ['stopped', '停止中の利用者'],
];

/** だれが多く使っているかを見て、使いすぎる人の利用を止める。 */
export function PeoplePage() {
  const queries = useQueryClient();
  const [view, setView] = useState<PeopleView>('ai');
  const [query, setQuery] = useState('');
  const [stopping, setStopping] = useState<PersonUsage | null>(null);
  const [giving, setGiving] = useState<PersonUsage | null>(null);
  const [done, setDone] = useState('');
  const people = useQuery({
    queryKey: [...queryKey, view, query],
    queryFn: () => adminApi.findPeople(view, query),
    placeholderData: keepPreviousData,
  });
  const finish = (message: string) => {
    setDone(message);
    return queries.invalidateQueries({ queryKey });
  };
  const restore = useMutation({
    mutationFn: ({ id }: PersonUsage) => adminApi.restorePerson(id),
    onSuccess: (_, { displayName }) => finish(`${displayName}さんの利用を再開しました`),
  });

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQuery(String(new FormData(event.currentTarget).get('query')).trim());
  }

  return (
    <>
      <title>利用者 | Brainoid Admin</title>
      <nav className="bar">
        <Link to="/">管理画面</Link>
      </nav>
      <h1>利用者</h1>
      <p>
        直近{USAGE_DAYS}日間の利用量を、多い順に{PEOPLE_MAX}
        人まで表示します。使いすぎている人の利用を停止できます。書いた内容は、ここには表示されません。
      </p>
      <form className="fields" onSubmit={search}>
        <label>
          利用者を検索
          <input
            type="search"
            name="query"
            maxLength={200}
            autoComplete="off"
            spellCheck={false}
            aria-describedby="query-help"
          />
          <small id="query-help">
            名前、ユーザー名、メールアドレスの一部、またはログに記録された番号で検索します。空欄にすると、全員を表示します。
          </small>
        </label>
        <button type="submit">検索</button>
      </form>
      <section>
        <Choices label="並べ替え">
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
              ? `「${query}」に一致する利用者はいません`
              : view === 'stopped' && '利用を停止している人はいません'}
          </p>
        )}
        <ul className="lines">
          {people.data?.map((person) => (
            <PersonLine
              key={person.id}
              person={person}
              isPending={restore.isPending}
              onGive={() => setGiving(person)}
              onStop={() => setStopping(person)}
              onRestore={() => restore.mutate(person)}
            />
          ))}
        </ul>
      </section>
      {giving && (
        <GiveDialog
          person={giving}
          onGiven={(yen) =>
            finish(`${giving.displayName}さんの残高を${formatYen(yen)}追加しました`)
          }
          onClose={() => setGiving(null)}
        />
      )}
      {stopping && (
        <StopDialog
          person={stopping}
          onStopped={() => finish(`${stopping.displayName}さんの利用を停止しました`)}
          onClose={() => setStopping(null)}
        />
      )}
    </>
  );
}

interface PersonLineProps {
  person: PersonUsage;
  isPending: boolean;
  onGive(): void;
  onStop(): void;
  onRestore(): void;
}

function PersonLine({ person, isPending, onGive, onStop, onRestore }: PersonLineProps) {
  const { displayName, username, email, stopped, balanceYen, plus } = person;
  return (
    <li>
      <div className="line">
        <Avatar name={displayName} photoUrl={person.photoUrl} />
        <span className="body">
          {displayName}
          <small>
            {username && `@${username}　`}
            {email && `${email}　`}
            {balanceYen !== null && `残高 ${formatYen(Math.floor(balanceYen))}　`}
            {plus && (plus.endsAt ? `Plusは${formatDay(plus.endsAt)}まで` : 'Plusの料金を支払い中')}
          </small>
          <small>
            AIの費用 {formatDollars(person.aiDollars)}、書き込み量{' '}
            {formatMegabytes(person.writtenBytes)}、上限に達した時間 {person.refusedMinutes}分
          </small>
          {stopped && (
            <small>
              {stopped.until
                ? `自動で停止しました。${formatTime(stopped.until)}に再開されます。`
                : `${formatDate(stopped.at)}に停止しました。`}
              {stopped.reason && `理由：${stopped.reason}`}
            </small>
          )}
        </span>
        {person.isAdmin && !stopped && <span className="meta">運営者</span>}
        {balanceYen !== null && !stopped && (
          <button
            type="button"
            className="quiet"
            aria-label={`${displayName}さんの残高を追加`}
            onClick={onGive}
          >
            残高を追加
          </button>
        )}
        {stopped && (
          <button
            type="button"
            className="quiet"
            aria-label={`${displayName}さんの利用を再開`}
            disabled={isPending}
            onClick={onRestore}
          >
            再開
          </button>
        )}
        {(stopped ? stopped.until : !person.isAdmin) && (
          <button
            type="button"
            className="quiet danger"
            aria-label={`${displayName}さんの利用を${stopped ? '停止し続ける' : '停止'}`}
            onClick={onStop}
          >
            {stopped ? '停止し続ける' : '停止'}
          </button>
        )}
      </div>
    </li>
  );
}

interface GiveDialogProps {
  person: PersonUsage;
  onGiven(yen: number): Promise<void>;
  onClose(): void;
}

/** 残高を足す。足した分は、取り消せない。 */
function GiveDialog({ person, onGiven, onClose }: GiveDialogProps) {
  const amount = useRef<HTMLInputElement>(null);
  const give = useMutation({
    mutationFn: (yen: number) => adminApi.giveBalance(person.id, yen),
    onSuccess: async (_, yen) => {
      onClose();
      await onGiven(yen);
    },
  });
  return (
    <Confirm
      title={`${person.displayName}さんの残高を追加しますか？`}
      action="残高を追加"
      pending={give.isPending}
      error={give.error}
      onConfirm={() => give.mutate(Number(amount.current?.value))}
      onClose={onClose}
    >
      <p>追加した残高は{GIVEN_MONTHS}か月間利用できます。追加後に取り消すことはできません。</p>
      <div className="fields">
        <label>
          追加する額（円）
          <input
            ref={amount}
            type="number"
            inputMode="numeric"
            min={1}
            max={GIFT_MAX}
            defaultValue={1_000}
            required
          />
        </label>
      </div>
    </Confirm>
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
    mutationFn: () => adminApi.stopPerson(person.id, reason.current?.value ?? ''),
    onSuccess: async () => {
      onClose();
      await onStopped();
    },
  });
  return (
    <Confirm
      title={`${person.displayName}さんの利用を停止しますか？`}
      action="利用を停止"
      pending={stop.isPending}
      error={stop.error}
      onConfirm={() => stop.mutate()}
      onClose={onClose}
    >
      <p>
        すぐにノートの読み書きができなくなり、実行中のAIも停止します。書いたノートは消えず、いつでも利用を再開できます。
      </p>
      <p>
        一般公開しているノートは引き続き閲覧できます。停止する場合は「公開ノート」の画面から、ノートごとに停止してください。
      </p>
      {person.plus && !person.plus.endsAt && (
        <p>Brainoid Plusの次回の引き落としも停止します。支払い済みの期間はそのまま残ります。</p>
      )}
      {!getContactEmail() && (
        <p className="notice" role="note">
          問い合わせ窓口（CONTACT_EMAIL）が設定されていないため、利用を停止された人は、書き出しや退会の依頼先がわかりません。先に設定しておくことをおすすめします。
        </p>
      )}
      <div className="fields">
        <label>
          停止する理由
          <textarea
            ref={reason}
            rows={3}
            maxLength={STOP_REASON_MAX}
            required
            aria-describedby="reason-help"
          />
          <small id="reason-help">{person.displayName}さんにもそのまま表示されます。</small>
        </label>
      </div>
    </Confirm>
  );
}
