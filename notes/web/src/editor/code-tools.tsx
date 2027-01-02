import { $caret, $codeBlockOf, $codeText, $isCodeLineNode } from '@brainoid/notes-document';
import { CopyButton } from '@brainoid/shared-web/parts/copy-button.tsx';
import type { YCollabBinding } from '@lexical/y';
import { $getNearestNodeFromDOMNode, type LexicalEditor, mergeRegister } from 'lexical';
import { useEffect, useRef, useState } from 'react';
import { LANGUAGES, languageLabel } from '../parts/code-tokens.ts';

interface Block {
  /** 最初の行。 */
  key: string;
  language: string;
  text: string;
  left: number;
  top: number;
  width: number;
}

/** コードブロックの上の端に出る、言語の選択とコピー。指しているブロックか、カーソルのあるブロックに出す。 */
export function CodeTools({ editor, collab }: { editor: LexicalEditor; collab: YCollabBinding }) {
  const tools = useRef<HTMLDivElement>(null);
  const [block, setBlock] = useState<Block | null>(null);

  useEffect(() => {
    const root = editor.getRootElement();
    if (!root) return;
    let hovered: string | null = null;
    const refresh = () => {
      // 言語を選んでいる間は、本文からカーソルが外れても、そのまま出しておく。
      if (tools.current?.contains(root.ownerDocument.activeElement)) return;
      setBlock(readBlock(editor, root, hovered));
    };
    const onOver = (event: PointerEvent) => {
      const { target } = event;
      if (!(target instanceof Element) || tools.current?.contains(target)) return;
      const line = root.contains(target) ? target.closest('.code-line') : null;
      const key = line && editor.read(() => $getNearestNodeFromDOMNode(line)?.getKey());
      if ((key ?? null) === hovered) return;
      hovered = key ?? null;
      refresh();
    };
    const { ownerDocument } = root;
    ownerDocument.addEventListener('pointerover', onOver);
    root.addEventListener('focus', refresh);
    root.addEventListener('blur', refresh);
    const resize = new ResizeObserver(refresh);
    resize.observe(root);
    const stop = mergeRegister(
      editor.registerUpdateListener(refresh),
      editor.registerEditableListener(refresh),
    );
    return () => {
      stop();
      resize.disconnect();
      ownerDocument.removeEventListener('pointerover', onOver);
      root.removeEventListener('focus', refresh);
      root.removeEventListener('blur', refresh);
    };
  }, [editor]);

  if (!block) return null;
  const { key, language, text, ...place } = block;
  const choose = (next: string) => {
    collab.binding.undoManager?.stopCapturing();
    editor.update(() => {
      for (const line of $codeBlockOf(key) ?? []) line.setLanguage(next);
    });
    setBlock({ ...block, language: next });
    editor.focus();
  };
  const label = languageLabel(language);
  const known = LANGUAGES.find((one) => one.label === label);
  return (
    <div
      ref={tools}
      className="code-tools"
      role="toolbar"
      aria-label="コード"
      style={place}
      // 「コピー」を押しても、本文からカーソルが外れないようにする。
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLSelectElement)) event.preventDefault();
      }}
    >
      {editor.isEditable() ? (
        <select
          aria-label="コードの言語"
          value={known?.value ?? language}
          onChange={(event) => choose(event.currentTarget.value)}
        >
          <option value="">言語を選ぶ</option>
          {language && !known && <option value={language}>{language}</option>}
          {LANGUAGES.map(({ value, label: name }) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
      ) : (
        <span />
      )}
      <CopyButton key={`${key} ${text}`} text={text} className="quiet" />
    </div>
  );
}

function readBlock(editor: LexicalEditor, root: HTMLElement, hovered: string | null): Block | null {
  const hasFocus = root.ownerDocument.activeElement === root;
  const found = editor.getEditorState().read(() => {
    const line = hasFocus ? $caret()?.line : null;
    const block =
      (hovered && $codeBlockOf(hovered)) ||
      ($isCodeLineNode(line) ? $codeBlockOf(line.getKey()) : null);
    const [first] = block ?? [];
    if (!block || !first) return null;
    return { key: first.getKey(), language: first.getLanguage(), text: $codeText(block) };
  });
  const element = found && editor.getElementByKey(found.key);
  if (!found || !element) return null;
  const base = root.getBoundingClientRect();
  const { left, top, width } = element.getBoundingClientRect();
  return { ...found, left: left - base.left, top: top - base.top, width };
}
