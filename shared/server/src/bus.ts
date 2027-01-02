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
  | { type: 'updates'; noteId: string; seq: number }
  /** タイトルが変わったか、ノートが消えた・戻った。 */
  | { type: 'note'; noteId: string }
  /** AIの返事の状態が変わった。 */
  | { type: 'replies'; noteId: string }
  /** この名前のノートにつながるノートが変わった。 */
  | { type: 'links'; projectId: string; keys: string[] }
  /** 参加者かプロジェクトが変わった。開いている人の権限を確かめ直す。 */
  | { type: 'access'; projectId: string }
  /** 運営する人が、この人の利用を止めた。開いている画面を、すべて確かめ直す。 */
  | { type: 'person'; userId: string }
  /** このログインを切った。同じログインで開いている画面を、すべて切る。 */
  | { type: 'login'; loginId: string }
  /** 全員をログアウトさせたか、サービスを止めた。開いている画面を、すべて確かめ直す。 */
  | { type: 'everyone' }
  | {
      type: 'presence';
      from: string;
      noteId: string;
      sessionId: string;
      user: unknown;
      cursor: unknown;
    }
  | { type: 'left'; from: string; noteId: string; sessionId: string }
  /** このノートを開いた。いる人は、自分の場所を知らせてほしい。 */
  | { type: 'who'; from: string; noteId: string };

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

export interface Listener {
  onMessage(message: BusMessage): void;
  /** つながるたびに呼ぶ。つながっていなかった間の連絡は届かないので、抜けを確かめること。 */
  onConnect(): void;
  /** 切れると呼ぶ。次につながるまで、連絡は届かない。 */
  onDisconnect(): void;
}

/** 連絡を受け取り続ける。切れたら、つなぎ直す。 */
export async function subscribe(
  openClient: () => Promise<pg.Client>,
  { onMessage, onConnect, onDisconnect }: Listener,
): Promise<Subscription> {
  let client: pg.Client | undefined;
  let closed = false;

  async function connect(): Promise<void> {
    const next = await openClient();
    next.on('notification', ({ payload }) => {
      try {
        onMessage(JSON.parse(payload ?? '') as BusMessage);
      } catch (err) {
        log.error({ err }, '通知を処理できませんでした');
      }
    });
    next.on('error', (err) => log.warn({ err }, '通知用の接続が切れました'));
    next.on('end', () => {
      client = undefined;
      if (closed) return;
      onDisconnect();
      void reconnect();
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
        log.warn({ err }, '通知用の接続を再作成できません。しばらく待ってから再試行します');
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
