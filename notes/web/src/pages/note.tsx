import { chooseImages } from '@brainoid/drive-web/sending.ts';
import {
  type Member,
  type NoteKind,
  type NoteSummary,
  noteKey,
  noteTitleSchema,
  type ProjectSummary,
} from '@brainoid/notes-contract';
import { fileUrl, linkStored, noteFileName, type Peer } from '@brainoid/notes-document';
import { useMe } from '@brainoid/shared-web/members.tsx';
import { Confirm } from '@brainoid/shared-web/parts/confirm.tsx';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { openDriveUrl } from '@brainoid/shared-web/urls.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { canAsk, canRecord, keepsRecordings } from '../ai.ts';
import { api } from '../api.ts';
import { KindPicker } from '../editor/kind-picker.tsx';
import { type InsertImages, NoteBody } from '../editor/note-body.tsx';
import { connectionsKey, historyPath, notePath, projectPath, WANTS_NEW } from '../links.ts';
import { Avatar } from '../parts/avatar.tsx';
import { saveFile } from '../parts/download.ts';
import { Menu } from '../parts/menu.tsx';
import { TitleField } from '../parts/title-field.tsx';
import { RecordingDialog } from '../recordings/dialog.tsx';
import { Recordings } from '../recordings/recordings.tsx';
import { InProject } from './in-project.tsx';
import { Provisional } from './provisional.tsx';
import { PublicationDialog, PublicMark } from './publication.tsx';
import { Below } from './tasks.tsx';

export const noteQuery = (slug: string, title: string) => [
  'projects',
  slug,
  'note',
  noteKey(title),
];

export function NoteRoute() {
  return <InProject>{(project) => <NoteAt project={project} />}</InProject>;
}

/** URLのタイトルから、ノートを探す。 */
function NoteAt({ project }: { project: ProjectSummary }) {
  const { slug } = project;
  const { title: asked = '' } = useParams();
  const valid = noteTitleSchema.safeParse(asked);
  const title = valid.data ?? '';
  const navigate = useNavigate();
  const location = useLocation();
  const queries = useQueryClient();
  const note = useQuery({
    queryKey: noteQuery(slug, title),
    queryFn: () => api.findNote(slug, title),
    enabled: valid.success,
    staleTime: 0,
    // まだないノートを開いて待っている間に、ほかの人が書き始めたら、それを見せる。
    refetchInterval: ({ state }) => (state.data === null ? 5_000 : false),
  });
  // 新しいノートとしてタイトルを書いたときは、そのタイトルのノートがほしい。改名した別のノートではない。
  const wantsNew = location.state === WANTS_NEW;
  const isOldName = note.data && noteKey(note.data.title) !== noteKey(title);
  const current = isOldName && wantsNew ? null : note.data;
  // 「まだない」という古い答えで開くと、その後に書かれた本文が見えない。改名する前の答えで開くと、
  // そのタイトルのノートのつもりで、改名した別のノートに書いてしまう。どちらも、確かめ直すまで待つ。
  const isKnown = (current && !wantsNew) || (current !== undefined && note.isFetchedAfterMount);
  const opened = useOpened(isKnown ? current : undefined, title);

  function show(next: NoteSummary) {
    queries.setQueryData(noteQuery(slug, next.title), next);
    // 同じタイトルなら動かさない。一覧のまとめ方が、URLに残っているため。
    if (next.title !== asked) navigate(notePath(slug, next.title), { replace: true });
  }
  // 前のタイトルや、大文字と小文字の違うURLで開いたら、今のタイトルのURLに直す。
  // biome-ignore lint/correctness/useExhaustiveDependencies: showは、中で使う値がslugで決まる
  useEffect(() => {
    if (current && current.title !== asked) show(current);
  }, [current, asked, slug]);

  if (!valid.success) return <Navigate to={projectPath(slug)} replace />;
  if (note.error && !opened) return <Notice error={note.error} onRetry={() => note.refetch()} />;
  if (!opened) return null;
  return (
    <OpenedNote
      key={opened.key}
      project={project}
      note={current ?? null}
      title={current?.title ?? opened.title}
      onRenamed={show}
      onRetitle={(next) => {
        opened.addTitle(next);
        navigate(notePath(slug, next), { replace: true });
      }}
      onStart={opened.start}
      onCreated={(created) => queries.setQueryData(noteQuery(slug, title), created)}
    />
  );
}

interface Opened {
  key: number;
  id: string | null;
  /** まだないノートを、書き始めた。次に見つかる同じ名前のノートは、自分が書いているもの。 */
  isStarted: boolean;
  /** 開いている間に名乗ったタイトル。最後が今のもの。 */
  titles: readonly string[];
}
let nextKey = 0;

/**
 * いま開いているノート。タイトルが変わっても、まだないノートを書き始めて本物になっても、
 * 同じノートである限り同じkeyを返す。書いている途中で、編集画面を作り直さないため。
 */
