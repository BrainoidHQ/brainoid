import { dayLabel, dayTitle, isDay, namedDays } from '@brainoid/notes-contract';
import { noteLink } from '@brainoid/notes-document';
import { $getSelection, $isRangeSelection, type LexicalEditor } from 'lexical';
import { type FormEvent, useState } from 'react';
import { useToday } from '../parts/today.ts';

interface DayFieldProps {
  editor: LexicalEditor;
  left: number;
  top: number;
  onClose: () => void;
}

/** 「/」のメニューで「日付」を選んだ場所に出る、日付を選ぶ欄。選ぶと、その日のノートへのリンクが入る。 */
export function DayField({ editor, left, top, onClose }: DayFieldProps) {
  const today = useToday();
  const [picked, setPicked] = useState(today);

  function insert(day: string) {
    // 欄を開いた間も、本文のカーソルは、開いたときの場所に残っている。
    editor.update(
      () => {
        const selection = $getSelection();
        if ($isRangeSelection(selection)) selection.insertText(noteLink(dayTitle(day)));
      },
      { discrete: true },
    );
    finish();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (isDay(picked)) insert(picked);
  }
  function finish() {
    onClose();
    editor.focus();
  }
  return (
    <form
      className="suggestions day-field"
      aria-label="日付"
      // 狭い画面でも、右の端からはみ出さない。
      style={{ left: `clamp(0px, ${left}px, 100% - 17rem)`, top }}
      onSubmit={submit}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') finish();
      }}
    >
      {namedDays(today).map(({ name, day }, order) => (
        <button
          key={name}
          type="button"
          className="quiet"
          // biome-ignore lint/a11y/noAutofocus: 「日付」を選んだ人が、続けて日を選ぶ欄
          autoFocus={order === 0}
          // Safariでは、押したボタンに焦点が移らない。欄が閉じる前に、押したことが伝わるようにする。
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => insert(day)}
        >
          <span>{name}</span>
          <small>{dayLabel(day)}</small>
        </button>
      ))}
      <div>
        <input
          type="date"
          aria-label="ほかの日"
          required
          value={picked}
          onChange={(event) => setPicked(event.currentTarget.value)}
        />
        <button type="submit" onMouseDown={(event) => event.preventDefault()}>
          追加
        </button>
      </div>
    </form>
  );
}
