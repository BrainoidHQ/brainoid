import {
  type ImageView,
  isTimeZone,
  type ProjectSummary,
  type StartedImage,
  type StorageUse,
} from '@brainoid/contract';
import {
  type Drive,
  FileExists,
  findFiles,
  handOverFiles,
  listFiles,
  listMonths,
  type Reach,
  removeTrashOf,
  restoreFile,
  type StoredFile as Stored,
  sizeOf,
  TRASH_DAYS,
  trashFile,
  usedBy,
  type Wanted,
} from '@brainoid/drive';
import type {
  addImageSchema,
  FileHome,
  FileLink,
  FileMonths,
  listFilesSchema,
  StoredFile,
  StoredFileDetail,
  StoredFileList,
  startImageSchema,
} from '@brainoid/drive/contract';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Database, Queryable } from '../db/client.ts';
import { noteFiles, notes, projectMembers, projects, recordings, users } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { holdAccess, withAccess } from '../projects/access.ts';
import { notePath } from '../projects/paths.ts';
import { getProject, listProjects } from '../projects/projects.ts';

/**
 * ノートに入れた画像と、Driveの画面に出すファイル、1人の容量の枠。
 *
 * ファイルそのものはdrive/coreが預かり、番号だけで話す。だれが見てよいかは、ここで確かめる。
 * 画像は、入れたプロジェクトの参加者なら、だれでも見られる。ノートから外しても、ごみ箱に入れるまでは残る。
 */

const DAY = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 60;
/** つながっていないものを探すときに、1回で読む数と、続けて読む回数。 */
const SCAN_SIZE = 200;
const SCANS = 5;

const notFound = () =>
  new AppError(
    'not_found',
    'ファイルが見つかりません。削除されたか、アクセスできないプロジェクトのファイルです',
  );

export const reportUnerased = (err: unknown, fileId: string) =>
  log.error({ err, fileId }, 'ファイルの本体を削除できませんでした。あとで再試行します');

// ---- 入れる ----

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
  if (!isHere || file.userId !== userId) throw notFound();
  if (await drive.finish(db, fileId)) return;
  throw new AppError('bad_request', '画像がまだ届いていません。もう一度試してください');
}

/** Driveの画面から、画像を直接入れる。どのノートにも、まだつながっていない。 */
export async function addImage(
  db: Database,
  drive: Drive,
  userId: string,
  { project, ...input }: z.output<typeof addImageSchema>,
): Promise<StartedImage> {
  return startImage(db, drive, await getProject(db, userId, project), userId, input);
}

/** 画像を入れられるプロジェクト。 */
export async function listHomes(db: Database, userId: string): Promise<FileHome[]> {
  const places = await listPlaces(db, userId);
  return places.map(({ slug, name, memberCount }) => ({ slug, name, memberCount }));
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
  return { file, project };
}

export async function getFile(
  db: Database,
  drive: Drive,
  userId: string,
  fileId: string,
): Promise<StoredFileDetail> {
  const { file, project } = await openFile(db, userId, fileId);
  const mayTrash = mayTrashFile(userId, file, project);
  const [url, downloadUrl] = await Promise.all([
    drive.linkTo(db, fileId),
    drive.downloadLinkTo(db, fileId),
  ]);
  if (!url || !downloadUrl) throw notFound();
  const [uses, [owner]] = await Promise.all([
    findUses(db, [file]),
    db
      .select({ displayName: users.displayName })
      .from(users)
      .where(eq(users.id, file.userId ?? NOBODY)),
  ]);
  return {
    ...(await toStoredFile(drive, file, project, mayTrash, uses.get(fileId))),
    type: file.type,
    smallUrl: file.shelf === 'images' ? await drive.linkToSmall(file) : null,
    url,
    downloadUrl,
    owner: owner ? { displayName: owner.displayName, isMe: file.userId === userId } : null,
  };
}
const NOBODY = '00000000-0000-0000-0000-000000000000';

/** 参加している、削除していないプロジェクト。 */
const listPlaces = async (db: Queryable, userId: string) =>
  (await listProjects(db, userId)).filter(({ purgeAt }) => purgeAt === null);

/**
 * 参加しているプロジェクトのファイルと、自分の枠を使っているもの。
 * ごみ箱には、自分が元に戻せるものだけを出す。
 */
const reachOf = (userId: string, places: readonly ProjectSummary[], isTrashed: boolean): Reach => ({
  userId,
  projectIds: places.filter(({ role }) => !isTrashed || role === 'owner').map(({ id }) => id),
});

const SHELF_OF = { image: 'images', recording: 'recordings' } as const;

