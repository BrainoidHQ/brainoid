import type { LinkSuggestion } from '@brainoid/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.ts';
import { Notice } from '../parts/notice.tsx';

interface LinkSuggestionsProps {
  slug: string;
  pageId: string;
  /** 本文に1行足す。自分が書いたのと同じことになる。 */
  onAdd(suggestion: LinkSuggestion): void;
}

export const suggestionsKey = (slug: string, pageId: string | null) => [
  'projects',
  slug,
  'suggestions',
  pageId,
];

/** エージェントが見つけた、つながりの提案。なければ、何も出さない。 */
export function LinkSuggestions({ slug, pageId, onAdd }: LinkSuggestionsProps) {
  const queries = useQueryClient();
  const queryKey = suggestionsKey(slug, pageId);
  const suggestions = useQuery({
    queryKey,
    queryFn: () => api.listSuggestions(slug, pageId),
    staleTime: 0,
  });
  const decide = useMutation({
    mutationFn: ({ one, accept }: { one: LinkSuggestion; accept: boolean }) =>
      api.decideSuggestion(slug, pageId, one.id, accept),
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
              <span className="relation">{one.relation}::</span> {one.target}
            </span>
            <button
              type="button"
              disabled={decide.isPending}
              aria-label={`足す ${one.relation}:: ${one.target}`}
              onClick={() => decide.mutate({ one, accept: true })}
            >
              足す
            </button>
            <button
              type="button"
              className="quiet"
              disabled={decide.isPending}
              aria-label={`いらない ${one.relation}:: ${one.target}`}
              onClick={() => decide.mutate({ one, accept: false })}
            >
              いらない
            </button>
          </li>
        ))}
      </ul>
      <Notice error={decide.error} />
    </section>
  );
}
