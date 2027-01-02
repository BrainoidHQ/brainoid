import {
  dayLabel,
  dayTitle,
  type Member,
  namedDays,
  noteKey,
  noteTitleSchema,
} from '@brainoid/notes-contract';
import { $completeLink } from '@brainoid/notes-document';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { LexicalEditor } from 'lexical';
import { useCallback } from 'react';
import { api } from '../api.ts';
import { useToday } from '../parts/today.ts';
import { type Choice, ChoiceList } from './choice-list.tsx';
import type { OpenLink } from './note-editor.ts';

interface SuggestionsProps {
  editor: LexicalEditor;
  slug: string;
  link: OpenLink;
  members: readonly Member[];
  onClose: () => void;
}

/** `[[` のあとに出る候補。選ばずに書き続けても、じゃまをしない。 */
export function Suggestions(props: SuggestionsProps) {
  const { editor, slug, link, members, onClose } = props;
  const typed = link.typed.trim();
  const titles = useQuery({
    queryKey: ['projects', slug, 'titles', noteKey(typed), noteKey(link.relation)],
    queryFn: () => api.suggestTitles(slug, typed, link.relation),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  const choices = choose(typed, titles.data ?? [], members, useToday());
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
  today: string,
): Choice[] {
  const key = noteKey(typed);
  const hasTitle = titles.some((title) => noteKey(title) === key);
  const choices: Choice[] = titles.map((name) => ({ name }));
  for (const { name, words, day } of typed ? namedDays(today) : []) {
    const names = [name, ...words].map(noteKey);
    if (!names.some((each) => each.startsWith(key))) continue;
    const choice = { name: dayTitle(day), hint: name + dayLabel(day).replace(/^.+(?=（)/u, '') };
    // 「明日」まで打った人は、その日を指したい。途中までなら、その言葉で始まるノートを先に見せる。
    if (names.includes(key) && !hasTitle) choices.unshift(choice);
    else choices.push(choice);
  }
  if (typed) {
    for (const member of members) {
      const icon = member.usernames[0];
      if (icon && noteKey(icon).startsWith(key)) {
        choices.push({ name: `${icon}.icon`, hint: 'アイコン' });
      }
    }
  }
  const isNew = !choices.some((choice) => noteKey(choice.name) === key);
  if (isNew && noteTitleSchema.safeParse(typed).success) {
    choices.push({ name: typed, hint: '新しいノート' });
  }
  return choices;
}
