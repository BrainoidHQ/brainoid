import type {
  ImageView,
  ProjectSummary,
  StartedImage,
  StartImage,
  StorageUse,
  StoredFile,
  StoredFileDetail,
  StoredFileList,
} from '@brainoid/contract';
import {
  type Drive,
  FileExists,
  findFiles,
  handOverFiles,
  listFilesOf,
  removeTrashOf,
  restoreFile,
  type StoredFile as Stored,
  TRASH_DAYS,
  trashFile,
  usedBy,
} from '@brainoid/drive';
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import { noteFiles, notes, projectMembers, projects, recordings } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { holdAccess, withAccess } from '../projects/access.ts';
import { getProject } from '../projects/projects.ts';

/**
 * ノートに入れた画像と、1人の容量の枠。
 *
 * ファイルそのものはpackages/driveが預かり、番号だけで話す。だれが見てよいかは、ここで確かめる。
 * 画像は、入れたプロジェクトの参加者なら、だれでも見られる。ノートから外しても、ごみ箱に入れるまでは残る。
 */

const DAY = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 60;

const notFound = () =>
  new AppError(
    'not_found',
    'ファイルが見つかりません。消されたか、見られないプロジェクトのものです',
  );

export const reportUnerased = (err: unknown, fileId: string) =>
  log.error({ err, fileId }, 'ファイルの中身を消せませんでした。あとで、もう一度消します');

// ---- 入れる ----

export async function startImage(
  db: Database,
  drive: Drive,
  project: ProjectSummary,
  userId: string,
  input: StartImage,
): Promise<StartedImage> {
  try {
    return await withAccess(db, project, userId, async (tx) => {
      const file = { ...input, projectId: project.id, userId, shelf: 'images' } as const;
      const { upload, small } = await drive.start(tx, file);
      return { upload, small };
    });
  } catch (error) {
    if (!(error instanceof FileExists)) throw error;
    throw new AppError('bad_request', 'この画像は、もう入れ始めています');
  }
}

/** 送り終えた。ここから、ほかの人にも見える。 */
export async function finishImage(
  db: Database,
  drive: Drive,
  project: ProjectSummary,
  userId: string,
  fileId: string,
): Promise<void> {
  const [file] = await findFiles(db, [fileId]);
  if (!file || !isImageOf(project, file) || file.userId !== userId) throw notFound();
  if (await drive.finish(db, fileId)) return;
  throw new AppError('bad_request', '画像が、まだ届いていません。もう一度試してください');
}

const isImageOf = (project: { id: string }, file: Stored) =>
  file.projectId === project.id && file.shelf === 'images';

// ---- 見る ----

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

interface Opened {
  file: Stored;
  project: ProjectSummary | null;
  mayTrash: boolean;
}

/** ファイルを見られる人かを確かめる。自分の枠を使っているものは、プロジェクトを削除したあとでも片付けられる。 */
async function openFile(db: Queryable, userId: string, fileId: string): Promise<Opened> {
  const [file] = await findFiles(db, [fileId]);
  if (!file?.uploadedAt) throw notFound();
  const [place] = await db
    .select({ slug: projects.slug, deletedAt: projects.deletedAt })
    .from(projects)
    .where(eq(projects.id, file.projectId));
  const isOwn = file.userId === userId;
  if (!place || (place.deletedAt && !isOwn)) throw notFound();
  const project = place.deletedAt ? null : await getProject(db, userId, place.slug);
  const mayTrash = file.shelf === 'images' && (isOwn || project?.role === 'owner');
  return { file, project, mayTrash };
}

export async function getFile(
  db: Database,
  drive: Drive,
  userId: string,
  fileId: string,
): Promise<StoredFileDetail> {
  const { file, project, mayTrash } = await openFile(db, userId, fileId);
  const [url, downloadUrl] = await Promise.all([
    drive.linkTo(db, fileId),
    drive.downloadLinkTo(db, fileId),
  ]);
  if (!url || !downloadUrl) throw notFound();
  const used = await findUses(db, [file]);
  return {
    ...(await toStoredFile(drive, file, project, used.get(fileId) ?? [])),
    mayTrash,
    type: file.type,
    url,
    downloadUrl,
  };
}

