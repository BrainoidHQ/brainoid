import type {
  AddImage,
  FileHome,
  FileMonths,
  ListFiles,
  StartedImage,
  StorageUse,
  StoredFileDetail,
  StoredFileList,
} from '@brainoid/drive-contract';
import { FILES_AT_ONCE } from '@brainoid/drive-contract';
import { request } from '@brainoid/shared-web/api.ts';

/** Driveの問い合わせ。ノートの中身は、何も読み込まない。 */
export const driveApi = {
  listFiles: (wanted: ListFiles) =>
    request<StoredFileList>('GET', `/files?${new URLSearchParams(known(wanted))}`),
  listMonths: (wanted: ListFiles) =>
    request<FileMonths>('GET', `/files/months?${new URLSearchParams(known(wanted))}`),
  getFile: (id: string) => request<StoredFileDetail>('GET', `/files/${id}`),
  trashFiles: (ids: string[]) => inParts(ids, (some) => request('POST', '/files/trash', some)),
  restoreFiles: (ids: string[]) => inParts(ids, (some) => request('POST', '/files/restore', some)),
  emptyTrash: () => request<void>('DELETE', '/files/trash'),
  getStorageUse: () => request<StorageUse>('GET', '/files/use'),

  listHomes: () => request<FileHome[]>('GET', '/files/homes'),
  startImage: (input: AddImage) => request<StartedImage>('POST', '/files', input),
  finishImage: (id: string) => request<void>('POST', `/files/${id}/finish`),
};

/** 決めていない条件は、送らない。 */
const known = (wanted: ListFiles) =>
  Object.entries(wanted).filter((entry): entry is [string, string] => entry[1] !== undefined);

/** 一度に片付けられる数に分けて頼む。 */
async function inParts(
  ids: string[],
  send: (some: { ids: string[] }) => Promise<unknown>,
): Promise<void> {
  for (let from = 0; from < ids.length; from += FILES_AT_ONCE) {
    await send({ ids: ids.slice(from, from + FILES_AT_ONCE) });
  }
}

/** ファイルに関わる問い合わせの、共通の頭。片付けたり、入れたりしたら、まとめて読み直す。 */
export const filesKey = ['files'];
