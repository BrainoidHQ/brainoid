import type { LinkSuggestion } from '@brainoid/notes-contract';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.ts';

interface LinkSuggestionsProps {
  slug: string;
  noteId: string;
  /** 本文に1行足す。自分が書いたのと同じことになる。 */
  onAdd(suggestion: LinkSuggestion): void;
}

export const suggestionsKey = (slug: string, noteId: string | null) => [
  'projects',
  slug,
  'suggestions',
  noteId,
];

/** エージェントが見つけた、つながりの提案。なければ、何も出さない。 */
export function LinkSuggestions({ slug, noteId, onAdd }: LinkSuggestionsProps) {
  const queries = useQueryClient();
  const queryKey = suggestionsKey(slug, noteId);
  const suggestions = useQuery({
    queryKey,
    queryFn: () => api.listSuggestions(slug, noteId),
    staleTime: 0,
  });
  const decide = useMutation({
    mutationFn: ({ one, accept }: { one: LinkSuggestion; accept: boolean }) =>
      api.decideSuggestion(slug, noteId, one.id, accept),
    onSuccess: (_, { one, accept }) => {
      if (accept) onAdd(one);
      queries.setQueryData<LinkSuggestion[]>(queryKey, (before = []) =>
        before.filter((other) => other.id !== one.id),
      );
    },
    onError: () => queries.invalidateQueries({ queryKey }),
  });
  if (!suggestions.data?.length) return <Notice error={decide.error} />;
  return (
    <section className="proposals" aria-label="つながりの提案">
      <h2>つながりの提案</h2>
      <ul className="lines">
        {suggestions.data.map((one) => (
          <li key={one.id} className="line">
            <span className="body">
              <span className="relation">{one.relation}</span> {one.target}
            </span>
            <button
              type="button"
              disabled={decide.isPending}
              aria-label={`追加 ${one.relation} ${one.target}`}
              onClick={() => decide.mutate({ one, accept: true })}
            >
              追加
            </button>
            <button
              type="button"
              className="quiet"
              disabled={decide.isPending}
              aria-label={`追加しない ${one.relation} ${one.target}`}
              onClick={() => decide.mutate({ one, accept: false })}
            >
              追加しない
            </button>
          </li>
        ))}
      </ul>
      <Notice error={decide.error} />
    </section>
  );
}
