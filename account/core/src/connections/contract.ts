import { z } from 'zod';

/** 外部のアプリ（ClaudeやChatGPTなど）につなぐことについて、APIと画面が共有する約束。 */

/** 外部のアプリに渡せる権限。いまは、ノートを読むことだけ。 */
export const READ_NOTES = 'notes:read';
/** 1人がつないでおけるアプリの数。 */
export const CONNECTIONS_MAX = 50;
/** 1つのアプリに見せられるプロジェクトの数。 */
export const CONNECTED_PROJECTS_MAX = 100;

/** アプリの番号の長さ。番号の中に、戻る場所が入っていることがある（clients.ts）。 */
export const CLIENT_ID_MAX = 4_000;
const parameter = z.string().max(2_000).optional();

/**
 * 外部のアプリが、許可の画面を開くときに付けてくる頼み。だれでも作れるURLなので、
 * 画面はそのまま送り返すだけにして、正しいかどうかは、見せるときも許可するときも、サーバーが確かめる。
 */
export const connectionRequestSchema = z.object({
  response_type: parameter,
  client_id: z.string().max(CLIENT_ID_MAX).optional(),
  redirect_uri: parameter,
  state: parameter,
  code_challenge: parameter,
  code_challenge_method: parameter,
  resource: parameter,
});
export type ConnectionRequest = z.infer<typeof connectionRequestSchema>;

const projectIdsSchema = z
  .array(z.uuid())
  .min(1, 'アクセスを許可するプロジェクトを1つ以上選んでください')
  .max(
    CONNECTED_PROJECTS_MAX,
    `1つのアプリにアクセスを許可できるプロジェクトは${CONNECTED_PROJECTS_MAX}個までです`,
  );
export const askConnectionSchema = z.strictObject({ request: connectionRequestSchema });
export const allowConnectionSchema = askConnectionSchema.extend({ projectIds: projectIdsSchema });
export const changeConnectionSchema = z.strictObject({ projectIds: projectIdsSchema });

/** つなごうとしているアプリ。 */
export interface ConnectingApp {
  /** アプリの名前。hostがわかっているサービスのもの以外は、アプリが自分で名乗っただけの名前。 */
  name: string;
  /** 許可したあとに戻る場所。アプリの正体として信じてよいのは、ここだけ。本人のパソコンの中ならnull。 */
  host: string | null;
  /** 知っているサービスなら、文章が送られる会社。 */
  company: string | null;
}

/** 外部のアプリに見せるかを選ぶプロジェクト。 */
export interface ConnectableProject {
  id: string;
  name: string;
  /** 自分のほかに、参加している人がいるか。 */
  isShared: boolean;
  /** つなげない理由。つなげるならnull。 */
  blocked: 'ai_off' | 'owners_only' | null;
}

/** 許可の画面に見せるもの。 */
export interface ConnectionPreview {
  app: ConnectingApp;
  projects: ConnectableProject[];
}

/** 許可したか、断ったあとに、アプリへ戻るURL。 */
export interface ConnectionReply {
  to: string;
}

/** つないでいるアプリ。 */
export interface Connection {
  id: string;
  app: ConnectingApp;
  connectedAt: string;
  seenAt: string;
  /** 見せているプロジェクト。プロジェクトから抜けると、ここからも消える。 */
  projectIds: string[];
}

export interface ConnectionList {
  connections: Connection[];
  /** 見せるかを選べるプロジェクト。 */
  projects: ConnectableProject[];
  /** アプリに登録してもらう、入口のアドレス。 */
  address: string;
}
