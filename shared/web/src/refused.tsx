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
        は、まだ招待されていません。いまは招待された人だけが使えます。使っている人から招待かクーポンのリンクを送ってもらい、開いてください。
      </p>
      <p>もう使っている人は、前と同じ方法でログインし直してください。</p>
      <SignOutButton>別のアカウントでログイン</SignOutButton>
    </main>
  );
}

/** 運営する人が、利用を止めた人に見せる。messageには、止めた理由も入っている。 */
export function Stopped({ message }: { message: string }) {
  const contact = getContactEmail();
  return (
    <main className="door">
      <h1>利用が止められています</h1>
      <p className="reason">{message}</p>
      <p>
        これまでに書いたものは、消えずに残っています。
        {contact && (
          <>
            心当たりがないときや、書いたものを取り出したいときは、
            <ContactLink email={contact} about="Brainoid Notesの利用が止められたことについて" />
            へ連絡してください。
          </>
        )}
      </p>
      <SignOutButton />
    </main>
  );
}
