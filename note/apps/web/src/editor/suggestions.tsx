import { AI_NAME, type Member, pageKey, pageTitleSchema } from '@brainoid/contract';
import { $completeLink } from '@brainoid/document';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { LexicalEditor } from 'lexical';
import { useCallback } from 'react';
import { api } from '../api.ts';
import { type Choice, ChoiceList } from './choice-list.tsx';
import type { OpenLink } from './page-editor.ts';

interface SuggestionsProps {
  editor: LexicalEditor;
  slug: string;
  link: OpenLink;
  members: readonly Member[];
  canAsk: boolean;
  onClose: () => void;
}

/** `[[` のあとに出る候補。選ばずに書き続けても、じゃまをしない。 */
export function Suggestions(props: SuggestionsProps) {
  const { editor, slug, link, members, canAsk, onClose } = props;
  const typed = link.typed.trim();
  const titles = useQuery({
    queryKey: ['projects', slug, 'titles', pageKey(typed), pageKey(link.relation)],
    queryFn: () => api.suggestTitles(slug, typed, link.relation),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  const choices = choose(typed, titles.data ?? [], members, canAsk);
  const $pick = useCallback(({ name }: Choice) => void $completeLink(name), []);
  return (
    <ChoiceList
      editor={editor}
      label="リンク先の候補"
      choices={choices}
      typed={typed}
      left={link.left}
      top={link.top}
      $pick={$pick}
      onClose={onClose}
    />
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
      const icon = member.usernames[0];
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