export async function listOwnFiles(
  db: Database,
  drive: Drive,
  userId: string,
  { in: where, kind, month, timeZone, after }: z.output<typeof listFilesSchema>,
): Promise<StoredFileList> {
  const places = await listPlaces(db, userId);
  const isTrashed = where === 'trash';
  const reach = reachOf(userId, places, isTrashed);
  const wanted: Wanted = {
    isTrashed,
    shelf: kind && SHELF_OF[kind],
    month: month ? { name: month, timeZone: checkTimeZone(timeZone) } : undefined,
  };
  // どのノートにつながっているかは、Driveは知らない。多めに読んで、つながっているものを除く。
  const isLoose = where === 'unlinked';
  const limit = isLoose ? SCAN_SIZE : PAGE_SIZE + 1;
  const found: { file: Stored; use: Use | undefined }[] = [];
  let from = readCursor(after);
  let hasMore = true;
  for (let scans = 0; hasMore && found.length < PAGE_SIZE && scans < SCANS; scans++) {
    const rows = await listFiles(db, reach, wanted, { after: from, limit });
    const uses = await findUses(db, rows);
    const fit = rows
      .map((file) => ({ file, use: uses.get(file.id) }))
      .filter(({ use }) => !isLoose || !use?.links.length);
    const taken = fit.slice(0, PAGE_SIZE - found.length);
    found.push(...taken);
    hasMore = rows.length === limit || fit.length > taken.length;
    const last = found.length === PAGE_SIZE ? taken.at(-1)?.file : rows.at(-1);
    const at = last && (isTrashed ? last.trashedAt : last.createdAt);
    if (at) from = { at, id: last.id };
  }
  const homes = new Map(places.map((project) => [project.id, project]));
  return {
    files: await Promise.all(
      found.map(({ file, use }) => {
        const project = homes.get(file.projectId) ?? null;
        return toStoredFile(drive, file, project, mayTrashFile(userId, file, project), use);
      }),
    ),
    next: hasMore && from ? `${from.at.toISOString()}_${from.id}` : null,
  };
}

/** ファイルを入れた月。時期で絞るときに選ぶ。 */
export async function listFileMonths(
  db: Database,
  userId: string,
  { in: where, kind, timeZone }: z.output<typeof listFilesSchema>,
): Promise<FileMonths> {
  const isTrashed = where === 'trash';
  const reach = reachOf(userId, await listPlaces(db, userId), isTrashed);
  const wanted = { isTrashed, shelf: kind && SHELF_OF[kind] };
  return listMonths(db, reach, wanted, checkTimeZone(timeZone));
}

/** データベースでは、「+09:00」のような書き方が、逆の向きになる。場所の名前だけを受け取る。 */
function checkTimeZone(value: string): string {
  if (/^[A-Za-z]/.test(value) && isTimeZone(value)) return value;
  throw new AppError('bad_request', '時間帯を読み取れません');
}

function readCursor(cursor: string | undefined): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [time = '', id = ''] = cursor.split('_');
  const at = new Date(time);
  if (Number.isNaN(at.getTime()) || !/^[0-9a-f-]{36}$/.test(id)) {
    throw new AppError('bad_request', '一覧の続きを読み込めません。画面を再読み込みしてください');
  }
  return { at, id };
}

/** 片付けられるのは、入れた人と、プロジェクトの所有者だけ。録音は、ノートで消す。 */
const mayTrashFile = (userId: string, file: Stored, project: ProjectSummary | null) =>
  file.shelf === 'images' && (file.userId === userId || project?.role === 'owner');

async function toStoredFile(
  drive: Drive,
  file: Stored,
  project: { slug: string; name: string } | null,
  mayTrash: boolean,
  use: Use | undefined,
): Promise<StoredFile> {
  const { id, name, trashedAt } = file;
  const isImage = file.shelf === 'images';
  return {
    id,
    kind: isImage ? 'image' : 'recording',
    name,
    size: sizeOf(file),
    seconds: use?.seconds ?? null,
    createdAt: file.createdAt.toISOString(),
    project: project && { slug: project.slug, name: project.name },
    // 削除したプロジェクトのノートは、開けない。
    links: (project && use?.links) ?? [],
    purgeAt: trashedAt && new Date(trashedAt.getTime() + TRASH_DAYS * DAY).toISOString(),
    mayTrash,
    thumbUrl: isImage ? await drive.linkToThumb(file) : null,
  };
}

interface Use {
  links: FileLink[];
  /** 録音の長さ。画像ならnull。 */
  seconds: number | null;
}

/** 画像を見せているか、録音を入れてあるノート。 */
async function findUses(db: Queryable, files: readonly Stored[]): Promise<Map<string, Use>> {
  const uses = new Map<string, Use>();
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

// ---- 容量を空ける ----

export async function getStorageUse(
  db: Queryable,
  drive: Drive,
  userId: string,
): Promise<StorageUse> {
  return { ...(await usedBy(db, userId)), limit: await drive.limitOf(db, userId) };
}

/** ごみ箱に入れるか、元に戻す。1つでもできないものがあれば、何もしない。 */
export async function moveFiles(
  db: Database,
  userId: string,
  fileIds: readonly string[],
  to: 'trash' | 'project',
): Promise<void> {
  await db.transaction(async (tx) => {
    // 同時に片付けても、互いに待ち合わないように、いつも同じ順に進める。
    for (const fileId of [...new Set(fileIds)].sort()) await moveFile(tx, userId, fileId, to);
  });
}

async function moveFile(
  tx: Queryable,
  userId: string,
  fileId: string,
  to: 'trash' | 'project',
): Promise<void> {
  const { file, project } = await openFile(tx, userId, fileId);
  const held = project && (await holdAccess(tx, project, userId));
  if (!mayTrashFile(userId, file, held)) {
    throw new AppError(
      'forbidden',
      file.shelf === 'images'
        ? '画像を整理できるのは、追加した人とプロジェクトの所有者だけです'
        : '録音は、追加先のノートで削除してください',
    );
  }
  await (to === 'trash' ? trashFile : restoreFile)(tx, fileId);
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
