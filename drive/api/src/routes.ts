import type { AppEnv, Entrance } from '@brainoid/account-core';
import { addImageSchema, filesSchema, listFilesSchema } from '@brainoid/drive-contract';
import type { OpenedDrive } from '@brainoid/drive-core';
import { imageDrive, needDrive } from '@brainoid/drive-core';
import { finishImage } from '@brainoid/notes-core';
import type { Allowed, Database } from '@brainoid/shared-server';
import { readId, readJson, readQuery } from '@brainoid/shared-server';
import { Hono } from 'hono';
import {
  addImage,
  emptyTrash,
  getFile,
  getStorageUse,
  listFileMonths,
  listHomes,
  listOwnFiles,
  moveFiles,
} from './files.ts';

/** 容量は、Notesでも、まとめて取り込む前に確かめる。 */
const STORAGE_USE = '/api/files/use';

export interface DriveDependencies extends Entrance {
  db: Database;
  files: OpenedDrive | null;
}

/** Driveの画面のAPI。プロジェクトをまたいで、見てよいファイルをまとめて扱う。容量は、人ごとに数える。 */
export function driveRoutes({
  db,
  files,
  places,
  limited,
  members,
  unlessPaused,
}: DriveDependencies): Hono<AppEnv> {
  const atDrive = places.only('drive');
  return new Hono<AppEnv>()
    .use((c, next) => (c.req.path === STORAGE_USE ? next() : atDrive(c, next)))
    .use(...members)
    .get('/', async (c) => {
      const input = readQuery(c, listFilesSchema);
      return c.json(await listOwnFiles(db, needDrive(files), c.get('user').id, input));
    })
    .get('/months', async (c) =>
      c.json(await listFileMonths(db, c.get('user').id, readQuery(c, listFilesSchema))),
    )
    .get('/homes', async (c) => c.json(await listHomes(db, c.get('user').id)))
    .get('/use', async (c) => c.json(await getStorageUse(db, needDrive(files), c.get('user').id)))
    .post('/', unlessPaused('files'), limited.changing(1), async (c) => {
      const input = await readJson(c, addImageSchema);
      return c.json(await addImage(db, imageDrive(files), c.get('user').id, input), 201);
    })
    .post('/trash', limited.changing(5), async (c) => {
      const { ids } = await readJson(c, filesSchema);
      await moveFiles(db, c.get('user').id, ids, 'trash');
      return c.body(null, 204);
    })
    .post('/restore', limited.changing(5), async (c) => {
      const { ids } = await readJson(c, filesSchema);
      await moveFiles(db, c.get('user').id, ids, 'project');
      return c.body(null, 204);
    })
    .delete('/trash', limited.changing(5), async (c) => {
      await emptyTrash(db, needDrive(files), c.get('user').id);
      return c.body(null, 204);
    })
    .get('/:fileId', async (c) => {
      const fileId = readId(c.req.param('fileId'));
      return c.json(await getFile(db, needDrive(files), c.get('user').id, fileId));
    })
    .post('/:fileId/finish', async (c) => {
      const fileId = readId(c.req.param('fileId'));
      await finishImage(db, imageDrive(files), null, c.get('user').id, fileId);
      return c.body(null, 204);
    });
}

/** filesは、画面がファイルの中身を直接やりとりする相手。 */
export function allowedAtDrive(files: string | null): Allowed {
  const storage = files ? [files] : [];
  return { connections: storage, media: ["'self'", ...storage] };
}
