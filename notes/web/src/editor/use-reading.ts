import type { FactsStore } from '@brainoid/notes-document';
import type { LexicalEditor } from 'lexical';
import { useEffect, useState } from 'react';

const DELAY_MS = 300;

/**
 * 本文と欄から読み取ったもの。書く手が止まるたびに読み直す。打つたびに読むと、長いノートで重くなる。
 * 本文がまだ手元に揃っていなければnull。$readは、描くたびに変わらないものを渡す。
 */
export function useReading<T>(editor: LexicalEditor, facts: FactsStore, $read: () => T): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let shown = '';
    const read = () => {
      if (!editor.isEditable()) return;
      const next = editor.getEditorState().read($read);
      const text = JSON.stringify(next);
      if (text === shown) return;
      shown = text;
      setValue(next);
    };
    read();
    const stopUpdates = editor.registerUpdateListener(({ dirtyElements, dirtyLeaves }) => {
      if (!dirtyElements.size && !dirtyLeaves.size) return;
      clearTimeout(timer);
      timer = setTimeout(read, DELAY_MS);
    });
    // 欄は1つずつ書き終えてから変わるので、待たずに読み直す。
    const stopFacts = facts.observe(read);
    const stopEditable = editor.registerEditableListener(read);
    return () => {
      stopUpdates();
      stopFacts();
      stopEditable();
      clearTimeout(timer);
      setValue(null);
    };
  }, [editor, facts, $read]);
  return value;
}
