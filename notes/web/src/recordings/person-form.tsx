import { type Member, noteKey } from '@brainoid/notes-contract';
import { mention } from '@brainoid/notes-document';
import { type ReactNode, useState } from 'react';

/** 参加者が多いときに、並べすぎない。 */
const SHOWN = 6;

interface PersonFormProps {
  members: readonly Member[];
  /** AIの見立て。名前か '@ユーザー名'。 */
  guess: string | null;
  /** 名前か '@ユーザー名'。 */
  onChoose(person: string): void;
  /** ほかの選び方。 */
  children: ReactNode;
}

/** だれかを選ぶ。参加者は押すだけで、ほかの人は名前を書く。 */
export function PersonForm({ members, guess, onChoose, children }: PersonFormProps) {
  const [name, setName] = useState('');
  const [isWriting, setWriting] = useState(false);
  const people = members.flatMap(({ usernames: [username], displayName }) =>
    username ? [{ value: mention(username), label: displayName }] : [],
  );
  const guessed =
    guess &&
    (people.find(({ value }) => noteKey(value) === noteKey(guess)) ?? {
      value: guess,
      label: guess,
    });
  const choices = [
    ...(guessed ? [guessed] : []),
    ...people.filter(({ value }) => !guessed || value !== guessed.value),
  ].slice(0, SHOWN);
  return (
    <>
      <div className="choices">
        {choices.map(({ value, label }) => (
          <button key={value} type="button" onClick={() => onChoose(value)}>
            {label}
          </button>
        ))}
        {!isWriting && (
          <button type="button" onClick={() => setWriting(true)}>
            ほかの人
          </button>
        )}
        {children}
      </div>
      {isWriting && (
        <form
          className="inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) onChoose(name.trim());
          }}
        >
          <input
            aria-label="名前"
            placeholder="名前"
            required
            maxLength={60}
            // biome-ignore lint/a11y/noAutofocus: 「ほかの人」を押した人が、続けて名前を書く欄
            autoFocus
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <button type="submit">決める</button>
        </form>
      )}
    </>
  );
}
