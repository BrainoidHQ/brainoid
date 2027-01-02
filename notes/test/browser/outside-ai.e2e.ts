import { request as httpRequest } from 'node:http';
import {
  Client,
  type OAuthClientProvider,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { type Browser, expect, type Page, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  invite,
  openNote,
  resetDatabase,
  type Sync,
  signIn,
  start,
  startSync,
  stored,
} from '../../../app/test/browser/tools.ts';
import { ACCOUNT_URL, NOTES_URL } from '../../../app/test/playwright.config.ts';

let sync: Sync;
test.beforeAll(async () => {
  sync = await startSync();
});
test.afterAll(() => sync.stop());
test.beforeEach(resetDatabase);

const MCP = `${NOTES_URL}/mcp`;

/** Nodeは、localhostの下の名前（Accountのアドレス）を引けないことがある。ブラウザと同じく、自分につなぐ。 */
const fetchHere = async (url: string | URL, init?: RequestInit): Promise<Response> => {
  const sent = new Request(url, init);
  const text = await sent.text();
  return new Promise((resolve, reject) => {
    const { host, port, pathname, search } = new URL(sent.url);
    const headers = { ...Object.fromEntries(sent.headers), host };
    const options = { host: '127.0.0.1', port, path: pathname + search, method: sent.method };
    httpRequest({ ...options, headers }, async (response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of response) chunks.push(chunk as Buffer);
      const status = response.statusCode ?? 0;
      const found = Object.entries(response.headers).map(([name, value]) => [name, String(value)]);
      resolve(
        new Response(status === 204 ? null : Buffer.concat(chunks), {
          status,
          headers: Object.fromEntries(found),
        }),
      );
    })
      .on('error', reject)
      .end(text);
  });
};

/** 外部のAIのアプリの代わり。公式のMCPクライアントが、入口のアドレスだけを頼りに、許可の画面までたどり着く。 */
class OutsideAi implements OAuthClientProvider {
  readonly redirectUrl: string;
  private readonly name: string;
  private known?: StoredOAuthClientInformation;
  private saved?: StoredOAuthTokens;
  private verifier = '';
  /** 許可の画面のURL。 */
  asking = '';

  constructor(name: string, redirectUrl: string) {
    this.name = name;
    this.redirectUrl = redirectUrl;
  }
  get clientMetadata() {
    return {
      client_name: this.name,
      redirect_uris: [this.redirectUrl],
      token_endpoint_auth_method: 'none',
    };
  }
  state = () => 'state-1';
  clientInformation = () => this.known;
  saveClientInformation = (known: StoredOAuthClientInformation) => {
    this.known = known;
  };
  tokens = () => this.saved;
  saveTokens = (tokens: StoredOAuthTokens) => {
    this.saved = tokens;
  };
  redirectToAuthorization = (url: URL) => {
    this.asking = url.href;
  };
  saveCodeVerifier = (verifier: string) => {
    this.verifier = verifier;
  };
  codeVerifier = () => this.verifier;

  private open() {
    return new StreamableHTTPClientTransport(new URL(MCP), {
      authProvider: this,
      fetch: fetchHere,
    });
  }

  /** 入口のアドレスを登録する。許可の画面を開くように言われる。 */
  async register(): Promise<void> {
    await expect(this.connect()).rejects.toThrow();
    expect(this.asking).toContain(`${ACCOUNT_URL}/connect?`);
  }

  /** 許可の画面から戻ってきたURLを受け取る。 */
  finish(returned: URL): Promise<void> {
    return this.open().finishAuth(returned.searchParams);
  }

  async connect(): Promise<Client> {
    const client = new Client({ name: this.name, version: '1' });
    await client.connect(this.open());
    return client;
  }

  async use(name: string, input: Record<string, unknown>) {
    const client = await this.connect();
    const { structuredContent } = await client.callTool({ name, arguments: input });
    await client.close();
    return structuredContent;
  }
}

const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

