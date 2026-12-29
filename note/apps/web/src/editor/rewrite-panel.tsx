import {
  isActiveReply,
  REWRITE_REQUEST_MAX,
  REWRITE_TEXT_MAX,
  type ReplyProblem,
  type Rewrite,
  type RewriteOrder,
} from '@brainoid/contract';
import {
  $insertBelowPassage,
  $isPassageUnchanged,
  $replacePassage,
  $selectedPassage,
  type Passage,
} from '@brainoid/document';
import type { YCollabBinding } from '@lexical/y';
import { useQuery } from '@tanstack/react-query';
import { type LexicalEditor, PASTE_TAG } from 'lexical';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../api.ts';
import { MarkdownView } from '../parts/markdown-view.tsx';
import { caretPosition } from './page-editor.ts';

/**
 * 選んだ文章を、AIに直してもらう。直した文章は、まずここに見せる。
 * 本文に入れるのは、見た人が選んだときだけで、その人の編集として、1回で元に戻せる。
 */

export interface OpenRewrite {
  passage: Passage;
  /** 選んだところ。直している間も、本文の上で見分けられるようにする。 */
  range: Range;
  left: number;
  top: number;
}

/** いま選んでいるところに開く。文字を選んでいなければnull。 */
export function readOpenRewrite(editor: LexicalEditor): OpenRewrite | null {
  const root = editor.getRootElement();
  const selection = root?.ownerDocument.getSelection();
  const passage = editor.getEditorState().read($selectedPassage);
  if (!root || !passage || !selection?.rangeCount) return null;
  const range = selection.getRangeAt(0).cloneRange();
  const [first, last] = [passage.lines[0], passage.lines.at(-1)].map(
    (line) => line && editor.getElementByKey(line.key),
  );
  if (!passage.part && first && last) {
    range.setStartBefore(first);
    range.setEndAfter(last);
  }
  return { passage, range, ...caretPosition(root) };
}

const ORDERS: readonly { label: string; order: RewriteOrder }[] = [
  { label: 'わかりやすく書き直す', order: { action: 'clarify' } },
  { label: '短くまとめる', order: { action: 'summarize' } },
  { label: '英語に翻訳する', order: { action: 'translate', to: 'en' } },
  { label: '日本語に翻訳する', order: { action: 'translate', to: 'ja' } },
];

const PROBLEMS: Record<ReplyProblem, string> = {
  busy: 'AIが混み合っていて、直せませんでした。少し待ってから、もう一度試してください',
  unavailable: 'いまはAIにつながりません。続くようなら、運営に知らせてください',
  refused: 'AIが、この文章は直せないと答えました',
  too_long: '時間内に終わりませんでした。短く分けて選んでください',
  interrupted: '途中で止まりました。もう一度試してください',
  limit: 'AIの上限に達しました',
};

interface RewritePanelProps {
  editor: LexicalEditor;
  collab: YCollabBinding;
  slug: string;
  open: OpenRewrite;
  whenSaved(): Promise<string | null>;
  onClose(): void;
}

