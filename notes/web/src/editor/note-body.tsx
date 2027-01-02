import {
  isTypeRelation,
  type Member,
  type NoteKind,
  type NoteSummary,
  noteKey,
} from '@brainoid/notes-contract';
import {
  type ConnectionStatus,
  type NoteConnection,
  noteLink,
  type Peer,
} from '@brainoid/notes-document';
import type { Me } from '@brainoid/shared-contract';
import { createYDoc, type YStatus } from '@lexical/y';
import { useQueryClient } from '@tanstack/react-query';
import type { LexicalEditor } from 'lexical';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api.ts';
import { canAddImages } from '../images/available.ts';
import { ImageProblems } from '../images/problems.tsx';
import { recordingsKey } from '../recordings/files.ts';
import { connectNote, createNoteFor } from '../sync/connect.ts';
import { openUnsentStore } from '../sync/unsent.ts';
import { AgentPanel, agentKey } from './agent.tsx';
import { Carets } from './carets.ts';
import { CodeTools } from './code-tools.tsx';
import { CommandMenu } from './command-menu.tsx';
import { DayField } from './day-field.tsx';
import { Facts, useTaken } from './facts.tsx';
import { FormatBar } from './format-bar.tsx';
import { ImageField } from './image-field.tsx';
import { insertImages } from './image-insertion.ts';
import { LineHint } from './line-hint.tsx';
import { LinkSuggestions, suggestionsKey } from './link-suggestions.tsx';
import { Mentions, useAgents } from './mentions.tsx';
import {
  createNoteEditor,
  type NoteEditor,
  type OpenLink,
  type OpenTyping,
} from './note-editor.ts';
import { type OpenReply, ReplyBar, ReplyPanel, useReplies } from './replies.tsx';
import { type OpenRewrite, RewritePanel, readOpenRewrite } from './rewrite-panel.tsx';
import { SaveState } from './save-state.tsx';
import { Suggestions } from './suggestions.tsx';
import { TableMenu } from './table-menu.tsx';
import { tidiedKey, useTidied } from './tidied.tsx';

/** 端末の画像を、本文のカーソルの場所に入れる。 */
export type InsertImages = (files: File[]) => void;

interface NoteBodyProps {
  me: Me;
  slug: string;
  title: string;
  kind: NoteKind;
  /** まだないノートならnull。書き始めたときに作られる。 */
  noteId: string | null;
  members: readonly Member[];
  /** AIやエージェントに頼めるか。 */
  canAsk: boolean;
  /** 「/」のメニューで「録音」を選んだ。録音を入れられなければ、メニューに出さない。 */
  onRecord: (() => void) | undefined;
  isOwner: boolean;
  autoFocus: boolean;
  /** まだないノートを、書き始めた。 */
  onStart(): void;
  onCreated(note: NoteSummary): void;
  onChanged(): void;
  /** つながりが変わったかもしれない。 */
  onSaved(): void;
  onPeers(peers: readonly Peer[]): void;
  /** 画像を入れられるようになったら、入れる関数を渡す。入れられなくなったらnull。 */
  onImagesReady(insert: InsertImages | null): void;
  /** 本文と同じ紙の上に置く、タイトル。 */
  children: ReactNode;
  /** 型とプロパティの欄の先頭に置く、種類のプルダウン。 */
  kindPicker: ReactNode;
}

