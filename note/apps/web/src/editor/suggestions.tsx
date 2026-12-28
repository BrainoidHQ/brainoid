import { AI_NAME, type Member, pageKey, pageTitleSchema } from '@brainoid/contract';
import { $completeLink } from '@brainoid/document';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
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
import { useEffect, useId, useState } from 'react';
import { api } from '../api.ts';
import type { OpenLink } from './page-editor.ts';

interface SuggestionsProps {
  editor: LexicalEditor;
  slug: string;
  link: OpenLink;
  members: readonly Member[];
  canAsk: boolean;
  onClose: () => void;
}

interface Choice {
  name: string;
  note?: string;
}

/** `[[` のあとに出る候補。選ばずに書き続けても、じゃまをしない。 */
export function Suggestions(props: SuggestionsProps) {
  const { editor, slug, link, members, canAsk, onClose } = props;
  const id = useId();
  const typed = link.typed.trim();
  const titles = useQuery({
    queryKey: ['projects', slug, 'titles', pageKey(typed), pageKey(link.relation)],
    queryFn: () => api.suggestTitles(slug, typed, link.relation),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  const choices = choose(typed, titles.data ?? [], members, canAsk);
  const [index, setIndex] = useState(0);
  const selected = Math.min(index, choices.length - 1);
  const current = choices[selected];

  // 書いている文字が変わったら、先頭から選び直す。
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
    const pick = () => $completeLink(current.name);
    return mergeRegister(
      on(KEY_ARROW_DOWN_COMMAND, () => setIndex((selected + 1) % count)),
      on(KEY_ARROW_UP_COMMAND, () => setIndex((selected + count - 1) % count)),
      on(KEY_ENTER_COMMAND as LexicalCommand<KeyboardEvent>, pick),
      on(KEY_TAB_COMMAND, pick),
      on(KEY_ESCAPE_COMMAND, onClose),
    );
  }, [editor, choices.length, current, selected, onClose]);

  useEffect(() => {
    const root = editor.getRootElement();
    root?.setAttribute('aria-activedescendant', `${id}-${selected}`);
    return () => root?.removeAttribute('aria-activedescendant');
  }, [editor, id, selected]);

  if (!current) return null;
  return (
    <div
      className="suggestions"
      role="listbox"
      aria-label="リンク先の候補"
      style={{ left: link.left, top: link.top }}
    >
      {choices.map((choice, order) => (
        // biome-ignore lint/a11y/useKeyWithClickEvents: キーの操作は、本文にカーソルを置いたまま上で受ける
        <div
          key={choice.name}
          id={`${id}-${order}`}
          role="option"
          tabIndex={-1}
          aria-selected={order === selected}
          // 押しても、本文からカーソルが外れないようにする。
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => editor.update(() => $completeLink(choice.name))}
        >
          <span>{choice.name}</span>
          {choice.note && <small>{choice.note}</small>}
        </div>
      ))}
    </div>
  );
}

function choose(
  typed: string,
  titles: readonly string[],
  members: readonly Member[],
  canAsk: boolean,
): Choice[] {
  const key = pageKey(typed);
  const choices: Choice[] = titles.map((name) => ({ name }));
  if (typed) {
    for (const member of members) {
      const icon = member.iconNames[0];
      if (icon && pageKey(icon).startsWith(key)) {
        choices.push({ name: `${icon}.icon`, note: 'アイコン' });
      }
    }
  }
  // 「AI」まで打ったときにだけ出す。使わない人の候補に、毎回混ざらないようにする。
  if (canAsk && pageKey(`${AI_NAME}.icon`).startsWith(key) && key.length >= AI_NAME.length) {
    choices.push({ name: `${AI_NAME}.icon`, note: 'AIに聞く' });
  }
  const isNew = !choices.some((choice) => pageKey(choice.name) === key);
  if (isNew && pageTitleSchema.safeParse(typed).success) {
    choices.push({ name: typed, note: 'まだないページ' });
  }
  return choices;
}
