import type { FileLink, StartedImage, startImageSchema } from '@brainoid/drive-contract';
import {
  type Drive,
  FileExists,
  fileNotFound,
  findFiles,
  handOverFiles,
  type StoredFile as Stored,
} from '@brainoid/drive-core';
import type { ImageView, ProjectSummary } from '@brainoid/notes-contract';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { withAccess } from '../projects/access.ts';
import { notePath } from '../projects/paths.ts';
import { noteFiles, notes, projectMembers, projects, recordings } from '../schema.ts';

/**
 * ノートに入れた画像と、ファイルを使っているノート。
 *
 * ファイルそのものはdrive/coreが預かり、番号だけで話す。だれが見てよいかは、ここで確かめる。
 * 画像は、入れたプロジェクトの参加者なら、だれでも見られる。ノートから外しても、ごみ箱に入れるまでは残る。
 */

export async function startImage(
  db: Database,
  drive: Drive,
  project: ProjectSummary,
  userId: string,
  input: z.output<typeof startImageSchema>,
): Promise<StartedImage> {
  try {
    return await withAccess(db, project, userId, async (tx) => {
      const file = { ...input, projectId: project.id, userId, shelf: 'images' } as const;
      const { upload, small, thumb } = await drive.start(tx, file);
      return { upload, small, thumb };
    });
  } catch (error) {
    if (!(error instanceof FileExists)) throw error;
    throw new AppError('bad_request', 'この画像は、すでに追加の処理が始まっています');
  }
}

/** 送り終えた。ここから、ほかの人にも見える。projectは、ノートから入れたときだけ確かめる。 */
export async function finishImage(
  db: Database,
  drive: Drive,
  project: { id: string } | null,
  userId: string,
  fileId: string,
): Promise<void> {
  const [file] = await findFiles(db, [fileId]);
  const isHere = file && isImageOf(project ?? { id: file.projectId }, file);
  if (!isHere || file.userId !== userId) throw fileNotFound();
  if (await drive.finish(db, fileId)) return;
  throw new AppError('bad_request', '画像がまだ届いていません。もう一度試してください');
}

const isImageOf = (project: { id: string }, file: Stored) =>
  file.projectId === project.id && file.shelf === 'images';

/** 本文に出す画像。ほかのプロジェクトの画像は、番号を書いても見られない。 */
export async function viewImages(
  db: Database,
  drive: Drive,
  project: ProjectSummary,
  ids: readonly string[],
): Promise<ImageView[]> {
  const found = new Map((await findFiles(db, ids)).map((file) => [file.id, file]));
  return Promise.all(
    [...new Set(ids)].map(async (id): Promise<ImageView> => {
      const file = found.get(id);
      if (!file || !isImageOf(project, file)) return { id, state: 'missing' };
      if (file.trashedAt) return { id, state: 'trashed' };
      if (!file.uploadedAt) return { id, state: 'uploading' };
      return { id, state: 'ready', url: await drive.linkToSmall(file) };
    }),
  );
}

/** ファイルの使われ方。 */
export interface FileUse {
  links: FileLink[];
  /** 録音の長さ。画像ならnull。 */
  seconds: number | null;
}

/** 画像を見せているか、録音を入れてあるノート。 */
export async function findUses(
  db: Queryable,
  files: readonly Stored[],
): Promise<Map<string, FileUse>> {
  const uses = new Map<string, FileUse>();
  const ids = files.map(({ id }) => id);
  if (!ids.length) return uses;
  const place = { title: notes.title, projectId: notes.projectId, slug: projects.slug };
  const isHere = isNull(notes.deletedAt);
  const rows = [
    ...(await db
      .select({ ...place, fileId: noteFiles.fileId, seconds: sql<null>`null` })
      .from(noteFiles)
      .innerJoin(notes, and(eq(notes.id, noteFiles.noteId), isHere))
      .innerJoin(projects, eq(projects.id, notes.projectId))
      .where(inArray(noteFiles.fileId, ids))
      .orderBy(asc(notes.createdAt))),
    ...(await db
      .select({ ...place, fileId: recordings.fileId, seconds: recordings.seconds })
      .from(recordings)
      .leftJoin(notes, and(eq(notes.id, recordings.noteId), isHere))
      .leftJoin(projects, eq(projects.id, notes.projectId))
      .where(inArray(recordings.fileId, ids))),
  ];
  const homes = new Map(files.map(({ id, projectId }) => [id, projectId]));
  for (const { fileId, title, slug, projectId, seconds } of rows) {
    if (!fileId) continue;
    const use = uses.get(fileId) ?? { links: [], seconds };
    uses.set(fileId, use);
    // ほかのプロジェクトのノートに番号を書き写されていても、そのタイトルは見せない。
    if (title === null || slug === null || homes.get(fileId) !== projectId) continue;
    use.links.push({ title, path: notePath(slug, title) });
  }
  return uses;
}

/** 抜ける人が入れたファイルを、残る所有者の枠に移す。 */
export async function handOverProjectFiles(
  tx: Queryable,
  userId: string,
  projectIds: readonly string[],
): Promise<void> {
  for (const projectId of projectIds) {
    const [owner] = await tx
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.role, 'owner'),
          ne(projectMembers.userId, userId),
        ),
      )
      .orderBy(asc(projectMembers.joinedAt), asc(projectMembers.userId))
      .limit(1);
    await handOverFiles(tx, { projectId, from: userId, to: owner?.userId ?? null });
  }
}