/** 自分の枠を使っているファイル。 */
export async function listOwnFiles(
  db: Database,
  drive: Drive,
  userId: string,
  isTrashed: boolean,
  cursor: string | undefined,
): Promise<StoredFileList> {
  const after = readCursor(cursor);
  const rows = await listFilesOf(db, { userId, isTrashed, after, limit: PAGE_SIZE + 1 });
  const listed = rows.slice(0, PAGE_SIZE);
  const last = listed.at(-1);
  const places = new Map(
    (listed.length
      ? await db
          .select({ id: projects.id, slug: projects.slug, name: projects.name })
          .from(projects)
          .where(
            and(
              inArray(projects.id, [...new Set(listed.map((file) => file.projectId))]),
              isNull(projects.deletedAt),
            ),
          )
      : []
    ).map((project) => [project.id, project]),
  );
  const used = await findUses(db, listed);
  return {
    files: await Promise.all(
      listed.map((file) =>
        toStoredFile(drive, file, places.get(file.projectId) ?? null, used.get(file.id) ?? []),
      ),
    ),
    next:
      last && rows.length > PAGE_SIZE
        ? `${(isTrashed ? last.trashedAt : last.createdAt)?.toISOString()}_${last.id}`
        : null,
  };
}

function readCursor(cursor: string | undefined): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [time = '', id = ''] = cursor.split('_');
  const at = new Date(time);
  if (Number.isNaN(at.getTime()) || !/^[0-9a-f-]{36}$/.test(id)) {
    throw new AppError('bad_request', '一覧の続きを読めません。画面を読み込み直してください');
  }
  return { at, id };
}

async function toStoredFile(
  drive: Drive,
  file: Stored,
  project: { slug: string; name: string } | null,
  used: string[],
): Promise<StoredFile> {
  const { id, name, trashedAt } = file;
  const isImage = file.shelf === 'images';
  return {
    id,
    kind: isImage ? 'image' : 'recording',
    name,
    size: file.size + (file.smallSize ?? 0),
    createdAt: file.createdAt.toISOString(),
    project: project && { slug: project.slug, name: project.name },
    notes: used,
    purgeAt: trashedAt && new Date(trashedAt.getTime() + TRASH_DAYS * DAY).toISOString(),
    mayTrash: isImage,
    smallUrl: isImage ? await drive.linkToSmall(file) : null,
  };
}

/** 画像を見せているか、録音を入れてあるノートのタイトル。 */
async function findUses(db: Queryable, files: readonly Stored[]): Promise<Map<string, string[]>> {
  const used = new Map<string, string[]>();
  const ids = files.map(({ id }) => id);
  if (!ids.length) return used;
  const title = { title: notes.title };
  const isHere = isNull(notes.deletedAt);
  const rows = [
    ...(await db
      .select({ ...title, fileId: noteFiles.fileId, projectId: notes.projectId })
      .from(noteFiles)
      .innerJoin(notes, and(eq(notes.id, noteFiles.noteId), isHere))
      .where(inArray(noteFiles.fileId, ids))
      .orderBy(asc(notes.createdAt))),
    ...(await db
      .select({ ...title, fileId: recordings.fileId, projectId: notes.projectId })
      .from(recordings)
      .innerJoin(notes, and(eq(notes.id, recordings.noteId), isHere))
      .where(inArray(recordings.fileId, ids))),
  ];
  const homes = new Map(files.map(({ id, projectId }) => [id, projectId]));
  for (const row of rows) {
    // ほかのプロジェクトのノートに番号を書き写されていても、そのタイトルは見せない。
    if (!row.fileId || homes.get(row.fileId) !== row.projectId) continue;
    used.set(row.fileId, [...(used.get(row.fileId) ?? []), row.title]);
  }
  return used;
}

// ---- 容量を空ける ----

export async function getStorageUse(
  db: Queryable,
  drive: Drive,
  userId: string,
): Promise<StorageUse> {
  return { ...(await usedBy(db, userId)), limit: drive.bytesPerPerson };
}

/** ごみ箱に入れるか、元に戻す。入れた人と、プロジェクトの所有者だけができる。 */
export async function moveFile(
  db: Database,
  userId: string,
  fileId: string,
  to: 'trash' | 'project',
): Promise<void> {
  await db.transaction(async (tx) => {
    const { file, project, mayTrash } = await openFile(tx, userId, fileId);
    const held = project && (await holdAccess(tx, project, userId));
    if (!mayTrash || (held && file.userId !== userId && held.role !== 'owner')) {
      throw new AppError(
        'forbidden',
        file.shelf === 'images'
          ? '画像を片付けられるのは、入れた人と、プロジェクトの所有者だけです'
          : '録音は、入れてあるノートで消してください',
      );
    }
    await (to === 'trash' ? trashFile : restoreFile)(tx, fileId);
  });
}

/** 自分のごみ箱のファイルを、完全に消す。元に戻せない。 */
export async function emptyTrash(db: Database, drive: Drive, userId: string): Promise<void> {
  await removeTrashOf(db, userId);
  // すぐに消す。置き場につながらなくても、1日1回の片付けで、もう一度消す。
  await drive.sweep(db, reportUnerased);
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