/** ノートの本文。開いている間、この部品は作り直されない。 */
export function NoteBody(props: NoteBodyProps) {
  const root = useRef<HTMLDivElement>(null);
  const caretLayer = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const navigate = useRef(useNavigate());

  const opened = useRef<NoteEditor>(null);
  const [editor, setEditor] = useState<LexicalEditor | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>({ state: 'connecting', unsaved: false });
  const [schema, setSchema] = useState<YStatus>({ kind: 'pending' });
  const [link, setLink] = useState<OpenLink | null>(null);
  const [command, setCommand] = useState<OpenTyping | null>(null);
  const [mention, setMention] = useState<OpenTyping | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [imagePlace, setImagePlace] = useState<{ left: number; top: number } | null>(null);
  const [dayPlace, setDayPlace] = useState<{ left: number; top: number } | null>(null);
  const [repeated, setRepeated] = useState<string | null>(null);
  const [isAiUsed, setAiUsed] = useState(false);
  const [openReply, setOpenReply] = useState<OpenReply | null>(null);
  const [openRewrite, setOpenRewrite] = useState<OpenRewrite | null>(null);
  const agents = useAgents(props.slug);
  const latestAgents = useRef(agents);
  latestAgents.current = agents;
  const [taken, showTaken] = useTaken();
  const queries = useQueryClient();
  const connected = useRef<NoteConnection>(null);
  const insertInto = useRef<InsertImages>(() => {});
  insertInto.current = (files) => {
    const note = opened.current;
    if (note) insertImages(note.editor, note.collab, props.slug, files);
  };
  const whenSaved = async () => connected.current?.whenSaved() ?? null;
  const replies = useReplies({
    slug: props.slug,
    noteId: props.noteId,
    isUsed: isAiUsed,
    whenSaved,
  });
  const latestReplies = useRef(replies);
  latestReplies.current = replies;
  const refreshAi = useRef(() => {});
  refreshAi.current = () => {
    replies.refresh();
    void queries.invalidateQueries({ queryKey: agentKey(props.slug, props.noteId) });
    void queries.invalidateQueries({ queryKey: suggestionsKey(props.slug, props.noteId) });
    void queries.invalidateQueries({ queryKey: recordingsKey(props.slug, props.noteId) });
  };

  const refreshTidied = useRef(() => {});
  refreshTidied.current = () =>
    void queries.invalidateQueries({ queryKey: tidiedKey(props.slug, props.noteId) });

  useEffect(() => {
    if (!root.current || !caretLayer.current) return;
    const { me, slug, title, noteId, canAsk, autoFocus } = latest.current;
    const doc = createYDoc();
    let connection: NoteConnection | null = null;
    const note = createNoteEditor({
      root: root.current,
      doc,
      slug,
      username: () => latest.current.me.username,
      navigate: (path) => navigate.current(path),
      findExisting: (titles) => api.existingTitles(slug, titles, latest.current.noteId),
      canAsk,
      isAgent: (name) => latestAgents.current.some((one) => noteKey(one) === noteKey(name)),
      onAsk: (request) => void latestReplies.current.ask(request),
      onImages: canAddImages() ? (files) => insertInto.current(files) : undefined,
      onAiUsed: () => setAiUsed(true),
      onReply: (replyId, element) =>
        setOpenReply({ replyId, ...placeBelow(element, root.current) }),
      onStatus: setSchema,
      onCursor: (cursor) => connection?.setCursor(cursor),
      onLink: setLink,
      onCommand: setCommand,
      onMention: setMention,
      onFactTaken: showTaken,
      onRepeated: setRepeated,
    });
    const carets = new Carets(note.editor, note.collab, caretLayer.current);
    connection = connectNote({
      doc,
      note: noteId
        ? { id: noteId }
        : {
            create: async () => {
              latest.current.onStart();
              const created = await createNoteFor(slug, latest.current.title, latest.current.kind);
              if (created) latest.current.onCreated(created);
              return created?.id ?? null;
            },
          },
      store: openUnsentStore(me.id, noteId ? { slug, noteId } : { slug, title }),
      onReady() {
        note.collab.markSynced();
        if (autoFocus) note.editor.focus();
      },
      onStatus: setStatus,
      onPeers(peers) {
        carets.show(peers);
        latest.current.onPeers(peers);
      },
      onNoteChanged() {
        latest.current.onChanged();
        refreshTidied.current();
      },
      onRelatedChanged: () => latest.current.onSaved(),
      onRepliesChanged: () => refreshAi.current(),
    });
    connected.current = connection;
    // 離れたあとに保存し終えた分も、次に開いたノートの関連ノート欄に入れる。
    void connection.done.then(() => latest.current.onSaved());
    opened.current = note;
    setEditor(note.editor);
    if (canAddImages()) latest.current.onImagesReady((files) => insertInto.current(files));
    return () => {
      setEditor(null);
      latest.current.onImagesReady(null);
      opened.current = null;
      connected.current = null;
      connection?.leave();
      carets.dispose();
      note.dispose();
    };
  }, [showTaken]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 編集画面ができたときにも、アイコンを渡す
  useEffect(() => opened.current?.references.setMembers(props.members), [props.members, editor]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 編集画面ができたときにも、エージェントの名前を渡す
  useEffect(() => opened.current?.references.setAgents(agents), [agents, editor]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 編集画面ができたときにも、返事の状態を渡す
  useEffect(() => opened.current?.references.setReplies(replies.list), [replies.list, editor]);

  useEffect(keepDroppedFiles, []);

  const isStopped = ['gone', 'outdated', 'signed-out', 'rejected', 'too-large'].includes(
    status.state,
  );
  useEffect(() => {
    if (isStopped) editor?.setEditable(false);
  }, [editor, isStopped]);

  // Escapeで閉じた候補は、別のものを書き始めるまで出さない。
  const isTyping = link !== null || command !== null || mention !== null;
  useEffect(() => {
    if (!isTyping) setDismissed(false);
  }, [isTyping]);
  const close = useCallback(() => setDismissed(true), []);
  const startRewriting = useCallback(
    () => setOpenRewrite(editor && readOpenRewrite(editor)),
    [editor],
  );
  const facts = (editor && opened.current?.facts) ?? null;
  const tidied = useTidied(props.slug, props.kind === 'note' ? props.noteId : null);
  return (
    <>
      <SaveState editor={editor} status={status} schema={schema} />
      {repeated !== null && (
        <div className="notice calm" role="status">
          <span>2人が同時に移動したため、「{shorten(repeated)}」の行が2つになりました</span>
          <button type="button" onClick={() => opened.current?.repeats.removeOne()}>
            片方を削除
          </button>
          <button type="button" onClick={() => opened.current?.repeats.keepBoth()}>
            このままにする
          </button>
        </div>
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 画像を落とせる場所を、本文の外の余白まで広げるだけ */}
      <div
        className="sheet"
        onDrop={(event) => {
          // 本文の上に落としたものは、もう、その場所に入っている。
          const files = [...event.dataTransfer.files];
          if (event.isDefaultPrevented() || !files.length || !canAddImages()) return;
          event.preventDefault();
          insertInto.current(files);
        }}
      >
        {props.children}
        <Facts
          slug={props.slug}
          title={props.title}
          kind={props.kind}
          facts={facts}
          editor={editor}
          taken={taken}
          tidied={tidied}
        >
          {props.kindPicker}
        </Facts>
        <div className="paper">
          {/* biome-ignore lint/a11y/useSemanticElements: 書式とリンクを持つ本文は、textareaでは書けない */}
          <div
            ref={root}
            className="text"
            contentEditable={false}
            suppressContentEditableWarning
            role="textbox"
            tabIndex={0}
            aria-multiline="true"
            aria-label="本文"
          />
          <div ref={caretLayer} className="carets" aria-hidden="true" />
          {editor && <LineHint editor={editor} />}
          {editor && opened.current && <TableMenu editor={editor} collab={opened.current.collab} />}
          {editor && opened.current && <CodeTools editor={editor} collab={opened.current.collab} />}
          {editor && link && !dismissed && (
            <Suggestions
              editor={editor}
              slug={props.slug}
              link={link}
              members={props.members}
              onClose={close}
            />
          )}
          {editor && mention && !dismissed && (
            <Mentions
              editor={editor}
              slug={props.slug}
              mention={mention}
              members={props.members}
              canAsk={props.canAsk}
              onClose={close}
            />
          )}
          {editor && command && !dismissed && (
            <CommandMenu
              editor={editor}
              command={command}
              username={props.me.username}
              canAsk={props.canAsk}
              onRecord={props.onRecord}
              onImage={() => setImagePlace({ left: command.left, top: command.top })}
              onDay={() => setDayPlace({ left: command.left, top: command.top })}
              onClose={close}
            />
          )}
          {editor && imagePlace && (
            <ImageField
              editor={editor}
              {...imagePlace}
              onImages={canAddImages() ? insertInto.current : undefined}
              onClose={() => setImagePlace(null)}
            />
          )}
          {editor && dayPlace && (
            <DayField editor={editor} {...dayPlace} onClose={() => setDayPlace(null)} />
          )}
          {editor && opened.current && (
            <FormatBar
              editor={editor}
              collab={opened.current.collab}
              onRewrite={props.canAsk ? startRewriting : undefined}
            />
          )}
          {editor && opened.current && openRewrite && (
            <RewritePanel
              editor={editor}
              collab={opened.current.collab}
              slug={props.slug}
              open={openRewrite}
              whenSaved={whenSaved}
              onClose={() => setOpenRewrite(null)}
            />
          )}
          {openReply && (
            <ReplyPanel
              key={openReply.replyId}
              slug={props.slug}
              open={openReply}
              replies={replies}
              onClose={() => setOpenReply(null)}
            />
          )}
        </div>
      </div>
      {props.kind === 'agent' && props.canAsk && editor && facts && (
        <AgentPanel
          slug={props.slug}
          noteId={props.noteId}
          editor={editor}
          facts={facts}
          isOwner={props.isOwner}
          whenSaved={whenSaved}
        />
      )}
      {props.canAsk && props.noteId && facts && !isStopped && (
        <LinkSuggestions
          slug={props.slug}
          noteId={props.noteId}
          onAdd={({ relation, target }) =>
            facts.edit(() => {
              if (isTypeRelation(relation)) facts.setType(target);
              else facts.add(relation, [noteLink(target)]);
            })
          }
        />
      )}
      <ReplyBar replies={replies} />
      <ImageProblems />
    </>
  );
}

/** ファイルを、紙の外に落としても、画面がそのファイルに入れ替わらないようにする。 */
function keepDroppedFiles() {
  const keep = (event: DragEvent) => {
    if (!event.dataTransfer?.types.includes('Files') || event.defaultPrevented) return;
    event.preventDefault();
    const isOnPaper = event.target instanceof Element && event.target.closest('.sheet') !== null;
    event.dataTransfer.dropEffect = isOnPaper && canAddImages() ? 'copy' : 'none';
  };
  window.addEventListener('dragover', keep);
  window.addEventListener('drop', keep);
  return () => {
    window.removeEventListener('dragover', keep);
    window.removeEventListener('drop', keep);
  };
}

function placeBelow(element: HTMLElement, paper: HTMLElement | null) {
  const rect = element.getBoundingClientRect();
  const base = paper?.getBoundingClientRect() ?? rect;
  return { left: rect.left - base.left, top: rect.bottom - base.top + 4 };
}

const shorten = (text: string) =>
  [...text].length > 20 ? `${[...text].slice(0, 20).join('')}…` : text;
