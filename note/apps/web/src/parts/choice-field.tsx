import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';

export interface FieldChoice {
  /** 選んだときに入る値。 */
  value: string;
  name: string;
  note?: string;
}

interface ChoiceFieldProps {
  label: string;
  placeholder?: string | undefined;
  autoFocus?: boolean;
  draft: string;
  choices: readonly FieldChoice[];
  onDraft(draft: string): void;
  onChoose(value: string): void;
  /** 何も書かずにEnterを押した。 */
  onSkip(field: HTMLInputElement): void;
  /** 空の欄でBackspaceを押した。 */
  onEraseEmpty?(): void;
  /** 書きかけのまま、ほかの場所へ移った。 */
  onLeave(): void;
  /** Escapeで、書きかけをやめた。 */
  onCancel(): void;
  onFocus?(): void;
}

/** 候補の出る1行の入力欄。候補は上下とEnterで選び、何を選ぶことになるかを、いつも見せておく。 */
export function ChoiceField(props: ChoiceFieldProps) {
  const { label, placeholder, autoFocus, draft, choices } = props;
  const { onDraft, onChoose, onSkip, onEraseEmpty, onLeave, onCancel, onFocus } = props;
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [isOpen, setOpen] = useState(false);
  // 何も書いていないうちは、どれも選んでいない。Enterを押しただけで、何かが入らないようにする。
  const first = draft.trim() ? 0 : -1;
  const [index, setIndex] = useState(first);
  const [lastDraft, setLastDraft] = useState(draft);
  if (lastDraft !== draft) {
    setLastDraft(draft);
    setIndex(first);
  }
  const selected = Math.min(index, choices.length - 1);
  const current = isOpen ? choices[selected] : undefined;

  useEffect(() => {
    if (autoFocus) field.current?.focus();
  }, [autoFocus]);
  useEffect(() => {
    if (selected >= 0) list.current?.children[selected]?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    // Safariは、変換を確定するEnterを、変換が終わったあとのキーとして届ける。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const move = (step: number) => {
      event.preventDefault();
      setOpen(true);
      const count = choices.length;
      if (count) setIndex((Math.max(selected, step > 0 ? -1 : 0) + step + count) % count);
    };
    if (event.key === 'ArrowDown') move(1);
    else if (event.key === 'ArrowUp') move(-1);
    else if (event.key === 'Enter') {
      event.preventDefault();
      if (current) onChoose(current.value);
      else if (!draft.trim()) onSkip(event.currentTarget);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      onCancel();
    } else if (event.key === 'Backspace' && !draft && !event.repeat && onEraseEmpty) {
      // 押し続けて文字を消しているときは、続けて値まで消さない。
      event.preventDefault();
      onEraseEmpty();
    }
  }

  return (
    <span className="choice-field">
      <input
        ref={field}
        role="combobox"
        aria-label={label}
        aria-expanded={isOpen && choices.length > 0}
        aria-controls={id}
        aria-autocomplete="list"
        aria-activedescendant={current ? `${id}-${selected}` : undefined}
        autoComplete="off"
        placeholder={placeholder}
        value={draft}
        onChange={(event) => {
          onDraft(event.currentTarget.value);
          setOpen(true);
        }}
        onFocus={() => {
          setOpen(true);
          onFocus?.();
        }}
        onBlur={() => {
          setOpen(false);
          onLeave();
        }}
        onKeyDown={handleKey}
      />
      {isOpen && choices.length > 0 && (
        <div
          ref={list}
          id={id}
          className="suggestions"
          role="listbox"
          aria-label={`${label}の候補`}
        >
          {choices.map(({ value, name, note }, order) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: キーの操作は、入力欄にカーソルを置いたまま上で受ける
            <div
              key={value}
              id={`${id}-${order}`}
              role="option"
              tabIndex={-1}
              aria-selected={order === selected}
              // 押しても、入力欄からカーソルが外れないようにする。
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onChoose(value)}
            >
              <span>{name}</span>
              {note && <small>{note}</small>}
            </div>
          ))}
        </div>
      )}
    </span>
  );
}
