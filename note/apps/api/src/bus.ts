import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { Queryable } from './db/client.ts';
import { log } from './log.ts';

/**
 * サーバー同士の連絡。中身は「どこが変わったか」だけで、本文は載せない。
 *
 * PostgreSQLのLISTEN/NOTIFYを使う。同じトランザクションの中で送れば、
 * 保存が確定したときにだけ届く。台数が増えて足りなくなったら、
 * この1ファイルをMemorystoreに置き換える。
 */
export type BusMessage =
  /** 本文の更新を、この番号まで保存した。 */
  | { type: 'updates'; pageId: string; seq: number }
  /** タイトルが変わったか、ページが消えた・戻った。 */
  | { type: 'page'; pageId: string }
  /** AIの返事の状態が変わった。 */
  | { type: 'replies'; pageId: string }
  /** この名前のページにつながるページが変わった。 */
  | { type: 'links'; projectId: string; keys: string[] }
  /** 参加者かプロジェクトが変わった。開いている人の権限を確かめ直す。 */
  | { type: 'access'; projectId: string }
  /** 運営する人が、この人の利用を止めた。開いている画面を、すべて確かめ直す。 */
  | { type: 'person'; userId: string }
  | {
      type: 'presence';
      from: string;
      pageId: string;
      sessionId: string;
      user: unknown;
      cursor: unknown;
    }
  | { type: 'left'; from: string; pageId: string; sessionId: string }
  /** このページを開いた。いる人は、自分の場所を知らせてほしい。 */
  | { type: 'who'; from: string; pageId: string };

const CHANNEL = 'brainoid';
// NOTIFYで送れるのは8000バイトまで。
const MAX_BYTES = 7_900;
const CHECK_INTERVAL_MS = 30_000;
const CHECK_TIMEOUT_MS = 10_000;

export async function publish(db: Queryable, message: BusMessage): Promise<void> {
  const text = JSON.stringify(message);
  if (Buffer.byteLength(text) > MAX_BYTES) return;
  await db.execute(sql`select pg_notify(${CHANNEL}, ${text})`);
}

export interface Subscription {
  close(): Promise<void>;
}

/**
 * 連絡を受け取り続ける。つながり直すまでの間の連絡は届かないので、
 * つながるたびにonConnectを呼ぶ。受け取る側は、そこで抜けを確かめること。
 */
export async function subscribe(
  openClient: () => Promise<pg.Client>,
  onMessage: (message: BusMessage) => void,
  onConnect: () => void,
): Promise<Subscription> {
  let client: pg.Client | undefined;
  let closed = false;

  async function connect(): Promise<void> {
    const next = await openClient();
    next.on('notification', ({ payload }) => {
      try {
        onMessage(JSON.parse(payload ?? '') as BusMessage);
      } catch (err) {
        log.error({ err }, '連絡を処理できませんでした');
      }
    });
    next.on('error', (err) => log.warn({ err }, '連絡用の接続が切れました'));
    next.on('end', () => {
      client = undefined;
      if (!closed) void reconnect();
    });
    await next.query(`listen ${CHANNEL}`);
    client = next;
    onConnect();
  }

  async function reconnect(): Promise<void> {
    for (let wait = 250; !closed; wait = Math.min(wait * 2, 10_000)) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        return await connect();
      } catch (err) {
        log.warn({ err }, '連絡用の接続を作り直せません。待ってから、もう一度試します');
      }
    }
  }

  // 何も届かない接続は、切れていても気づけない。ときどき声をかけて確かめる。
  const checking = setInterval(() => {
    const checked = client;
    if (!checked) return;
    const timeout = setTimeout(() => void checked.end(), CHECK_TIMEOUT_MS);
    checked.query('select 1').then(
      () => clearTimeout(timeout),
      () => {},
    );
  }, CHECK_INTERVAL_MS);

  await connect();
  return {
    async close() {
      closed = true;
      clearInterval(checking);
      await client?.end();
    },
  };
}
