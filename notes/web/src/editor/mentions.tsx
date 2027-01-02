import { type Member, noteKey } from '@brainoid/notes-contract';
import { $completeMention, mention, noteMention } from '@brainoid/notes-document';
import { AI_NAME } from '@brainoid/shared-contract';
import { useQuery } from '@tanstack/react-query';
import type { LexicalEditor } from 'lexical';
import { useCallback } from 'react';
import { api } from '../api.ts';
import { type Choice, ChoiceList } from './choice-list.tsx';
import type { OpenTyping } from './note-editor.ts';

const NO_AGENTS: string[] = [];

/** プロジェクトにあるエージェントの名前。新しくできたものも出るように、候補を開くたびに読み直す。 */
export function useAgents(slug: string): string[] {
  const agents = useQuery({
    queryKey: ['projects', slug, 'agents'],
    queryFn: () => api.listAgents(slug),
    staleTime: 5_000,
  });
  return agents.data ?? NO_AGENTS;
}

interface MentionsProps {
  editor: LexicalEditor;
  slug: string;
  mention: OpenTyping;
  members: readonly Member[];
  canAsk: boolean;
  onClose: () => void;
}

interface MentionChoice extends Choice {
  /** 本文に入れる文字。 */
  text: string;
  words: readonly string[];
}

/** 「@」のあとに出る候補。選ばずに書き続けても、じゃまをしない。 */
export function Mentions(props: MentionsProps) {
  const { editor, slug, mention: open, members, canAsk, onClose } = props;
  const agents = useAgents(slug);
  const choices = [...(canAsk ? toAsk(agents) : []), ...members.flatMap(toPerson)];
  const $pick = useCallback(({ text }: MentionChoice) => void $completeMention(text), []);
  return (
    <ChoiceList
      editor={editor}
      label="メンションする相手"
      choices={find(open.typed, choices)}
      typed={open.typed}
      left={open.left}
      top={open.top}
      $pick={$pick}
      onClose={onClose}
    />
  );
}

const toAsk = (agents: readonly string[]): MentionChoice[] => [
  { name: mention(AI_NAME), hint: 'AIに聞く', text: mention(AI_NAME), words: ['えーあい'] },
  ...agents.map((title) => ({
    name: mention(title),
    hint: 'エージェント',
    text: noteMention(title),
    words: [],
  })),
];

const toPerson = ({ usernames: [username], displayName }: Member): MentionChoice[] =>
  username
    ? [
        {
          name: mention(username),
          hint: displayName,
          text: mention(username),
          words: [displayName],
        },
      ]
    : [];

/** 書いた文字を名前に含むもの。その文字から始まるものを先に出す。 */
function find(typed: string, choices: readonly MentionChoice[]): MentionChoice[] {
  const key = noteKey(typed);
  const rank = ({ name, words }: MentionChoice) => {
    const names = [name.slice(1), ...words].map(noteKey);
    if (names.some((one) => one.startsWith(key))) return 0;
    return names.some((one) => one.includes(key)) ? 1 : 2;
  };
  return choices.filter((one) => rank(one) < 2).toSorted((a, b) => rank(a) - rank(b));
}
