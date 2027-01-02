import { $readLines, type ConnectionStatus, formatMarkdown } from '@brainoid/notes-document';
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
const OUTDATED = 'Brainoid Notesが更新されました。続きを書くには、ページを再読み込みしてください';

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
          再読み込み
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
      ? 'オフラインです。変更はこの端末に保存され、オンラインに戻ると同期されます'
      : 'オフラインです。このまま書き続けられます';
  }
  if (state === 'limited') {
    return unsaved
      ? '短時間に多くの内容を書いたため、保存を待っています。変更はこの端末に残り、しばらくすると保存されます'
      : '短時間に多くの操作があったため、しばらく待ってから再接続します。このまま書き続けられます';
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
        message:
          'このノートは開けなくなりました。ノートが削除されたか、あなたがプロジェクトから外れています',
        rescue: unsaved,
      };
    case 'outdated':
      return { message: OUTDATED, rescue: unsaved };
    case 'signed-out':
      return {
        message: 'ログインの有効期限が切れました。もう一度ログインしてください',
        rescue: false,
      };
    case 'rejected':
      return {
        message:
          '最後に書いた内容を保存できませんでした。本文をコピーしてから、ページを再読み込みしてください',
        rescue: true,
      };
    case 'too-large':
      return {
        message:
          'ノートが長くなりすぎたため、最後に書いた内容を保存できませんでした。本文をコピーしてからページを再読み込みし、続きは新しいノートに書いてください',
        rescue: true,
      };
  }
  if (schema.kind !== 'readonly') return null;
  const isNewer = ['schema-newer', 'layout-newer', 'requires-feature'].includes(schema.cause.code);
  return {
    message: isNewer
      ? OUTDATED
      : 'このノートを読み取れないため、編集できないようにしています。再読み込みしても直らない場合は、履歴から以前の版に戻してください',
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
      {copied ? 'コピーしました' : '本文をコピー'}
    </button>
  );
}
