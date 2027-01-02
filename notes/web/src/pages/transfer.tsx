import { holdWindow, inTurn } from '@brainoid/drive-web/sending.ts';
import { prepareImage, UnusableImage } from '@brainoid/drive-web/shrink.ts';
import { type DeletedNote, noteKey, type ProjectSummary } from '@brainoid/notes-contract';
import { ApiError, patiently } from '@brainoid/shared-web/api.ts';
import { formatDate, formatMegabytes } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ChangeEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api.ts';
import { canAddImages } from '../images/available.ts';
import { upload } from '../images/images.ts';
import { notePath } from '../links.ts';
import { saveFile } from '../parts/download.ts';
import {
  type ImportImage,
  type ImportNote,
  readImportFiles,
  splitIntoBatches,
} from './import-files.ts';

const IMPORTING = 'import';

/** 途中で容量が足りなくなると、画像のないノートが残る。取り込む前に確かめる。 */
async function requireRoom(images: readonly ImportImage[]) {
  if (!images.length) return;
  const { used, limit } = await api.getStorageUse();
  const needed = images.reduce((sum, { size }) => sum + size, 0);
  if (needed <= limit - used) return;
  const room = formatMegabytes(Math.max(0, limit - used));
  throw new ApiError(
    'storage_full',
    `画像を保存する容量が足りません。画像は合計${formatMegabytes(needed)}で、空き容量は${room}です`,
  );
}

