import { type KeyboardEvent, type RefObject, useEffect } from 'react';

interface TitleFieldProps {
  field: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  problem: string | null;
  placeholder?: string;
  onDraft(draft: string): void;
  /** Enterか下の矢印で、本文へ進む。 */
  onNext(): void;
  onBlur?(): void;
  onCancel?(): void;
}

/** 紙の一番上の、タイトルの欄。長いタイトルは折り返すが、改行は入らない。 */
export function TitleField({
  field,
  draft,
  problem,
  placeholder,
  onDraft,
  onNext,
  onBlur,
  onCancel,
}: TitleFieldProps) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: 文字が変わるたびに、高さを合わせ直す
  useEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = '0';
    element.style.height = `${element.scrollHeight}px`;
  }, [draft]);

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') onCancel?.();
    const atEnd = event.currentTarget.selectionStart === draft.length;
    if (event.key === 'Enter' || (event.key === 'ArrowDown' && atEnd)) {
      event.preventDefault();
      onNext();
    }
  }

  return (
    <>
      <h1 className="title">
        <textarea
          ref={field}
          rows={1}
          aria-label="タイトル"
          aria-invalid={problem !== null}
          placeholder={placeholder}
          enterKeyHint="next"
          value={draft}
          onChange={(event) => onDraft(event.currentTarget.value.replace(/\n/g, ''))}
          onBlur={onBlur}
          onKeyDown={handleKey}
        />
      </h1>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}
