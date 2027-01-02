import {
  $canLinkSelection,
  $canStyleLines,
  $linkSelection,
  $selectedFormats,
  $selectedLineStyle,
  $toggleLineStyle,
  type Format,
  type LineStyle,
} from '@brainoid/notes-document';
import type { YCollabBinding } from '@lexical/y';
import {
  COMMAND_PRIORITY_LOW,
  FORMAT_TEXT_COMMAND,
  KEY_DOWN_COMMAND,
  type LexicalEditor,
  mergeRegister,
} from 'lexical';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

const BUTTONS: readonly { format: Format; label: string }[] = [
  { format: 'bold', label: '太字' },
  { format: 'italic', label: '斜体' },
  { format: 'strikethrough', label: '取り消し線' },
  { format: 'code', label: 'コード' },
];

const LINE_BUTTONS: readonly { style: LineStyle; label: string }[] = [
  { style: 'heading1', label: '見出し' },
  { style: 'bullet', label: '箇条書き' },
  { style: 'number', label: '番号' },
  { style: 'task', label: 'チェック' },
  { style: 'quote', label: '引用' },
];

/** 選んだ範囲の、最初の行と最後の行の場所。 */
interface Selected {
  formats: readonly Format[];
  style: LineStyle | null;
  /** 行の形を変えられるか。表の中では変えられない。 */
  canStyle: boolean;
  canLink: boolean;
  first: DOMRect;
  last: DOMRect;
}

interface FormatBarProps {
  editor: LexicalEditor;
  collab: YCollabBinding;
  /** 選んだ文章を、AIに直してもらう。AIを使えなければ省く。 */
  onRewrite?: (() => void) | undefined;
}

/** 文字を選ぶと出る、書式と行の形のボタン。選び終えるまでは出さない。 */
export function FormatBar({ editor, collab, onRewrite }: FormatBarProps) {
  const bar = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<Selected | null>(null);

  useEffect(() => {
    const root = editor.getRootElement();
    if (!root) return;
    let isDragging = false;
    const refresh = () => setSelected(isDragging ? null : readSelected(editor, root));
    const onDown = () => {
      isDragging = true;
      refresh();
    };
    const onUp = () => {
      if (!isDragging) return;
      isDragging = false;
      refresh();
    };
    root.addEventListener('pointerdown', onDown);
    root.addEventListener('focus', refresh);
    root.addEventListener('blur', refresh);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', refresh);
    const stop = mergeRegister(
      editor.registerUpdateListener(refresh),
      editor.registerEditableListener(refresh),
    );
    return () => {
      stop();
      root.removeEventListener('pointerdown', onDown);
      root.removeEventListener('focus', refresh);
      root.removeEventListener('blur', refresh);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('resize', refresh);
    };
  }, [editor]);

  useLayoutEffect(() => {
    if (bar.current && selected) place(bar.current, selected);
  }, [selected]);

  // ボタンにはキーボードで移れないので、AIには、ここからも頼めるようにする。
  useEffect(() => {
    if (!onRewrite) return;
    return editor.registerCommand(
      KEY_DOWN_COMMAND,
      (event) => {
        if (!isShortcut(event) || !editor.isEditable() || !$selectedFormats()) return false;
        event.preventDefault();
        onRewrite();
        return true;
      },
      COMMAND_PRIORITY_LOW,
    );
  }, [editor, onRewrite]);

  if (!selected) return null;
  const { formats, style: current, canStyle, canLink } = selected;
  /** 1回のボタンを、1回で元に戻せるようにする。 */
  const change = ($change: () => void) => {
    collab.binding.undoManager?.stopCapturing();
    editor.update($change);
  };
  return (
    // 押しても、選んだ範囲が外れないようにする。
    <div
      ref={bar}
      className="format-bar"
      role="toolbar"
      aria-label="選択した文字"
      onMouseDown={(event) => event.preventDefault()}
    >
      {BUTTONS.map(({ format, label }) => (
        <button
          key={format}
          type="button"
          className={format}
          aria-pressed={formats.includes(format)}
          onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, format)}
        >
          {label}
        </button>
      ))}
      {(canStyle || canLink) && <hr />}
      {canStyle &&
        LINE_BUTTONS.map(({ style, label }) => (
          <button
            key={style}
            type="button"
            aria-pressed={current === style}
            onClick={() => change(() => $toggleLineStyle(style))}
          >
            {label}
          </button>
        ))}
      {canLink && (
        <button type="button" onClick={() => change($linkSelection)}>
          リンク
        </button>
      )}
      {onRewrite && (
        <>
          <hr />
          <button type="button" className="rewrite" title="Ctrl+J" onClick={onRewrite}>
            AIで直す
          </button>
        </>
      )}
    </div>
  );
}

const isShortcut = (event: KeyboardEvent) =>
  (event.ctrlKey || event.metaKey) &&
  !event.altKey &&
  !event.shiftKey &&
  !event.isComposing &&
  event.key.toLowerCase() === 'j';

function readSelected(editor: LexicalEditor, root: HTMLElement): Selected | null {
  // 日本語の変換中は、ブラウザが変換中の文字を選んだことにする場合がある。
  if (!editor.isEditable() || editor.isComposing()) return null;
  if (root.ownerDocument.activeElement !== root) return null;
  const { formats, ...line } = editor.getEditorState().read(() => ({
    formats: $selectedFormats(),
    style: $selectedLineStyle(),
    canStyle: $canStyleLines(),
    canLink: $canLinkSelection(),
  }));
  const selection = root.ownerDocument.getSelection();
  if (!formats || !selection?.rangeCount) return null;
  const rects = [...selection.getRangeAt(0).getClientRects()].filter((rect) => rect.width > 0);
  const [first, last] = [rects[0], rects.at(-1)];
  return first && last ? { formats, ...line, first, last } : null;
}

const GAP = 6;

/** 選んだ文字の上に置く。上に場所がないとき、タイトルに重なるとき、上に端末のメニューが出るタッチの画面では、下に置く。 */
function place(bar: HTMLElement, { first, last }: Selected): void {
  const base = bar.offsetParent?.getBoundingClientRect();
  if (!base) return;
  const isTouch = window.matchMedia('(pointer: coarse)').matches;
  const above = first.top - bar.offsetHeight - GAP;
  const isBelow = isTouch || above < Math.max(0, base.top);
  const left = (isBelow ? last : first).left - base.left;
  bar.style.top = `${(isBelow ? last.bottom + GAP : above) - base.top}px`;
  bar.style.left = `${Math.max(0, Math.min(left, base.width - bar.offsetWidth))}px`;
}
