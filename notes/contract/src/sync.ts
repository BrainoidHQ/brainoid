import { z } from 'zod';

/**
 * 画面と同期サーバーの約束。
 *
 * 文字のメッセージは操作、バイト列のメッセージは本文の更新を運ぶ。
 * サーバーは更新を保存し終えてから、送り主にsavedを返し、ほかの人へ通し番号の順に配る。
 */

export const SYNC_PATH = '/sync';
export const MAX_UPDATE_BYTES = 4 * 1024 * 1024;
/**
 * 1つのノートの大きさの上限。ふつうの文章なら、30万文字ほど。
 * 本文を読むのにかかる時間は大きさに比例し、その間は、同じサーバーにつないでいる全員が待たされる。
 */
export const MAX_NOTE_BYTES = 1024 * 1024;

/**
 * 本文を保存する形式の番号。次のどれかが変わるときに、1つ上げる（手順はdocs/development.md）。
 *
 * - 行や参照の種類と、その中身（notes/document/src/nodes.ts）
 * - 型とプロパティの置き方（notes/document/src/facts.ts）
 * - `@lexical/y` が書く形式
 *
 * 保存した本文にも、画面が控えている分にも、この番号が付く。サーバーは、古い番号の本文を
 * 今の形式に移してから使い、古い画面には、開き直すように伝える。
 */
export const DOCUMENT_FORMAT = 2;

export const clientMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('open'),
    token: z.string().max(8_192),
    noteId: z.uuid(),
    /** 画面が読み書きできる、本文の形式の番号。 */
    format: z.number().int().nonnegative(),
    /** ここまでの更新は持っている、という通し番号。初めてならnull。 */
    since: z.number().int().nonnegative().nullable(),
  }),
  z.strictObject({
    type: z.literal('presence'),
    /** 選んでいる範囲。画面だけが読む値なので、サーバーは大きさだけを見る。 */
    cursor: z.unknown(),
  }),
  z.strictObject({ type: z.literal('ping') }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

export interface PresenceUser {
  id: string;
  name: string;
  photoUrl: string | null;
}

export type ServerMessage =
  /** 足りない分を送り終えた。ここから書き始めてよい。 */
  | { type: 'synced'; seq: number; sessionId: string }
  | { type: 'saved'; id: number; seq: number }
  /** この更新は保存できない。送り直しても通らない。壊れているか、入れるとノートが大きくなりすぎる。 */
  | { type: 'rejected'; id: number; reason: 'broken' | 'too_large' }
  | { type: 'presence'; sessionId: string; user: PresenceUser; cursor: unknown }
  | { type: 'left'; sessionId: string }
  /** タイトルなど、本文以外が変わった。APIから読み直す。 */
  | { type: 'note-changed' }
  /** このノートにつながるノートが変わった。関連ノート欄を読み直す。 */
  | { type: 'related-changed' }
  /** AIの返事の状態が変わった。 */
  | { type: 'replies-changed' }
  | { type: 'pong' };

/** 切断の理由。画面は、これを見て「つなぎ直すか、やめるか」を決める。 */
export const CLOSE = {
  /** 1012と1013は、すぐつなぎ直してよい。 */
  restarting: 1012,
  tryAgain: 1013,
  badMessage: 4400,
  unauthenticated: 4401,
  /** ノートが消えたか、参加者でなくなった。つなぎ直しても開けない。 */
  gone: 4404,
  /** 画面が古く、いまの形式の本文を読み書きできない。開き直せば、新しい画面になる。 */
  outdated: 4426,
  /** 短い間に多くのことをした。しばらく待ってから、つなぎ直してほしい。 */
  limited: 4429,
} as const;

// ---- 更新のバイト列 ----

const HEADER = 9;
export type FrameKind = 'state' | 'update';

/** サーバーから画面へ：1バイトの種類、8バイトの通し番号、本文の更新。 */
export function encodeFrame(
  kind: FrameKind,
  seq: number,
  body: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const frame = new Uint8Array(HEADER + body.length);
  frame[0] = kind === 'state' ? 0 : 1;
  new DataView(frame.buffer).setFloat64(1, seq);
  frame.set(body, HEADER);
  return frame;
}

export function decodeFrame(frame: Uint8Array): {
  kind: FrameKind;
  seq: number;
  body: Uint8Array<ArrayBuffer>;
} {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  return {
    kind: frame[0] === 0 ? 'state' : 'update',
    seq: view.getFloat64(1),
    body: new Uint8Array(frame.subarray(HEADER)),
  };
}

/** 画面からサーバーへ：4バイトの受付番号、本文の更新。 */
export function encodeUpdate(id: number, body: Uint8Array): Uint8Array<ArrayBuffer> {
  const message = new Uint8Array(4 + body.length);
  new DataView(message.buffer).setUint32(0, id);
  message.set(body, 4);
  return message;
}

export function decodeUpdate(message: Uint8Array): { id: number; body: Uint8Array<ArrayBuffer> } {
  const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
  return { id: view.getUint32(0), body: new Uint8Array(message.subarray(4)) };
}

/** 同期サーバーにつなぐための、1回だけ使える引換券。 */
export interface SyncTicket {
  ticket: string;
}
