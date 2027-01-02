import { getContactEmail } from './contact.ts';
import { describePerson, SignOutButton, usePerson } from './login.tsx';
import { ContactLink } from './parts/contact-link.tsx';

export function InviteRequired() {
  const person = usePerson();
  return (
    <main className="door">
      <h1>招待が必要です</h1>
      <p>
        {person && describePerson(person)}
        は、まだ招待されていません。現在は、招待された方だけが利用できます。利用中の方から、招待かクーポンのリンクを受け取ってください。
      </p>
      <p>すでに利用している方は、以前と同じ方法でログインし直してください。</p>
      <SignOutButton>別のアカウントでログイン</SignOutButton>
    </main>
  );
}

/** 運営する人が、利用を止めた人に見せる。messageには、止めた理由も入っている。 */
export function Stopped({ message }: { message: string }) {
  const contact = getContactEmail();
  return (
    <main className="door">
      <h1>利用が停止されています</h1>
      <p className="reason">{message}</p>
      <p>
        これまでに書いたノートは残っています。
        {contact && (
          <>
            心当たりがない場合や、書いたノートを取り出したい場合は、
            <ContactLink email={contact} about="Brainoidの利用停止について" />
            までご連絡ください。
          </>
        )}
      </p>
      <SignOutButton />
    </main>
  );
}
