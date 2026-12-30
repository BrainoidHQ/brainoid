import { pageKey } from '@brainoid/contract';
import type { UnsentStore } from '@brainoid/document';

/** サーバーに保存し終えていない更新を、ブラウザの中に控える。送り終えたら消す。 */

const NAME = 'brainoid-notes';
const STORE = 'unsent';
const BY_PAGE = 'by-page';
/** 開けなくなったページの控えを、いつまでも残さない。 */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** 控えの送り先。まだないページは、タイトルで覚えておく。 */
export type UnsentPlace = { slug: string } & ({ pageId: string } | { title: string });

interface UnsentRecord {
  key: number;
  userId: string;
  page: string;
  place: UnsentPlace;
  update: Uint8Array<ArrayBuffer>;
  at: number;
}

const nameOf = (place: UnsentPlace) =>
  'pageId' in place ? place.pageId : `${place.slug}/${pageKey(place.title)}`;

let database: Promise<IDBDatabase> | undefined;
function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, {
        keyPath: 'key',
        autoIncrement: true,
      });
      store.createIndex(BY_PAGE, ['userId', 'page']);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

async function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T> {
  const transaction = (await openDatabase()).transaction(STORE, mode);
  const request = work(transaction.objectStore(STORE));
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(request?.result as T);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export function openUnsentStore(userId: string, place: UnsentPlace): UnsentStore {
  const page = nameOf(place);
  return {
    async load() {
      const records = await run<UnsentRecord[]>('readonly', (store) =>
        store.index(BY_PAGE).getAll([userId, page]),
      );
      return records.map(({ key, update }) => ({ key, update }));
    },
    async add(update) {
      const record: Omit<UnsentRecord, 'key'> = { userId, page, place, update, at: Date.now() };
      return Number(await run('readwrite', (store) => store.add(record)));
    },
    remove: (keys) =>
      run<undefined>('readwrite', (store) => {
        for (const key of keys) store.delete(key);
        return undefined;
      }),
  };
}

const listAll = () => run<UnsentRecord[]>('readonly', (store) => store.getAll());

async function drop(records: readonly UnsentRecord[]): Promise<void> {
  if (!records.length) return;
  await run('readwrite', (store) => {
    for (const { key } of records) store.delete(key);
    return undefined;
  });
}

/** 退会した人の控えを消す。もう送る先はない。 */
export async function forgetUnsent(userId: string): Promise<void> {
  await drop((await listAll()).filter((record) => record.userId === userId));
}

/** 控えが残っている送り先。古すぎるものは、ここで片付ける。 */
export async function listUnsent(userId: string): Promise<UnsentPlace[]> {
  const records = await listAll();
  const expired = records.filter((record) => record.at < Date.now() - KEEP_MS);
  await drop(expired);
  const places = new Map<string, UnsentPlace>();
  for (const record of records) {
    if (record.userId === userId && !expired.includes(record)) {
      places.set(record.page, record.place);
    }
  }
  return [...places.values()];
}
