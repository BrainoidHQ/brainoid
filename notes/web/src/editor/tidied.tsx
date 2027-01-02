import { isTypeRelation, noteKey, type TidiedField } from '@brainoid/notes-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api.ts';

/** AIが自動で入れた値の印と、よりどころの文と、元に戻すボタン。 */

export const tidiedKey = (slug: string, noteId: string | null) => [
  'projects',
  slug,
  'tidied',
  noteId,
];

export interface Tidied {
  /** よりどころにした文。AIが入れたままの値でなければnull。 */
  quoteOf(name: string, value: string): string | null;
  confirm(name: string): void;
  undo(): void;
  isPending: boolean;
  error: unknown;
}

const NOTHING: TidiedField[] = [];

/** まだないノートや、型とエージェントのノートなら、noteIdはnull。 */
export function useTidied(slug: string, noteId: string | null): Tidied {
  const queries = useQueryClient();
  const queryKey = tidiedKey(slug, noteId);
  const found = useQuery({
    queryKey,
    queryFn: () => api.listTidied(slug, noteId ?? ''),
    // 整えるのをやめたあとも、入れた値の印は残す。
    enabled: noteId !== null,
    staleTime: 0,
  });
  const fields = (noteId && found.data) || NOTHING;
  const isSame = (one: string, other: string) =>
    noteKey(one) === noteKey(other) || (isTypeRelation(one) && isTypeRelation(other));
  const confirm = useMutation({
    mutationFn: (name: string) => api.confirmTidied(slug, noteId ?? '', name),
    onSuccess: (_, name) =>
      queries.setQueryData<TidiedField[]>(queryKey, (before = []) =>
        before.filter((field) => !isSame(field.name, name)),
      ),
  });
  const undo = useMutation({
    mutationFn: () => api.undoTidied(slug, noteId ?? ''),
    onSuccess: () => queries.setQueryData<TidiedField[]>(queryKey, []),
  });
  return {
    // 人が直した直後は、サーバーの記録がまだ前のままでも、いまの値と違うので印は出ない。
    quoteOf: (name, value) =>
      fields.find((field) => isSame(field.name, name))?.values.find((one) => one.value === value)
        ?.quote ?? null,
    confirm: confirm.mutate,
    undo: undo.mutate,
    isPending: confirm.isPending || undo.isPending,
    error: confirm.error ?? undo.error,
  };
}

interface TidiedMarkProps {
  value: string;
  quote: string;
  isEditable: boolean;
  onConfirm(): void;
  onRemove(): void;
}

/** 値の後ろの「✦」。押すと、よりどころにした文が出る。 */
export function TidiedMark({ value, quote, isEditable, onConfirm, onRemove }: TidiedMarkProps) {
  const [isOpen, setOpen] = useState(false);
  const place = useRef<HTMLSpanElement>(null);
  const id = useId();
  useEffect(() => {
    if (!isOpen) return;
    const close = (event: Event) => {
      const isEscape = event instanceof KeyboardEvent && event.key === 'Escape';
      if (isEscape) place.current?.querySelector('button')?.focus();
      if (isEscape || (event.type === 'pointerdown' && !isInside(event))) setOpen(false);
    };
    const isInside = (event: Event) => place.current?.contains(event.target as Node);
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [isOpen]);
  return (
    <span ref={place} className="tidied-mark">
      <button
        type="button"
        aria-label={`「${value}」はAIが入力しました。理由を見る`}
        aria-expanded={isOpen}
        aria-controls={id}
        onClick={() => setOpen(!isOpen)}
      >
        ✦
      </button>
      {isOpen && (
        <span id={id} className="tidied-reason">
          <span>AIが本文のこの部分をもとに入力しました</span>
          <q>{quote}</q>
          {isEditable && (
            <span className="tidied-choices">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onConfirm();
                }}
              >
                正しい
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onRemove();
                }}
              >
                削除
              </button>
            </span>
          )}
        </span>
      )}
    </span>
  );
}

/** AIが入れた値が1つでもあるときに、欄の下に出す。 */
export function TidiedNote({ tidied, isEditable }: { tidied: Tidied; isEditable: boolean }) {
  return (
    <p className="tidied">
      <span>✦は、AIが自動で入力した値です</span>
      {isEditable && (
        <button type="button" disabled={tidied.isPending} onClick={tidied.undo}>
          すべて元に戻す
        </button>
      )}
    </p>
  );
}