/** 許可の画面から戻る先を、代わりに受け取る。 */
const catchReturn = (page: Page, callback: string) =>
  page.route(`${callback}?*`, (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<title>戻りました</title>' }),
  );

const projectBox = (page: Page) => page.getByRole('checkbox', { name: 'Notes' });
const allow = (page: Page) => page.getByRole('button', { name: '許可して連携' });

async function startWithNote(browser: Browser) {
  const visitor = await start(browser);
  const { page } = visitor;
  await openNote(page, '銀河鉄道の夜');
  await body(page).click();
  await page.keyboard.type('ジョバンニとカムパネルラの話');
  await expect.poll(() => stored('銀河鉄道の夜')).toContain('カムパネルラ');
  return visitor;
}

test('入口のアドレスを登録し、見せるプロジェクトを選ぶと、ノートを読めて、切るとすぐに読めなくなる', async ({
  browser,
}) => {
  const { page, problems } = await startWithNote(browser);
  await page.goto('/projects/notes/settings');
  await page.getByRole('link', { name: '連携の方法を見る' }).click();
  await expect(page.getByText(MCP, { exact: true })).toBeInViewport();

  const claude = new OutsideAi('Claude', CLAUDE_CALLBACK);
  await claude.register();
  await catchReturn(page, CLAUDE_CALLBACK);
  await page.goto(claude.asking);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Claudeと連携');
  await expect(page.getByText('Anthropicに送信されます')).toBeVisible();
  await expectAccessible(page);
  // 何も選んでいないうちは、許可できない。
  await expect(allow(page)).toBeDisabled();
  await projectBox(page).check();
  await allow(page).click();
  await expect(page).toHaveTitle('戻りました');
  await claude.finish(new URL(page.url()));

  const found = (await claude.use('search', { query: 'カムパネルラ' })) as {
    results: { title: string; url: string }[];
  };
  expect(found.results.map(({ title }) => title)).toEqual(['銀河鉄道の夜']);
  // 答えに付くリンクを押すと、そのノートが開く。
  await page.goto(found.results[0]?.url ?? '');
  await expect(body(page)).toContainText('ジョバンニ');

  // どのアプリが読んでいるかは、プロジェクトの設定でも見える。
  await page.goto('/projects/notes/settings');
  await expect(page.getByRole('list', { name: '連携中のアプリ' })).toContainText(
    'aliceさんのClaude',
  );

  await page.goto(`${ACCOUNT_URL}/#connections`);
  const line = page.getByRole('list', { name: '連携中のアプリ' }).getByRole('listitem');
  await expect(line).toContainText('アクセスを許可中：Notes');
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Claudeとの連携を解除' }).click();
  await expect(line).toHaveCount(0);
  await expect(claude.use('search', { query: 'カムパネルラ' })).rejects.toThrow();
  expect(problems).toEqual([]);
});

test('知らないアプリには、名前を確かめていないことと、戻る場所を見せる。断ると、そう伝えて戻る', async ({
  browser,
}) => {
  const { page } = await start(browser);
  const callback = 'https://ai.example.com/callback';
  const unknown = new OutsideAi('Claude', callback);
  await unknown.register();
  await catchReturn(page, callback);

  // ログインしていなければ、ログインしてから、同じ画面に進む。
  await page.goto(ACCOUNT_URL);
  await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await page.goto(unknown.asking);
  await signIn(page, 'alice@example.com');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    '「Claude」という名前のアプリと連携',
  );
  await expect(page.getByText('ai.example.com')).toBeVisible();
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await expect(page).toHaveTitle('戻りました');
  const returned = new URL(page.url()).searchParams;
  expect(returned.get('error')).toBe('access_denied');
  expect(returned.get('state')).toBe('state-1');

  // 決めた場所と違う場所へは、戻さずに断る。
  const wrong = new URL(unknown.asking);
  wrong.searchParams.set('redirect_uri', 'https://evil.example.com/callback');
  await page.goto(wrong.href);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('連携できませんでした');
  await expect(page.getByRole('alert')).toContainText('異なるURLへ戻ろうとしています');
});

test('所有者が許すまで、参加者はつなげない', async ({ browser }) => {
  const alice = await start(browser);
  const bob = await invite(browser, alice.page);
  const claude = new OutsideAi('Claude', CLAUDE_CALLBACK);
  await claude.register();
  await bob.page.goto(claude.asking);
  await expect(projectBox(bob.page)).toBeDisabled();
  await expect(bob.page.getByText('所有者だけです')).toBeVisible();

  await alice.page.goto('/projects/notes/settings');
  await alice.page.getByRole('button', { name: '参加者全員に許可する' }).click();
  await expect(alice.page.getByText('参加者全員が連携できます')).toBeVisible();
  await bob.page.reload();
  await expect(projectBox(bob.page)).toBeEnabled();
  // 人の文章も送られることを、選ぶところで伝える。
  await expect(bob.page.getByText('ほかの参加者が書いた文章も送信されます')).toBeVisible();
});
