import { DOCUMENT_FORMAT, noteKey } from '@brainoid/notes-contract';
import type { UnsentStore } from '@brainoid/notes-document';

/** サーバーに保存し終えていない更新を、ブラウザの中に控える。送り終えたら消す。 */

const NAME = 'brainoid-notes';
const STORE = 'unsent';
const BY_NOTE = 'by-note';
/** 開けなくなったノートの控えを、いつまでも残さない。 */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** 控えの送り先。まだないノートは、タイトルで覚えておく。 */
export type UnsentPlace = { slug: string } & ({ noteId: string } | { title: string });

type UnsentRecord = NewRecord & { key: number };
interface NewRecord {
  userId: string;
  note: string;
  place: UnsentPlace;
  update: Uint8Array<ArrayBuffer>;
  /** 書いた画面の、本文の形式の番号。 */
  format: number;
  at: number;
}

/**
 * この画面が送ってよい控えか。前の形式の控えは、移し終えた本文に、そのまま重ねられる。
 * 新しい画面が書いた控えは、消さずに残し、新しい画面に戻ったときに送る。
 */
const isReadable = ({ format }: UnsentRecord) => format <= DOCUMENT_FORMAT;

const nameOf = (place: UnsentPlace) =>
  'noteId' in place ? place.noteId : `${place.slug}/${noteKey(place.title)}`;

let database: Promise<IDBDatabase> | undefined;
function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, {
        keyPath: 'key',
        autoIncrement: true,
      });
      store.createIndex(BY_NOTE, ['userId', 'note']);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).then(async (opened) => {
    // 戻せなくても、いま書く分は控えられる。残した分は、次に開いたときに戻す。
    await takeHurried(opened).catch(() => {});
    return opened;
  });
  return database;
}

async function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T> {
  return runIn(await openDatabase(), mode, work);
}

function runIn<T>(
  opened: IDBDatabase,
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T> {
  const transaction = opened.transaction(STORE, mode);
  const request = work(transaction.objectStore(STORE));
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(request?.result as T);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

// ---- 閉じるのに間に合わなかった控え ----

/**
 * 控えを書き終えるには、少しかかる。その間にページを閉じると、書きかけの分は捨てられてしまう。
 * 閉じるときに、待たずに書けるlocalStorageへ移し、次に開いたときに戻す。
 * 控えも書き終えていて、2つになることがあるが、同じ更新を重ねても、本文は変わらない。
 */
const HURRIED = 'brainoid-unsent ';
const writing = new Set<NewRecord>();

addEventListener('pagehide', () => {
  for (const record of writing) {
    try {
      const update = btoa(Array.from(record.update, (byte) => String.fromCharCode(byte)).join(''));
      localStorage.setItem(HURRIED + crypto.randomUUID(), JSON.stringify({ ...record, update }));
    } catch {
      // 大きすぎて入らない。ほかの分は入るかもしれない。
    }
  }
});

async function takeHurried(opened: IDBDatabase): Promise<void> {
  for (const name of Object.keys(localStorage)) {
    if (!name.startsWith(HURRIED)) continue;
    const { update, ...record } = JSON.parse(localStorage.getItem(name) ?? '');
    const bytes = Uint8Array.from(atob(update), (char) => char.charCodeAt(0));
    await runIn(opened, 'readwrite', (store) => store.add({ ...record, update: bytes }));
    localStorage.removeItem(name);
  }
}

export function openUnsentStore(userId: string, place: UnsentPlace): UnsentStore {
  const note = nameOf(place);
  return {
    async load() {
      const records = await run<UnsentRecord[]>('readonly', (store) =>
        store.index(BY_NOTE).getAll([userId, note]),
      );
      return records.filter(isReadable).map(({ key, update }) => ({ key, update }));
    },
    async add(update) {
      const record: NewRecord = {
        userId,
        note,
        place,
        update,
        format: DOCUMENT_FORMAT,
        at: Date.now(),
      };
      writing.add(record);
      try {
        return Number(await run('readwrite', (store) => store.add(record)));
      } finally {
        writing.delete(record);
      }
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
    if (record.userId === userId && isReadable(record) && !expired.includes(record)) {
      places.set(record.note, record.place);
    }
  }
  return [...places.values()];
}
