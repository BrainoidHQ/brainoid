import { NOTE_KIND_NAMES, NOTE_KINDS, type NoteKind } from '@brainoid/notes-contract';

interface KindPickerProps {
  kind: NoteKind;
  isPending: boolean;
  onChange(kind: NoteKind): void;
}

/** ノートの種類。最初は「ノート」なので、ふだんは触らずに書き始められる。 */
export function KindPicker({ kind, isPending, onChange }: KindPickerProps) {
  return (
    <select
      className="kind"
      aria-label="種類"
      data-kind={kind}
      value={kind}
      disabled={isPending}
      onChange={(event) => {
        const next = NOTE_KINDS.find((one) => one === event.currentTarget.value);
        if (next) onChange(next);
      }}
    >
      {NOTE_KINDS.map((one) => (
        <option key={one} value={one}>
          {NOTE_KIND_NAMES[one]}
        </option>
      ))}
    </select>
  );
}
