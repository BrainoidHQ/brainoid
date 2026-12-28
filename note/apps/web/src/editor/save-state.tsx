import { $readLines, type ConnectionStatus, formatMarkdown } from '@brainoid/document';
import type { YStatus } from '@lexical/y';
import type { LexicalEditor } from 'lexical';
import { useEffect, useState } from 'react';

interface SaveStateProps {
  editor: LexicalEditor | null;
  status: ConnectionStatus;
  schema: YStatus;
}

/** すぐに直ることは、知らせない。 */
const PATIENCE_MS = 2_500;

/** 保存がうまくいっている間は何も出さない。困ったときだけ、何が起きて、どうすればよいかを出す。 */
export function SaveState({ editor, status, schema }: SaveStateProps) {
  const mild = describe(status);
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setShown(mild), mild ? PATIENCE_MS : 0);
    return () => clearTimeout(timer);
  }, [mild]);

  const problem = describeProblem(status, schema);
  if (problem) {
    return (
      <div className="notice" role="alert">
        <span>{problem.message}</span>
        {problem.rescue && editor && <CopyAll editor={editor} />}
        <button type="button" onClick={() => location.reload()}>
          開き直す
        </button>
      </div>
    );
  }
  return (
    <p className="save-state" role="status">
      {mild && shown === mild ? shown : ''}
    </p>
  );
}

function describe({ state, unsaved }: ConnectionStatus): string | null {
  if (state === 'offline') {
    return unsaved
      ? 'つながっていません。書いた分はこの端末に残っていて、つながると保存されます'
      : 'つながっていません。このまま書き続けられます';
  }
  if (state === 'connecting') return '開いています';
  return unsaved ? '保存しています' : null;
}

function describeProblem(
  { state, unsaved }: ConnectionStatus,
  schema: YStatus,
): { message: string; rescue: boolean } | null {
  switch (state) {
    case 'gone':
      return {
        message: 'このページは、もう開けません。削除されたか、参加者から外れています',
        rescue: unsaved,
      };
    case 'signed-out':
      return { message: 'ログインの期限が切れました。もう一度ログインしてください', rescue: false };
    case 'rejected':
      return {
        message: '最後に書いた分を保存できませんでした。本文を写してから、開き直してください',
        rescue: true,
      };
  }
  if (schema.kind !== 'readonly') return null;
  const isNewer = ['schema-newer', 'layout-newer', 'requires-feature'].includes(schema.cause.code);
  return {
    message: isNewer
      ? 'Brainoid Noteが新しくなりました。続きを書くには、開き直してください'
      : 'このページを読み取れないので、書けないようにしています。開き直しても直らなければ、履歴から前の版に戻してください',
    rescue: false,
  };
}

function CopyAll({ editor }: { editor: LexicalEditor }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    const markdown = editor.getEditorState().read(() => formatMarkdown($readLines()));
    await navigator.clipboard.writeText(markdown);
    setCopied(true);
  }
  return (
    <button type="button" onClick={copy}>
      {copied ? '写しました' : '本文を写す'}
    </button>
  );
}
