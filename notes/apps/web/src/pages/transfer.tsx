import type { DeletedNote, ProjectSummary } from '@brainoid/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ChangeEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, isBriefWait } from '../api.ts';
import { notePath } from '../links.ts';
import { saveFile } from '../parts/download.ts';
import { formatDate } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';
import { type ImportNote, readImportFiles, splitIntoBatches } from './import-files.ts';

/** 多くのノートを続けて取り込むと、ときどき待たされる。続きから、自分で送り直す。 */
const WAIT_MAX_MS = 60_000;
const WAIT_TIMES = 20;

async function importBatch(slug: string, batch: ImportNote[]) {
  for (let times = 0; ; times++) {
    try {
      return await api.importNotes(slug, batch);
    } catch (error) {
      if (times >= WAIT_TIMES || !isBriefWait(error, WAIT_MAX_MS)) throw error;
      const wait = Math.max(error.retryAfterMs, 1_000);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/** ほかの道具からの取り込みと、すべてのノートの書き出し。 */
export function Transfer({ project }: { project: ProjectSummary }) {
  const queries = useQueryClient();
  const [notes, setNotes] = useState<ImportNote[]>([]);
  const [done, setDone] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useMutation({
    mutationFn: async () => {
      const total = { created: 0, skipped: [] as string[], tooLong: [] as string[] };
      setDone(0);
      for (const batch of splitIntoBatches(notes)) {
        const result = await importBatch(project.slug, batch);
        total.created += result.created;
        total.skipped.push(...result.skipped);
        total.tooLong.push(...result.tooLong);
        setDone((count) => count + batch.length);
      }
      return total;
    },
    onSuccess: () => setNotes([]),
    // 途中で止まっても、入った分は残る。一覧は、どちらの場合も読み直す。
    onSettled: () => queries.invalidateQueries({ queryKey: ['projects', project.slug] }),
  });
  const save = useMutation({
    mutationFn: async () => saveFile(await api.exportProject(project.slug), `${project.slug}.zip`),
  });

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.currentTarget.files ?? [])];
    event.currentTarget.value = '';
    load.reset();
    const read = await readImportFiles(files);
    setNotes(read.notes);
    setProblem(read.problem);
  }

  return (
    <section>
      <h2>取り込みと書き出し</h2>
      <p>
        {'Cosense（Scrapbox）が書き出したJSONと、Markdownのファイルを取り込めます。' +
          '同じタイトルのノートがあれば、そのノートは変えません。'}
      </p>
      <p>
        {'書き出すと、すべてのノートのMarkdownが、1つのzipになります。' +
          'AIやほかの道具に渡しやすい、Open Knowledge Format（OKF）の形です。' +
          '書いた人のユーザー名も入ります。'}
      </p>
      <div className="transfer">
        <label className="button">
          ファイルを選んで取り込む
          <input
            type="file"
            multiple
            accept=".json,.md,.markdown,.txt"
            onChange={choose}
            disabled={load.isPending}
          />
        </label>
        <button type="button" disabled={save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? '用意しています' : 'すべてのノートをMarkdownで書き出す'}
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
              : `${notes.length}件のノートを読み取りました`}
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
            `${load.data.skipped.length}件は、同じタイトルのノートがあるので、そのままにしました。`}
          {load.data.tooLong.length > 0 &&
            `長すぎて取り込めなかったノートがあります：${load.data.tooLong.join('、')}。分けてから、もう一度選んでください。`}
        </p>
      )}
      <Notice error={load.error ?? save.error} />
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
          <small>{formatDate(note.purgeAt)}に完全に消えます</small>
        </span>
        <button type="button" disabled={restore.isPending} onClick={() => restore.mutate()}>
          元に戻す
        </button>
      </div>
      <Notice error={restore.error} />
    </li>
  );
}