function useOpened(note: NoteSummary | null | undefined, title: string) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const isNamed = opened?.titles.includes(title) ?? false;

  let current = opened;
  if (note && opened && isNamed && opened.isStarted && opened.id === null) {
    current = { ...opened, id: note.id };
  } else if (note && opened?.id === note.id) {
    if (!isNamed) current = { ...opened, titles: [...opened.titles, title] };
  } else if (note === undefined) {
    if (!isNamed) current = null;
  } else if (note || !isNamed) {
    current = { key: nextKey++, id: note?.id ?? null, isStarted: false, titles: [title] };
  }
  if (current !== opened) setOpened(current);

  return (
    current && {
      key: current.key,
      title: current.titles.at(-1) ?? title,
      addTitle: (next: string) => setOpened({ ...current, titles: [...current.titles, next] }),
      start: () => setOpened({ ...current, isStarted: true }),
    }
  );
}

interface OpenedNoteProps {
  project: ProjectSummary;
  note: NoteSummary | null;
  title: string;
  onRenamed(note: NoteSummary): void;
  /** まだないノートのタイトルを変える。 */
  onRetitle(title: string): void;
  onStart(): void;
  onCreated(note: NoteSummary): void;
}

const NO_MEMBERS: Member[] = [];

function OpenedNote({
  project,
  note,
  title,
  onRenamed,
  onRetitle,
  onStart,
  onCreated,
}: OpenedNoteProps) {
  const me = useMe();
  const { slug } = project;
  const queries = useQueryClient();
  const [peers, setPeers] = useState<readonly Peer[]>([]);
  const members = useQuery({
    queryKey: ['projects', slug, 'members'],
    queryFn: () => api.listMembers(slug),
  });
  const rename = useMutation({
    mutationFn: async (next: string) => note && api.renameNote(slug, note.id, next),
    onSuccess: (renamed, next) => {
      if (renamed) showLatest(renamed);
      else if (isOpen.current) onRetitle(next);
    },
  });
  // 返事を待つ間に、ほかのノートへ移っていることがある。そこから連れ戻さない。
  const isOpen = useRef(false);
  useLayoutEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  function showLatest(latest: NoteSummary) {
    if (isOpen.current) onRenamed(latest);
  }

  const setImagesReady = useCallback(
    (insert: InsertImages | null) => setInsertImages(() => insert),
    [],
  );
  // まだないノートで選んだ種類。書き始めたときに、この種類で作る。
  const [draftKind, setDraftKind] = useState<NoteKind>('note');
  const changeKind = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: NoteKind }) => api.changeKind(slug, id, kind),
    onSuccess: (changed) => {
      showLatest(changed);
      return queries.invalidateQueries({ queryKey: connectionsKey(slug) });
    },
  });
  const [isRecording, setRecording] = useState(false);
  const [insertImages, setInsertImages] = useState<InsertImages | null>(null);
  const kind = changeKind.isPending ? changeKind.variables.kind : (note?.kind ?? draftKind);

  function create(created: NoteSummary) {
    onCreated(created);
    // 作っている間に選び直したか、ほかの人が同時に作っていた。
    if (draftKind !== 'note' && created.kind === 'note') {
      changeKind.mutate({ id: created.id, kind: draftKind });
    }
  }

  const startRecording =
    canRecord(project) && kind === 'note' ? () => setRecording(true) : undefined;
  /** まだ何も書いていないノートに、録音を入れる。 */
  async function makeNote() {
    const made = await api.createNote(slug, title, 'note');
    onStart();
    create(made);
    return made;
  }

  async function refresh() {
    if (note) showLatest(await api.getNote(slug, note.id));
  }

  return (
    <>
      <title>{`${title} | ${project.name}`}</title>
      <nav className="bar">
        <Link to={projectPath(slug)}>{project.name}</Link>
        <Peers peers={peers.filter((peer) => peer.user.id !== me.id)} />
        {note && (
          <>
            <PublicMark project={project} note={note} onChanged={showLatest} />
            <NoteMenu
              project={project}
              note={note}
              onRecord={startRecording}
              onImages={insertImages}
              onChanged={showLatest}
            />
          </>
        )}
      </nav>
      {note && <Provisional slug={slug} note={note} onKept={showLatest} />}
      {note && keepsRecordings() && (
        <Recordings
          slug={slug}
          noteId={note.id}
          members={members.data ?? NO_MEMBERS}
          onChooseAgain={startRecording}
        />
      )}
      {isRecording && (
        <RecordingDialog
          slug={slug}
          findNote={async () => note ?? (await makeNote())}
          onStarted={() => {}}
          onClose={() => setRecording(false)}
        />
      )}
      <NoteBody
        me={me}
        slug={slug}
        title={title}
        kind={kind}
        noteId={note?.id ?? null}
        members={members.data ?? NO_MEMBERS}
        canAsk={canAsk(project)}
        onRecord={startRecording}
        isOwner={project.role === 'owner'}
        autoFocus={note === null}
        onStart={onStart}
        onCreated={create}
        onChanged={() => void refresh().catch(() => {})}
        onSaved={() => void queries.invalidateQueries({ queryKey: connectionsKey(slug) })}
        onPeers={setPeers}
        onImagesReady={setImagesReady}
        kindPicker={
          <KindPicker
            kind={kind}
            isPending={changeKind.isPending}
            onChange={(next) => {
              if (note) changeKind.mutate({ id: note.id, kind: next });
              else setDraftKind(next);
            }}
          />
        }
      >
        <Title title={title} onCommit={(next) => rename.mutate(next)} />
        <Notice error={rename.error ?? changeKind.error} />
      </NoteBody>
      <Below slug={slug} title={title} noteId={note?.id ?? null} />
    </>
  );
}