/** ほかの道具からの取り込みと、すべてのノートの書き出し。 */
export function Transfer({ project }: { project: ProjectSummary }) {
  const queries = useQueryClient();
  const [notes, setNotes] = useState<ImportNote[]>([]);
  const [images, setImages] = useState<ImportImage[]>([]);
  const [done, setDone] = useState(0);
  const [sent, setSent] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useMutation({
    mutationFn: async () => {
      const total = { created: 0, skipped: [] as string[], tooLong: [] as string[] };
      setDone(0);
      await requireRoom(images);
      for (const batch of splitIntoBatches(notes)) {
        // 多くのノートを続けて取り込むと、ときどき待たされる。続きから、自分で送り直す。
        const result = await patiently(() => api.importNotes(project.slug, batch));
        total.created += result.created;
        total.skipped.push(...result.skipped);
        total.tooLong.push(...result.tooLong);
        setDone((count) => count + batch.length);
      }
      return total;
    },
    onSuccess: ({ skipped, tooLong }) => {
      setNotes([]);
      // 取り込まなかったノートの画像は、送らない。
      const left = new Set([...skipped, ...tooLong].map(noteKey));
      const needed = images.filter(({ titles }) =>
        titles.some((title) => !left.has(noteKey(title))),
      );
      if (needed.length) send.mutate(needed);
      else setImages([]);
    },
    // 途中で止まっても、入った分は残る。一覧は、どちらの場合も読み直す。
    onSettled: () => queries.invalidateQueries({ queryKey: ['projects', project.slug] }),
  });
  /** 取り込んだノートの画像を送る。送れなかったものは残し、もう一度送れるようにする。 */
  const send = useMutation({
    mutationFn: async (needed: ImportImage[]) => {
      const unusable: string[] = [];
      const failed = new Map<ImportImage, unknown>();
      setSent(0);
      holdWindow(IMPORTING, true);
      await Promise.all(
        needed.map((image) =>
          inTurn(async () => {
            let name = '';
            try {
              const file = await image.read();
              ({ name } = file);
              await upload(project.slug, image.id, await prepareImage(file), () => {});
            } catch (error) {
              if (error instanceof UnusableImage) unusable.push(name);
              else failed.set(image, error);
            }
            setSent((count) => count + 1);
          }),
        ),
      );
      setImages([...failed.keys()]);
      const [problem] = failed.values();
      return { sent: needed.length - unusable.length - failed.size, unusable, problem };
    },
    onSettled: () => {
      holdWindow(IMPORTING, false);
      return queries.invalidateQueries({ queryKey: ['files'] });
    },
  });
  const isBusy = load.isPending || send.isPending;
  const save = useMutation({
    mutationFn: async () => saveFile(await api.exportProject(project.slug), `${project.slug}.zip`),
  });

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.currentTarget.files ?? [])];
    event.currentTarget.value = '';
    load.reset();
    send.reset();
    const read = await readImportFiles(files);
    setNotes(read.notes);
    setImages(read.images);
    setProblem(read.problem);
  }

  return (
    <section>
      <h2>取り込みと書き出し</h2>
      <p>
        {'Brainoid Notesから書き出したzip、Cosense（Scrapbox）から書き出したJSON、Markdownのファイルを取り込めます。' +
          '同じタイトルのノートがすでにある場合、そのノートは変更されません。'}
        {canAddImages() &&
          'ノートで使っている画像も、zipに含まれているか、一緒に選択すれば取り込まれます。'}
      </p>
      <p>
        {`書き出すと、すべてのノートのMarkdown${canAddImages() ? 'とノートの画像' : ''}が1つのzipにまとまります。` +
          'AIやほかのツールで扱いやすい、Open Knowledge Format（OKF）形式です。' +
          '書いた人のユーザー名も含まれます。'}
      </p>
      <div className="transfer">
        <label className="button">
          ファイルを選択して取り込む
          <input
            type="file"
            multiple
            accept=".zip,.json,.md,.markdown,.txt,.png,.jpg,.jpeg,.gif,.webp,.avif"
            onChange={choose}
            disabled={isBusy}
          />
        </label>
        <button type="button" disabled={save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? '準備しています' : 'すべてのノートをMarkdownで書き出す'}
        </button>
      </div>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      {notes.length > 0 && (
        <div className="ready">
          <span role="status">
            {load.isPending
              ? `${notes.length}件のうち、${done}件まで取り込みました`
              : `${notes.length}件のノート${images.length ? `と、${images.length}枚の画像` : ''}を読み取りました`}
          </span>
          <button
            type="button"
            className="primary"
            disabled={load.isPending}
            onClick={() => load.mutate()}
          >
            {notes.length}件のノートを取り込む
          </button>
        </div>
      )}
      {load.data && (
        <p role="status">
          {load.data.created}件のノートを取り込みました。
          {load.data.skipped.length > 0 &&
            `${load.data.skipped.length}件は、同じタイトルのノートがあるため取り込みませんでした。`}
          {load.data.tooLong.length > 0 &&
            `長すぎて取り込めなかったノートがあります：${load.data.tooLong.join('、')}。内容を分けて、もう一度選択してください。`}
        </p>
      )}
      {send.isPending && (
        <p role="status">
          {send.variables.length}枚の画像のうち、{sent}
          枚を送信しました。完了するまで、この画面を開いたままにしてください。
        </p>
      )}
      {send.data && (
        <p role="status">
          {send.data.sent}枚の画像を追加しました。
          {send.data.unusable.length > 0 &&
            `このブラウザでは開けない画像がありました：${send.data.unusable.join('、')}。`}
        </p>
      )}
      {send.data && images.length > 0 && (
        <div className="ready">
          <span role="alert">{images.length}枚の画像を送信できませんでした</span>
          <button type="button" onClick={() => send.mutate(images)}>
            再送信
          </button>
        </div>
      )}
      <Notice error={load.error ?? save.error ?? send.data?.problem} />
    </section>
  );
}

export function DeletedNotes({ project }: { project: ProjectSummary }) {
  const deleted = useQuery({
    queryKey: ['projects', project.slug, 'deleted-notes'],
    queryFn: () => api.listDeletedNotes(project.slug),
    staleTime: 0,
  });
  if (!deleted.data?.length) return <Notice error={deleted.error} />;
  return (
    <section>
      <h2>削除したノート</h2>
      <ul className="lines">
        {deleted.data.map((note) => (
          <DeletedNoteLine key={note.id} slug={project.slug} note={note} />
        ))}
      </ul>
    </section>
  );
}

function DeletedNoteLine({ slug, note }: { slug: string; note: DeletedNote }) {
  const navigate = useNavigate();
  const queries = useQueryClient();
  const restore = useMutation({
    mutationFn: () => api.restoreNote(slug, note.id),
    onSuccess: async (restored) => {
      await queries.invalidateQueries({ queryKey: ['projects', slug] });
      navigate(notePath(slug, restored.title));
    },
  });
  return (
    <li>
      <div className="line">
        <span className="body">
          {note.title}
          <small>{formatDate(note.purgeAt)}に完全に削除されます</small>
        </span>
        <button type="button" disabled={restore.isPending} onClick={() => restore.mutate()}>
          元に戻す
        </button>
      </div>
      <Notice error={restore.error} />
    </li>
  );
}
