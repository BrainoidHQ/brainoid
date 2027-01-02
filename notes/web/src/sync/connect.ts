import type { NoteKind } from '@brainoid/notes-contract';
import { type ConnectionOptions, NoteConnection } from '@brainoid/notes-document';
import { ApiError } from '@brainoid/shared-web/api.ts';
import { isReplaced } from '@brainoid/shared-web/replaced.ts';
import { createYDoc } from '@lexical/y';
import { api } from '../api.ts';
import { listUnsent, openUnsentStore } from './unsent.ts';
import { syncUrl } from './url.ts';

/** この間、画面が隠れていたら切る。戻ってきたら、続きから受け取る。 */
const HIDDEN_LIMIT_MS = 5 * 60 * 1000;

export function connectNote(
  options: Omit<ConnectionOptions, 'url' | 'getToken' | 'isReplaced'>,
): NoteConnection {
  const connection = new NoteConnection({
    ...options,
    url: syncUrl(),
    isReplaced,
    getToken: getTicket,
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

/** 同期サーバーは別のアドレスにあり、cookieが届かない。つなぐたびに、1回だけ使える引換券をもらって渡す。 */
async function getTicket(): Promise<string | null> {
  try {
    return (await api.getSyncTicket()).ticket;
  } catch (error) {
    const signedOut = ['unauthenticated', 'invite_required', 'account_disabled'];
    if (error instanceof ApiError && signedOut.includes(error.code)) return null;
    throw error;
  }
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