/** いま同じノートを開いている人。 */
function Peers({ peers }: { peers: readonly Peer[] }) {
  const people = new Map(peers.map(({ user }) => [user.id, user]));
  return (
    <ul className="peers" aria-label="閲覧中の人">
      {[...people.values()].map((user) => (
        <li key={user.id} title={user.name}>
          <Avatar name={user.name} photoUrl={user.photoUrl} />
          <span className="unseen">{user.name}</span>
        </li>
      ))}
    </ul>
  );
}

function Title({ title, onCommit }: { title: string; onCommit(title: string): void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(title);
  const [problem, setProblem] = useState<string | null>(null);
  const [shown, setShown] = useState(title);
  if (shown !== title) {
    setShown(title);
    setDraft(title);
  }

  function commit() {
    const next = noteTitleSchema.safeParse(draft);
    if (!draft.trim()) setDraft(title);
    else if (!next.success) setProblem(next.error.issues[0]?.message ?? null);
    else if (next.data !== title) onCommit(next.data);
    else setDraft(title);
  }

  return (
    <TitleField
      field={field}
      draft={draft}
      problem={problem}
      onDraft={(next) => {
        setDraft(next);
        setProblem(null);
      }}
      onNext={() => document.querySelector<HTMLElement>('.text')?.focus()}
      onBlur={commit}
      onCancel={() => setDraft(title)}
    />
  );
}

interface NoteMenuProps {
  project: ProjectSummary;
  note: NoteSummary;
  /** 録音を入れられなければundefined。 */
  onRecord: (() => void) | undefined;
  /** 画像を入れられなければnull。 */
  onImages: InsertImages | null;
  onChanged(note: NoteSummary): void;
}

function NoteMenu({ project, note, onRecord, onImages, onChanged }: NoteMenuProps) {
  const { slug } = project;
  const navigate = useNavigate();
  const queries = useQueryClient();
  const [asking, setAsking] = useState<'delete' | 'publish' | null>(null);
  const close = () => setAsking(null);
  const save = useMutation({
    mutationFn: async () => {
      // ほかの道具で開いても、画像の場所をたどれるようにする。
      const markdown = linkStored(await api.getMarkdown(slug, note.id), (id) =>
        openDriveUrl(fileUrl(id)),
      );
      saveFile(new Blob([markdown], { type: 'text/markdown' }), noteFileName(note.title));
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteNote(slug, note.id),
    onSuccess: async () => {
      navigate(projectPath(slug));
      queries.removeQueries({ queryKey: noteQuery(slug, note.title) });
      await queries.invalidateQueries({ queryKey: ['projects', slug] });
    },
  });
  return (
    <>
      <Menu label="ノートの操作">
        {onImages && (
          <button type="button" onClick={() => chooseImages(onImages)}>
            画像を追加
          </button>
        )}
        {onRecord && (
          <button type="button" onClick={onRecord}>
            録音から議事録を作成
          </button>
        )}
        <button type="button" onClick={() => navigate(historyPath(slug, note.id))}>
          履歴
        </button>
        <button type="button" onClick={() => save.mutate()}>
          Markdownで保存
        </button>
        {project.role === 'owner' && (
          <button type="button" onClick={() => setAsking('publish')}>
            一般公開
          </button>
        )}
        <button type="button" className="danger" onClick={() => setAsking('delete')}>
          削除
        </button>
      </Menu>
      <Notice error={save.error} />
      {asking === 'publish' && (
        <PublicationDialog project={project} note={note} onChanged={onChanged} onClose={close} />
      )}
      {asking === 'delete' && (
        <Confirm
          title={`「${note.title}」を削除しますか？`}
          action="削除"
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate()}
          onClose={close}
        >
          30日以内であれば、プロジェクトの設定から元に戻せます。
        </Confirm>
      )}
    </>
  );
}
