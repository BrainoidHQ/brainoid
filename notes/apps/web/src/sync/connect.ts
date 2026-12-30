import type { NoteKind } from '@brainoid/contract';
import { type ConnectionOptions, NoteConnection } from '@brainoid/document';
import { createYDoc } from '@lexical/y';
import { ApiError, api, currentIdentity } from '../api.ts';
import { isReplaced } from '../replaced.ts';
import { listUnsent, openUnsentStore } from './unsent.ts';
import { syncUrl } from './url.ts';

/** この間、画面が隠れていたら切る。戻ってきたら、続きから受け取る。 */
const HIDDEN_LIMIT_MS = 5 * 60 * 1000;

export function connectNote(
  options: Omit<ConnectionOptions, 'url' | 'getToken' | 'isReplaced'>,
): NoteConnection {
  let writer: string | undefined;
  const connection = new NoteConnection({
    ...options,
    url: syncUrl(),
    isReplaced,
    async getToken(forceRefresh) {
      const identity = await currentIdentity(forceRefresh);
      writer ??= identity?.uid;
      // 途中で別の人に入れ替わったら、前の人が書いた分を、その人の名前で送らない。
      return identity && identity.uid === writer ? identity.token : null;
    },
  });

  let hiding: ReturnType<typeof setTimeout> | undefined;
  const watchVisibility = () => {
    clearTimeout(hiding);
    if (document.hidden) hiding = setTimeout(() => connection.pause(), HIDDEN_LIMIT_MS);
    else connection.resume();
  };
  const retry = () => connection.retryNow();
  document.addEventListener('visibilitychange', watchVisibility);
  window.addEventListener('online', retry);
  void connection.done.then(() => {
    clearTimeout(hiding);
    document.removeEventListener('visibilitychange', watchVisibility);
    window.removeEventListener('online', retry);
  });
  return connection;
}

/** ノートを作る。作れない相手なら、繰り返さないようにnullを返す。 */
export async function createNoteFor(slug: string, title: string, kind: NoteKind = 'note') {
  try {
    return await api.createNote(slug, title, kind);
  } catch (error) {
    const permanent = ['not_found', 'bad_request', 'invite_required', 'account_disabled'];
    if (error instanceof ApiError && permanent.includes(error.code)) return null;
    throw error;
  }
}

/** 前に閉じた画面が送り切れなかった分を、裏で送る。 */
export async function sendLeftovers(userId: string): Promise<void> {
  const places = await listUnsent(userId).catch(() => []);
  for (const place of places) {
    const connection: NoteConnection = connectNote({
      note:
        'noteId' in place
          ? { id: place.noteId }
          : { create: async () => (await createNoteFor(place.slug, place.title))?.id ?? null },
      doc: createYDoc(),
      store: openUnsentStore(userId, place),
      // 控えを重ね終えたところで離れる。残りは、送り終えてから切れる。
      onReady: () => queueMicrotask(() => connection.leave()),
    });
    await connection.done;
  }
}