export function RewritePanel(props: RewritePanelProps) {
  const { editor, collab, slug, open, whenSaved, onClose } = props;
  const { passage } = open;
  const panel = useRef<HTMLDivElement>(null);
  const [order, setOrder] = useState<RewriteOrder | null>(null);
  const { rewrite, error, ask } = useRewrite(slug, passage, whenSaved);
  const isUnchanged = useUnchanged(editor, passage);
  useHighlight(open.range);

  const isDone = rewrite?.status === 'done';
  const problem =
    error ??
    (rewrite?.problem && PROBLEMS[rewrite.problem]) ??
    (rewrite?.status === 'stopped' ? PROBLEMS.interrupted : null);
  const step = !order ? 'choosing' : problem ? 'failed' : isDone ? 'done' : 'writing';

  // 段が変わるたびに押せるものが入れ替わるので、キーボードの場所も移す。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 段が変わったときに動かす
  useEffect(() => {
    const element = panel.current;
    (element?.querySelector<HTMLElement>('button:not(:disabled)') ?? element)?.focus({
      preventScroll: true,
    });
    element?.scrollIntoView({ block: 'nearest' });
  }, [step]);

  // まだ何も頼んでいなければ、外を押すと閉じる。頼んだあとは、案をうっかり失わないように、閉じない。
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (step !== 'choosing') return;
    const outside = (event: Event) => {
      if (!panel.current?.contains(event.target as Node)) close.current();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [step]);

  const start = (next: RewriteOrder) => {
    setOrder(next);
    void ask(next);
  };
  const finish = () => {
    onClose();
    editor.focus();
  };
  /** 自分の編集として入れる。写した文字と同じ扱いにして、中のメンションから、新しい頼みが始まらないようにする。 */
  const apply = ($change: () => boolean) => {
    if (!editor.isEditable()) return;
    let isApplied = false;
    collab.binding.undoManager?.stopCapturing();
    editor.update(
      () => {
        isApplied = $change();
      },
      { discrete: true, tag: PASTE_TAG },
    );
    collab.binding.undoManager?.stopCapturing();
    if (isApplied) finish();
  };

  const text = rewrite?.text ?? '';
  const isSame = isDone && text.trim() === passage.markdown.trim();
  return (
    <div
      ref={panel}
      className="rewrite-panel"
      role="dialog"
      aria-label="AIで直す"
      tabIndex={-1}
      style={{ left: `clamp(0px, ${open.left}px, 100% - var(--rewrite-width))`, top: open.top + 6 }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) finish();
      }}
    >
      {step === 'choosing' &&
        (passage.markdown.length > REWRITE_TEXT_MAX ? (
          <p role="alert">
            選んだ文章が長すぎます。{REWRITE_TEXT_MAX.toLocaleString()}
            文字までに、分けて選んでください
          </p>
        ) : (
          <Choices onChoose={start} />
        ))}
      {step === 'writing' && (
        <>
          <p className="note" role="status">
            {text ? 'AIが書いています' : 'AIに頼んでいます'}
          </p>
          {text && <MarkdownView slug={slug} markdown={text} hasLinks={false} />}
          <div className="buttons">
            <button type="button" onClick={finish}>
              やめる
            </button>
          </div>
        </>
      )}
      {step === 'failed' && (
        <>
          <p role="alert">{problem}</p>
          <div className="buttons">
            <button type="button" onClick={() => order && void ask(order)}>
              もう一度
            </button>
            <button type="button" className="quiet" onClick={finish}>
              閉じる
            </button>
          </div>
        </>
      )}
      {step === 'done' && (
        <>
          <p className="note" role="status">
            {isSame
              ? '直すところは見つかりませんでした'
              : 'AIの変更案です。本文は、まだ変わっていません'}
          </p>
          {!isSame && <MarkdownView slug={slug} markdown={text} hasLinks={false} />}
          {!isSame && !isUnchanged && (
            <p role="alert">
              もとの文章が、頼んだあとに変わったので、置き換えられません。選び直すと、もう一度頼めます
            </p>
          )}
          <div className="buttons">
            {!isSame && (
              <>
                <button
                  type="button"
                  className="primary"
                  disabled={!isUnchanged}
                  onClick={() => apply(() => $replacePassage(passage, text))}
                >
                  置き換える
                </button>
                <button
                  type="button"
                  onClick={() => apply(() => $insertBelowPassage(passage, text))}
                >
                  下に入れる
                </button>
                <CopyButton text={text} />
              </>
            )}
            {isUnchanged && (
              <button type="button" onClick={() => setOrder(null)}>
                ほかの直し方
              </button>
            )}
            <button type="button" className="quiet" onClick={finish}>
              {isSame ? '閉じる' : 'やめる'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function Choices({ onChoose }: { onChoose(order: RewriteOrder): void }) {
  const [request, setRequest] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (request.trim()) onChoose({ action: 'custom', request: request.trim() });
  };
  return (
    <>
      <div className="orders">
        {ORDERS.map(({ label, order }) => (
          <button key={label} type="button" onClick={() => onChoose(order)}>
            {label}
          </button>
        ))}
      </div>
      <form onSubmit={submit}>
        <input
          aria-label="ほかの直し方を頼む"
          placeholder="ほかの頼み方（例：敬語にする）"
          autoComplete="off"
          maxLength={REWRITE_REQUEST_MAX}
          value={request}
          onChange={(event) => setRequest(event.currentTarget.value)}
        />
        <button type="submit" disabled={!request.trim()}>
          頼む
        </button>
      </form>
    </>
  );
}

function CopyButton({ text }: { text: string }) {
  const [isCopied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  return (
    <button type="button" onClick={() => void copy()}>
      {isCopied ? 'コピーしました' : 'コピー'}
    </button>
  );
}

const POLL_MS = 600;

/** 変更案を頼み、届くまで見に行く。使い終わった案は、サーバーからも消す。 */
function useRewrite(slug: string, passage: Passage, whenSaved: () => Promise<string | null>) {
  const [asked, setAsked] = useState<{ pageId: string; id: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 続けて頼んだときや、閉じたあとに、前の頼みの結果を使わないための番号。 */
  const latest = useRef(0);
  const found = useQuery({
    queryKey: ['projects', slug, 'rewrites', asked?.id],
    queryFn: () => api.getRewrite(slug, asked?.pageId ?? '', asked?.id ?? ''),
    enabled: asked !== null,
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: ({ state }) =>
      state.error || (state.data && !isActiveReply(state.data)) ? false : POLL_MS,
  });

  useEffect(() => {
    if (!asked) return;
    return () => void api.dropRewrite(slug, asked.pageId, asked.id).catch(() => {});
  }, [slug, asked]);
  useEffect(
    () => () => {
      latest.current++;
    },
    [],
  );

  async function ask(order: RewriteOrder): Promise<void> {
    const mine = ++latest.current;
    setAsked(null);
    setError(null);
    try {
      const pageId = await whenSaved();
      if (!pageId) throw new ApiError('offline', 'ページを保存できていないので、頼めませんでした');
      const { markdown: text, part } = passage;
      const { id } = await api.requestRewrite(slug, pageId, { order, text, isPart: part !== null });
      if (latest.current === mine) setAsked({ pageId, id });
      else await api.dropRewrite(slug, pageId, id);
    } catch (cause) {
      if (latest.current === mine) setError(messageOf(cause));
    }
  }
  const rewrite: Rewrite | null = asked ? (found.data ?? null) : null;
  return { rewrite, error: error ?? (asked && found.error && messageOf(found.error)), ask };
}

const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : '頼めませんでした。もう一度試してください';

/** 選んだところが、頼んだときのままか。ほかの人が直すこともある。 */
function useUnchanged(editor: LexicalEditor, passage: Passage): boolean {
  const [isUnchanged, setUnchanged] = useState(true);
  useEffect(() => {
    const check = () =>
      setUnchanged(editor.getEditorState().read(() => $isPassageUnchanged(passage)));
    check();
    return editor.registerUpdateListener(check);
  }, [editor, passage]);
  return isUnchanged;
}

const NAME = 'rewriting';

/** 直しているところに、色を付ける。本文にもHTMLにも、何も足さない。 */
function useHighlight(range: Range): void {
  useEffect(() => {
    if (typeof CSS === 'undefined' || !('highlights' in CSS)) return;
    CSS.highlights.set(NAME, new Highlight(range));
    return () => void CSS.highlights.delete(NAME);
  }, [range]);
}
