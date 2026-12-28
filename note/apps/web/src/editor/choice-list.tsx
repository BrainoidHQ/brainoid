import {
  COMMAND_PRIORITY_HIGH,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
  type LexicalCommand,
  type LexicalEditor,
  mergeRegister,
} from 'lexical';
import { useEffect, useId, useRef, useState } from 'react';

export interface Choice {
  name: string;
  note?: string | undefined;
}

interface ChoiceListProps<T extends Choice> {
  editor: LexicalEditor;
  label: string;
  choices: readonly T[];
  /** 書いている文字。変わったら、先頭から選び直す。 */
  typed: string;
  left: number;
  top: number;
  /** 本文を書き換える中で呼ばれる。 */
  $pick: (choice: T) => void;
  onClose: () => void;
}

/** 書いている場所の下に出る候補。カーソルは本文に置いたまま、上下とEnterで選ぶ。 */
export function ChoiceList<T extends Choice>(props: ChoiceListProps<T>) {
  const { editor, label, choices, typed, left, top, $pick, onClose } = props;
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const selected = Math.min(index, choices.length - 1);
  const current = choices[selected];

  const [lastTyped, setLastTyped] = useState(typed);
  if (lastTyped !== typed) {
    setLastTyped(typed);
    setIndex(0);
  }

  useEffect(() => {
    const on = (command: LexicalCommand<KeyboardEvent>, act: () => void) =>
      editor.registerCommand(
        command,
        (event) => {
          if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
          event.preventDefault();
          act();
          return true;
        },
        COMMAND_PRIORITY_HIGH,
      );
    if (!current) return;
    const count = choices.length;
    const pick = () => $pick(current);
    return mergeRegister(
      on(KEY_ARROW_DOWN_COMMAND, () => setIndex((selected + 1) % count)),
      on(KEY_ARROW_UP_COMMAND, () => setIndex((selected + count - 1) % count)),
      on(KEY_ENTER_COMMAND as LexicalCommand<KeyboardEvent>, pick),
      on(KEY_TAB_COMMAND, pick),
      on(KEY_ESCAPE_COMMAND, onClose),
    );
  }, [editor, choices.length, current, selected, $pick, onClose]);

  useEffect(() => {
    const root = editor.getRootElement();
    root?.setAttribute('aria-activedescendant', `${id}-${selected}`);
    list.current?.children[selected]?.scrollIntoView({ block: 'nearest' });
    return () => root?.removeAttribute('aria-activedescendant');
  }, [editor, id, selected]);

  if (!current) return null;
  return (
    <div ref={list} className="suggestions" role="listbox" aria-label={label} style={{ left, top }}>
      {choices.map((choice, order) => (
        // biome-ignore lint/a11y/useKeyWithClickEvents: キーの操作は、本文にカーソルを置いたまま上で受ける
        <div
          key={`${choice.name} ${choice.note ?? ''}`}
          id={`${id}-${order}`}
          role="option"
          tabIndex={-1}
          aria-selected={order === selected}
          // 押しても、本文からカーソルが外れないようにする。
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => editor.update(() => $pick(choice))}
        >
          <span>{choice.name}</span>
          {choice.note && <small>{choice.note}</small>}
        </div>
      ))}
    </div>
  );
}
