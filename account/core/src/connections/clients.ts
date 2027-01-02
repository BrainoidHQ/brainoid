import { CLIENT_ID_MAX, type ConnectingApp } from '@brainoid/account-contract';
import { getPublic, readBytes } from '@brainoid/shared-server';
import { z } from 'zod';

/**
 * つなごうとしている外部のアプリが、だれなのかを確かめる。
 *
 * 前もって登録したアプリだけに限らず、どのアプリでもつなげる。だから、名前は何とでも名乗れる。
 * 信じてよいのは、許可したあとに戻る場所（リダイレクト先）だけなので、画面には、必ずそれを見せる。
 *
 * アプリの番号は、2つのどちらか。どちらも、こちらには何も残さない。
 * - アプリが自分のサイトに置いた説明のURL（Client ID Metadata Document）。Claude、ChatGPTなど
 * - こちらに登録を頼んできたアプリに渡す、名前と戻る場所をそのまま文字にしたもの（Dynamic Client Registration）
 */
export interface Client {
  id: string;
  /** アプリが自分で名乗った名前。 */
  name: string | null;
  redirectUris: string[];
}

const NAME_MAX = 60;
const REDIRECTS_MAX = 10;
const REDIRECT_LENGTH_MAX = 500;
const REGISTERED = 'registered.';

const LOOPBACKS = ['localhost', '127.0.0.1', '[::1]'];
/** 本人のパソコンの中で動くアプリか。 */
const isLoopback = ({ protocol, hostname }: URL) =>
  protocol === 'http:' && LOOPBACKS.includes(hostname);

/** 戻る場所に使えるURL。暗号化されていない場所や、どのアプリでも横取りできる `myapp://` には戻らない。 */
function readRedirect(value: string): URL | null {
  const url = value.length <= REDIRECT_LENGTH_MAX ? URL.parse(value) : null;
  if (!url || url.username || url.password || value.includes('#')) return null;
  return url.protocol === 'https:' || isLoopback(url) ? url : null;
}

/** 名前の見た目で、画面の文章をごまかせないようにする。 */
function cleanName(value: string | undefined): string | null {
  const name = (value ?? '')
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  return [...name].slice(0, NAME_MAX).join('') || null;
}

const descriptionSchema = z.object({
  client_name: z.string().optional().catch(undefined),
  redirect_uris: z.array(z.string()),
});

/** 使える戻る場所が1つもなければ、null。 */
function toClient(id: string, description: unknown): Client | null {
  const result = descriptionSchema.safeParse(description);
  if (!result.success) return null;
  const redirectUris = result.data.redirect_uris
    .filter((uri) => readRedirect(uri) !== null)
    .slice(0, REDIRECTS_MAX);
  if (!redirectUris.length) return null;
  return { id, name: cleanName(result.data.client_name), redirectUris };
}

// ---- 登録を頼んできたアプリ ----

/** 登録を受ける。だれでも頼めるので、こちらには残さず、番号の中に、名前と戻る場所を入れて返す。 */
export function registerClient(description: unknown): Client | null {
  const client = toClient('', description);
  if (!client) return null;
  const { name, redirectUris } = client;
  const text = JSON.stringify([name, ...redirectUris]);
  const id = REGISTERED + Buffer.from(text).toString('base64url');
  return id.length <= CLIENT_ID_MAX ? { ...client, id } : null;
}

function readRegistered(id: string): Client | null {
  try {
    const text = Buffer.from(id.slice(REGISTERED.length), 'base64url').toString();
    const [name, ...redirectUris] = JSON.parse(text) as [string | null, ...string[]];
    return toClient(id, { client_name: name ?? undefined, redirect_uris: redirectUris });
  } catch {
    return null;
  }
}

// ---- 自分のサイトに説明を置いているアプリ ----

const TIME_LIMIT_MS = 5_000;
const DESCRIPTION_BYTES_MAX = 20 * 1024;
const REMEMBER_MS = 5 * 60 * 1000;
const REMEMBERED_MAX = 200;

/** アプリの説明を、そのURLから読む。 */
export type ReadDescription = (url: URL) => Promise<unknown>;

const readDescription: ReadDescription = async (url) => {
  const headers = { Accept: 'application/json', 'User-Agent': 'BrainoidAccount/1.0' };
  const response = await getPublic(url, headers, AbortSignal.timeout(TIME_LIMIT_MS));
  if (response.statusCode !== 200) {
    response.destroy();
    throw new Error('アプリの情報を取得できません');
  }
  return JSON.parse((await readBytes(response, DESCRIPTION_BYTES_MAX)).toString());
};

/** 説明のURLとして使えるもの。同じ場所を、違う書き方で指せないようにする。 */
function readDescriptionUrl(id: string): URL | null {
  const url = URL.parse(id);
  return url?.protocol === 'https:' && url.href === id && url.pathname !== '/' && !url.hash
    ? url
    : null;
}

export type FindClient = (id: string) => Promise<Client | null>;

/** 番号から、アプリを探す関数を作る。読んだ説明は、少しの間、覚えておく。読めなかったわけは、onUnreadableに渡す。 */
export function createClientFinder(
  read: ReadDescription = readDescription,
  onUnreadable: (error: unknown) => void = () => {},
): FindClient {
  const remembered = new Map<string, { client: Client; until: number }>();
  return async (id) => {
    if (id.startsWith(REGISTERED)) return readRegistered(id);
    const url = readDescriptionUrl(id);
    if (!url) return null;
    const known = remembered.get(id);
    if (known && known.until > Date.now()) return known.client;
    const description = await read(url).catch((error: unknown) => {
      onUnreadable(error);
      return null;
    });
    // ほかのアプリの説明を、自分のサイトに置いて名乗ることはできない。
    if ((description as { client_id?: unknown } | null)?.client_id !== id) return null;
    const client = toClient(id, description);
    if (!client) return null;
    remembered.delete(id);
    remembered.set(id, { client, until: Date.now() + REMEMBER_MS });
    const [oldest] = remembered.keys();
    if (remembered.size > REMEMBERED_MAX && oldest) remembered.delete(oldest);
    return client;
  };
}

// ---- 戻る場所 ----

/** パソコンの中のアプリは、起動するたびに、違うポートで待つ。ポートだけは、違ってもよい。 */
function withoutPort(uri: string): string {
  const url = URL.parse(uri);
  if (!url || !isLoopback(url)) return uri;
  url.port = '';
  return url.href;
}

/** 頼まれた場所へ戻ってよいか。前もって決めた場所と、1文字も違わないときだけ許す。 */
export const canReturnTo = ({ redirectUris }: Client, uri: string): boolean =>
  readRedirect(uri) !== null && redirectUris.some((one) => withoutPort(one) === withoutPort(uri));

/** 戻る場所から、正体がわかるサービス。 */
const SERVICES = new Map([
  ['claude.ai', { name: 'Claude', company: 'Anthropic' }],
  ['claude.com', { name: 'Claude', company: 'Anthropic' }],
  ['chatgpt.com', { name: 'ChatGPT', company: 'OpenAI' }],
]);

/** 本人に見せる、アプリの名前と正体。 */
export function describeApp(name: string | null, redirectUri: string): ConnectingApp {
  const url = new URL(redirectUri);
  return toApp(name ?? '', isLoopback(url) ? null : url.host);
}

export function toApp(name: string, host: string | null): ConnectingApp {
  const known = host === null ? undefined : SERVICES.get(host);
  return {
    name: known?.name ?? (name || host || 'パソコンのアプリ'),
    host,
    company: known?.company ?? null,
  };
}
