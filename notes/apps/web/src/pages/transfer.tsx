import type { DeletedPage, ProjectSummary } from '@brainoid/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ChangeEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, isBriefWait } from '../api.ts';
import { pagePath } from '../links.ts';
import { saveFile } from '../parts/download.ts';
import { formatDate } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';
import { type ImportPage, readImportFiles, splitIntoBatches } from './import-files.ts';

/** 多くのページを続けて取り込むと、ときどき待たされる。続きから、自分で送り直す。 */
const WAIT_MAX_MS = 60_000;
const WAIT_TIMES = 20;

async function importBatch(slug: string, batch: ImportPage[]) {
  for (let times = 0; ; times++) {
    try {
      return await api.importPages(slug, batch);
    } catch (error) {
      if (times >= WAIT_TIMES || !isBriefWait(error, WAIT_MAX_MS)) throw error;
      const wait = Math.max(error.retryAfterMs, 1_000);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/** ほかの道具からの取り込みと、全ページの書き出し。 */
export function Transfer({ project }: { project: ProjectSummary }) {
  const queries = useQueryClient();
  const [pages, setPages] = useState<ImportPage[]>([]);
  const [done, setDone] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useMutation({
    mutationFn: async () => {
      const total = { created: 0, skipped: [] as string[], tooLong: [] as string[] };
      setDone(0);
      for (const batch of splitIntoBatches(pages)) {
        const result = await importBatch(project.slug, batch);
        total.created += result.created;
        total.skipped.push(...result.skipped);
        total.tooLong.push(...result.tooLong);
        setDone((count) => count + batch.length);
      }
      return total;
    },
    onSuccess: () => setPages([]),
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
    setPages(read.pages);
    setProblem(read.problem);
  }

  return (
    <section>
      <h2>取り込みと書き出し</h2>
      <p>
        {'Cosense（Scrapbox）が書き出したJSONと、Markdownのファイルを取り込めます。' +
          '同じタイトルのページがあれば、そのページは変えません。'}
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
          {save.isPending ? '用意しています' : '全ページをMarkdownで書き出す'}
        </button>
      </div>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      {pages.length > 0 && (
        <div className="ready">
          <span role="status">
            {load.isPending
              ? `${pages.length}ページのうち、${done}ページまで取り込みました`
              : `${pages.length}ページを読み取りました`}
          </span>
          <button
            type="button"
            className="primary"
            disabled={load.isPending}
            onClick={() => load.mutate()}
          >
            {pages.length}ページを取り込む
          </button>
        </div>
      )}
      {load.data && (
        <p role="status">
          {load.data.created}ページを取り込みました。
          {load.data.skipped.length > 0 &&
            `${load.data.skipped.length}ページは、同じタイトルのページがあるので、そのままにしました。`}
          {load.data.tooLong.length > 0 &&
            `長すぎて取り込めなかったページがあります：${load.data.tooLong.join('、')}。分けてから、もう一度選んでください。`}
        </p>
      )}
      <Notice error={load.error ?? save.error} />
    </section>
  );
}

export function DeletedPages({ project }: { project: ProjectSummary }) {
  const deleted = useQuery({
    queryKey: ['projects', project.slug, 'deleted-pages'],
    queryFn: () => api.listDeletedPages(project.slug),
    staleTime: 0,
  });
  if (!deleted.data?.length) return <Notice error={deleted.error} />;
  return (
    <section>
      <h2>削除したページ</h2>
      <ul className="lines">
        {deleted.data.map((page) => (
          <DeletedPageLine key={page.id} slug={project.slug} page={page} />
        ))}
      </ul>
    </section>
  );
}

function DeletedPageLine({ slug, page }: { slug: string; page: DeletedPage }) {
  const navigate = useNavigate();
  const queries = useQueryClient();
  const restore = useMutation({
    mutationFn: () => api.restorePage(slug, page.id),
    onSuccess: async (restored) => {
      await queries.invalidateQueries({ queryKey: ['projects', slug] });
      navigate(pagePath(slug, restored.title));
    },
  });
  return (
    <li>
      <div className="line">
        <span className="body">
          {page.title}
          <small>{formatDate(page.purgeAt)}に完全に消えます</small>
        </span>
        <button type="button" disabled={restore.isPending} onClick={() => restore.mutate()}>
          元に戻す
        </button>
      </div>
      <Notice error={restore.error} />
    </li>
  );
}
