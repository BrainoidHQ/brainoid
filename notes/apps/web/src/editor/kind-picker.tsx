import { PAGE_KIND_NAMES, PAGE_KINDS, type PageKind } from '@brainoid/contract';

interface KindPickerProps {
  kind: PageKind;
  isPending: boolean;
  onChange(kind: PageKind): void;
}

/** ページの種類。最初は「ページ」なので、ふだんは触らずに書き始められる。 */
export function KindPicker({ kind, isPending, onChange }: KindPickerProps) {
  return (
    <select
      className="kind"
      aria-label="種類"
      data-kind={kind}
      value={kind}
      disabled={isPending}
      onChange={(event) => {
        const next = PAGE_KINDS.find((one) => one === event.currentTarget.value);
        if (next) onChange(next);
      }}
    >
      {PAGE_KINDS.map((one) => (
        <option key={one} value={one}>
          {PAGE_KIND_NAMES[one]}
        </option>
      ))}
    </select>
  );
}
