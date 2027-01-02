import { $caret, $cellPlace } from '@brainoid/notes-document';
import type { YCollabBinding } from '@lexical/y';
import { type LexicalEditor, mergeRegister } from 'lexical';
import { useEffect, useRef, useState } from 'react';
import { TABLE_COMMANDS } from './table-commands.ts';

/** カーソルのある表の行の、左の余白に出るボタン。行と列を足したり消したりする。 */
export function TableMenu({ editor, collab }: { editor: LexicalEditor; collab: YCollabBinding }) {
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const [isOpen, setOpen] = useState(false);

  useEffect(() => {
    const root = editor.getRootElement();
    if (!root) return;
    const refresh = () => {
      const next = findRow(editor, root);
      setPlace(next);
      if (!next) setOpen(false);
    };
    refresh();
    root.addEventListener('focus', refresh);
    root.addEventListener('blur', refresh);
    root.addEventListener('scroll', refresh);
    const resize = new ResizeObserver(refresh);
    resize.observe(root);
    const stop = mergeRegister(
      editor.registerUpdateListener(refresh),
      editor.registerEditableListener(refresh),
    );
    return () => {
      stop();
      resize.disconnect();
      root.removeEventListener('focus', refresh);
      root.removeEventListener('blur', refresh);
      root.removeEventListener('scroll', refresh);
    };
  }, [editor]);

  useEffect(() => {
    if (!isOpen) return;
    const close = () => setOpen(false);
    const outside = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [isOpen]);

  if (!place) return null;
  return (
    // 押しても、表からカーソルが外れないようにする。
    <div
      ref={menu}
      className="table-menu"
      style={place}
      role="toolbar"
      aria-label="表"
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        className="quiet"
        aria-label="行と列の操作"
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
      >
        ⋯
      </button>
      {isOpen && (
        <div className="suggestions" role="menu" aria-label="行と列の操作">
          {TABLE_COMMANDS.map(({ name, isDanger, $run }) => (
            <button
              key={name}
              type="button"
              role="menuitem"
              className={isDanger ? 'quiet danger' : 'quiet'}
              onClick={() => {
                collab.binding.undoManager?.stopCapturing();
                editor.update($run);
                setOpen(false);
              }}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** カーソルのある表の行の、左上の場所。 */
function findRow(editor: LexicalEditor, root: HTMLElement): { left: number; top: number } | null {
  if (!editor.isEditable() || root.ownerDocument.activeElement !== root) return null;
  const cell = editor.getEditorState().read(() => {
    const place = $caret() && $cellPlace();
    return place ? { key: place.cell.getKey(), first: place.row.getFirstChild()?.getKey() } : null;
  });
  const element = cell?.first ? editor.getElementByKey(cell.first) : null;
  if (!element) return null;
  const base = root.getBoundingClientRect();
  const rect = element.getBoundingClientRect();
  // 表が横に動いて、行の左の端が隠れていても、ボタンは余白に残す。
  const margin = Number.parseFloat(getComputedStyle(root).paddingInlineStart) || 0;
  return { left: Math.max(margin, rect.left - base.left), top: rect.top - base.top };
}
