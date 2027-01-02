import type { LoginDevice, SignInServices } from '@brainoid/account-contract';
import { usePass } from '@brainoid/account-core';
import type { CreatedInvite, ProjectSummary, SyncTicket } from '@brainoid/notes-contract';
import type { Me } from '@brainoid/shared-contract';
import {
  LOGIN_FAILED,
  type LoginState,
  PERSON_HEADER,
  type Product,
} from '@brainoid/shared-contract';
import { describe, expect, it } from 'vitest';
import { purgeExpired } from '../../../app/src/parts/purging.ts';
import {
  alice,
  bob,
  call,
  database,
  ok,
  otherKey,
  type Person,
  PROJECT_ID,
  rawRequest,
  signToken,
  startApi,
  URLS,
  useApi,
} from '../../../app/test/setup.ts';

useApi();

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1';
const seconds = (ago: number) => Math.floor(Date.now() / 1000) - ago;

/** cookieをアドレスごとに分けて持ち、送られた先へ進む、本物のブラウザの代わり。 */
class Browser {
  readonly cookies = new Map<string, Map<string, string>>();
  /** いま見ている画面が、だれのものか。 */
  uid: string | null = null;

  async send(url: string, init: RequestInit = {}): Promise<Response> {
    const { host, origin } = new URL(url);
    const jar = this.cookies.get(host) ?? new Map<string, string>();
    this.cookies.set(host, jar);
    const response = await rawRequest(url, {
      ...init,
      headers: {
        'User-Agent': IPHONE,
        Cookie: [...jar].map((pair) => pair.join('=')).join('; '),
        ...(init.method ? { Origin: origin, 'Sec-Fetch-Site': 'same-origin' } : {}),
        ...(this.uid ? { [PERSON_HEADER]: this.uid } : {}),
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
      if (/Max-Age=0/.test(cookie)) jar.delete(name);
      else jar.set(name, value);
    }
    return response;
  }

  /** ページを開く。送られた先まで進み、最後に開いたURLを返す。 */
  async visit(url: string): Promise<URL> {
    for (let steps = 0; steps < 10; steps++) {
      const response = await this.send(url);
      const location = response.headers.get('Location');
      if (!location) return new URL(url);
      url = new URL(location, url).href;
      // 画面のページは、試験では配らない。
      if (!new URL(url).pathname.startsWith('/api/')) return new URL(url);
    }
    throw new Error('送られ続けて、終わりません');
  }

  /** Accountのログインの画面で、ログインする。 */
  async signIn(who: Person, claims: Record<string, unknown> = {}): Promise<Response> {
    const response = await this.post('account', '/login', { token: await signToken(who, claims) });
    if (response.ok) this.uid = who.uid;
    return response;
  }

  /** 製品に入る。まだログインしていなければ、ログインの画面を通る。 */
  async enter(who: Person, to = '/'): Promise<URL> {
    const start = `${URLS.notes}/api/login/start?to=${encodeURIComponent(to)}`;
    const door = await this.visit(start);
    if (door.origin !== URLS.account) return door;
    expect(door.pathname).toBe('/sign-in');
    expect((await this.signIn(who)).status).toBe(204);
    return this.visit(`${URLS.account}/api/login/authorize${door.search}`);
  }

  post(product: Product, path: string, body?: unknown): Promise<Response> {
    return this.send(`${URLS[product]}/api${path}`, {
      method: 'POST',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  delete(product: Product, path: string): Promise<Response> {
    return this.send(`${URLS[product]}/api${path}`, { method: 'DELETE' });
  }
  async get<T>(product: Product, path: string): Promise<T> {
    const response = await this.send(`${URLS[product]}/api${path}`);
    expect(response.status, path).toBe(200);
    return (await response.json()) as T;
  }
  async who(product: Product): Promise<string | null> {
    return (await this.get<LoginState>(product, '/login')).person?.uid ?? null;
  }
}

const codeOf = async (response: Response) => {
  const { error } = (await response.json()) as { error: { code: string } };
  return [response.status, error.code];
};

describe('1つのログインで、どの製品にも入る', () => {
  it('ログインの画面はAccountにだけあり、済むと、開こうとしていたページに戻る', async () => {
    const browser = new Browser();
    expect(await browser.who('notes')).toBeNull();
    const back = await browser.enter(alice, '/projects/notes/あ?view=tasks');
    expect(back.href).toBe(`${URLS.notes}/projects/notes/%E3%81%82?view=tasks`);
    expect([await browser.who('notes'), await browser.who('account')]).toEqual([
      alice.uid,
      alice.uid,
    ]);
    expect((await browser.post('notes', '/session')).status).toBe(200);
    expect(await browser.get('notes', '/projects')).toEqual([]);
  });

  it('Accountにログインしていれば、製品では、何も尋ねずに入れる', async () => {
    const browser = new Browser();
    await browser.signIn(alice);
    expect(await browser.who('notes')).toBeNull();
    const back = await browser.visit(`${URLS.notes}/api/login/start?to=/projects`);
    expect(back.href).toBe(`${URLS.notes}/projects`);
    expect(await browser.who('notes')).toBe(alice.uid);
  });

  it('招待された人は、戻ってから、参加と同時に登録される', async () => {
    await ok(call(alice, 'POST', '/session'));
    const { slug } = await ok(call<ProjectSummary>(alice, 'POST', '/projects', { name: 'Notes' }));
    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `/projects/${slug}/invites`));
    const browser = new Browser();
    await browser.enter(bob, '/invite');
    expect(await codeOf(await browser.post('notes', '/session'))).toEqual([403, 'invite_required']);
    expect((await browser.post('notes', '/invites/accept', { token })).status).toBe(200);
    expect((await browser.post('account', '/session')).status).toBe(200);
  });

  it('cookieは、画面のプログラムから読めず、そのアドレスだけで使われる', async () => {
    const browser = new Browser();
    await browser.signIn(alice);
    const { headers } = await browser.signIn(alice);
    expect(headers.getSetCookie()).toEqual([
      expect.stringMatching(
        /^brainoid-login=[\w-]{43}; Max-Age=31536000; Path=\/; HttpOnly; SameSite=Lax$/,
      ),
    ]);
    const secure = startApi(
      {},
      {
        NOTES_URL: 'https://notes.example.com',
        ACCOUNT_URL: 'https://account.example.com',
        DRIVE_URL: 'https://drive.example.com',
      },
    );
    const { headers: real } = await secure.request('https://account.example.com/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: await signToken(alice) }),
    });
    expect(real.getSetCookie()[0]).toMatch(
      /^__Host-brainoid-login=.*; Path=\/; HttpOnly; Secure; /,
    );
  });
});

describe('ログインの途中を、横から使わせない', () => {
  /** 引換券の付いたURLまで進み、まだ開いていない状態。 */
  async function stopAtCallback(browser: Browser): Promise<URL> {
    const start = await browser.send(`${URLS.notes}/api/login/start?to=/projects`);
    const authorize = await browser.send(start.headers.get('Location') ?? '');
    return new URL(authorize.headers.get('Location') ?? '');
  }

  it('引換券は1回しか使えず、ほかのブラウザでは使えない', async () => {
    const [browser, thief] = [new Browser(), new Browser()];
    await browser.signIn(alice);
    const stolen = await stopAtCallback(browser);
    expect(stolen.pathname).toBe('/api/login/callback');
    await thief.send(`${URLS.notes}/api/login/start`);
    expect((await thief.visit(stolen.href)).href).toBe(`${URLS.notes}/projects?${LOGIN_FAILED}=`);
    expect(await thief.who('notes')).toBeNull();
    // 盗もうとされた引換券は、本人でも、もう使えない。やり直せば入れる。
    await browser.visit(stolen.href);
    expect(await browser.who('notes')).toBeNull();

    const own = await stopAtCallback(browser);
    await browser.visit(own.href);
    expect(await browser.who('notes')).toBe(alice.uid);
    expect((await browser.visit(own.href)).searchParams.has(LOGIN_FAILED)).toBe(true);
  });

  it('ほかの人の引換券を踏まされても、その人としてログインすることはない', async () => {
    const [attacker, victim] = [new Browser(), new Browser()];
    await attacker.signIn(bob);
    const bait = await stopAtCallback(attacker);
    await victim.enter(alice);
    await victim.visit(bait.href);
    expect(await victim.who('notes')).toBe(alice.uid);
  });

  it('ログインを頼んでいないブラウザに届いた引換券は、使えずに消える', async () => {
    const [browser, other] = [new Browser(), new Browser()];
    await browser.signIn(alice);
    const own = await stopAtCallback(browser);
    expect((await other.visit(own.href)).searchParams.has(LOGIN_FAILED)).toBe(true);
    expect(await other.who('notes')).toBeNull();
    await browser.visit(own.href);
    expect(await browser.who('notes')).toBeNull();
  });

  it('引換券は1分で切れ、ほかの用途には使えない', async () => {
    const browser = new Browser();
    await browser.signIn(alice);
    const late = await stopAtCallback(browser);
    await database.pool.query(`update account.passes set expires_at = now()`);
    expect((await browser.visit(late.href)).searchParams.has(LOGIN_FAILED)).toBe(true);

    await browser.enter(alice);
    await browser.post('notes', '/session');
    const ticket = async () =>
      ((await (await browser.post('notes', '/sync/ticket')).json()) as SyncTicket).ticket;
    expect(await usePass(database.db, 'notes', await ticket())).toBeNull();
    const own = await ticket();
    expect(await usePass(database.db, 'sync', own)).toMatchObject({ uid: alice.uid });
    expect(await usePass(database.db, 'sync', own)).toBeNull();
  });

  it('戻り先に、ほかのサイトは指定できない', async () => {
    const browser = new Browser();
    await browser.signIn(alice);
    for (const to of [
      'https://evil.example',
      '//evil.example',
      '\\\\evil.example',
      'javascript:1',
    ]) {
      const back = await browser.visit(
        `${URLS.notes}/api/login/start?to=${encodeURIComponent(to)}`,
      );
      expect(back.origin, to).toBe(URLS.notes);
    }
    const authorize = `${URLS.account}/api/login/authorize`;
    const query = { product: 'notes', state: 'a.b', challenge: 'a'.repeat(43) };
    for (const wrong of [
      { product: 'account' },
      { product: 'x' },
      { state: '<' },
      { challenge: '' },
    ]) {
      const search = new URLSearchParams({ ...query, ...wrong });
      expect((await browser.send(`${authorize}?${search}`)).status).toBe(400);
    }
  });

  it('ほかのアドレスの画面からは呼べない。ほかの製品の画面からも呼べない', async () => {
    const browser = new Browser();
    await browser.enter(alice);
    await browser.post('notes', '/session');
    const create = (headers: Record<string, string>) =>
      browser.send(`${URLS.notes}/api/projects`, {
        method: 'POST',
        body: JSON.stringify({ name: '新しい' }),
        headers,
      });
    for (const headers of [
      { Origin: 'https://evil.example' },
      { Origin: URLS.account },
      { 'Sec-Fetch-Site': 'same-site' },
      { 'Sec-Fetch-Site': 'cross-site' },
    ]) {
      expect(await codeOf(await create(headers))).toEqual([403, 'forbidden']);
    }
    // 名乗らない画面も、別の人の画面も断る。
    for (const uid of ['', bob.uid]) {
      expect(await codeOf(await create({ [PERSON_HEADER]: uid }))).toEqual([
        401,
        'unauthenticated',
      ]);
    }
    expect((await create({})).status).toBe(201);
  });

  it('製品のログインでは、アカウントのことはできない。Accountのログインでは、ノートを読めない', async () => {
    const browser = new Browser();
    await browser.enter(alice);
    await browser.post('notes', '/session');
    for (const path of ['/account/withdrawal', '/login/devices', '/login/services']) {
      expect(await codeOf(await browser.send(`${URLS.notes}/api${path}`))).toEqual([
        404,
        'not_found',
      ]);
    }
    // 残高だけは、AIを頼む画面に出すので、どの製品からも読める。
    expect((await browser.send(`${URLS.notes}/api/account/balance`)).status).toBe(200);
    for (const path of ['/projects', '/login/start']) {
      expect(await codeOf(await browser.send(`${URLS.account}/api${path}`))).toEqual([
        404,
        'not_found',
      ]);
    }
    // cookieを入れ替えても、もう片方では使えない。
    const [notes, account] = [URLS.notes, URLS.account].map((url) => new URL(url).host);
    const moved = browser.cookies.get(String(notes))?.get('brainoid-login') ?? '';
    browser.cookies.get(String(account))?.set('brainoid-login', moved);
    expect(await browser.who('account')).toBeNull();
  });

  it('ファイルを見て片付けるのは、Driveの画面だけ。Driveのログインでは、ノートを読めない', async () => {
    const browser = new Browser();
    await browser.enter(alice);
    await browser.post('notes', '/session');
    await browser.visit(`${URLS.drive}/api/login/start?to=/`);
    expect(await browser.who('drive')).toBe(alice.uid);
    expect(await browser.get('drive', '/files')).toEqual({ files: [], next: null });
    expect(await codeOf(await browser.send(`${URLS.notes}/api/files`))).toEqual([404, 'not_found']);
    // 容量だけは、取り込む前に確かめるので、Notesからも読める。
    expect((await browser.send(`${URLS.notes}/api/files/use`)).status).toBe(200);
    for (const path of ['/projects', '/login/devices', '/account/withdrawal']) {
      expect(await codeOf(await browser.send(`${URLS.drive}/api${path}`))).toEqual([
        404,
        'not_found',
      ]);
    }
  });

  it('決めていないアドレスでは、動いているかだけを答える', async () => {
    const ask = async (path: string) => (await rawRequest(`https://x.run.app/api${path}`)).status;
    expect([await ask('/health'), await ask('/ready'), await ask('/config')]).toEqual([
      200, 200, 404,
    ]);
  });
});

describe('サービスでのログインを確かめる', () => {
  const signIn = async (token: string) => {
    const browser = new Browser();
    return browser.post('account', '/login', { token });
  };

  it.each([
    ['期限切れ', { exp: seconds(60) }],
    ['別のサービス宛て', { aud: 'other-project' }],
    ['別の発行元', { iss: 'https://securetoken.google.com/other-project' }],
    ['利用者番号なし', { sub: '' }],
  ])('%sの通行証は受け付けない', async (_, claims) => {
    expect(await codeOf(await signIn(await signToken(alice, claims)))).toEqual([
      401,
      'unauthenticated',
    ]);
  });

  it('別の鍵で署名されたもの、署名のないもの、壊れたものは受け付けない', async () => {
    const payload = Buffer.from(
      JSON.stringify({
        sub: alice.uid,
        email: alice.email,
        email_verified: true,
        iss: `https://securetoken.google.com/${PROJECT_ID}`,
        aud: PROJECT_ID,
        iat: seconds(0),
        auth_time: seconds(0),
        exp: seconds(-3600),
      }),
    ).toString('base64url');
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${payload}.`;
    for (const token of [await signToken(alice, {}, otherKey), unsigned, 'broken']) {
      expect((await signIn(token)).status).toBe(401);
    }
  });

  it('設定にないサービスでログインした人は、受け付けない', async () => {
    // 利用者の一覧を共用する、ほかの製品のログインの方法。
    for (const firebase of [
      { sign_in_provider: 'facebook.com' },
      { sign_in_provider: 'password' },
      { sign_in_provider: 'anonymous' },
      {},
      undefined,
    ]) {
      expect(await codeOf(await signIn(await signToken(alice, { firebase })))).toEqual([
        403,
        'provider_unavailable',
      ]);
    }
  });

  it('前に済ませたログインの通行証では、始められない', async () => {
    const old = await signToken(alice, { auth_time: seconds(600) });
    expect(await codeOf(await signIn(old))).toEqual([403, 'stale_sign_in']);
  });

  it('サービスを使えなくしたら、そのサービスでのログインも終わる', async () => {
    const octo: Person = { ...alice, provider: 'github.com' };
    const open = (api: ReturnType<typeof startApi>) =>
      call(octo, 'GET', '/projects', undefined, api);
    expect((await open(startApi({}))).status).toBe(403);
    expect((await open(startApi({}, { SIGN_IN_PROVIDERS: ['google'] }))).status).toBe(401);
  });

  it('画面が開くサービスを伝える', async () => {
    expect(await new Browser().get<SignInServices>('account', '/login/services')).toMatchObject({
      projectId: PROJECT_ID,
      providers: ['google', 'github'],
      emulatorUrl: null,
    });
  });
});

describe('ログアウトと、端末の一覧', () => {
  it.each(['notes', 'account'] as const)(
    '%sでログアウトすると、そのブラウザの、どの製品でも切れる',
    async (product) => {
      const [browser, other] = [new Browser(), new Browser()];
      await browser.enter(alice);
      await other.enter(alice);
      expect((await browser.delete(product, '/login')).status).toBe(204);
      expect([await browser.who('notes'), await browser.who('account')]).toEqual([null, null]);
      expect(await other.who('notes')).toBe(alice.uid);
      // ログインしていなくても、何度でもできる。
      expect((await browser.delete(product, '/login')).status).toBe(204);
    },
  );

  it('端末の一覧から、1つずつでも、ほかの全部でも切れる', async () => {
    const [phone, laptop, tablet, stranger] = [0, 1, 2, 3].map(() => new Browser()) as [
      Browser,
      Browser,
      Browser,
      Browser,
    ];
    for (const browser of [phone, laptop, tablet]) await browser.enter(alice);
    await stranger.enter(bob);
    const devices = () => phone.get<LoginDevice[]>('account', '/login/devices');
    const listed = await devices();
    expect(listed.map(({ name, isCurrent }) => [name, isCurrent])).toEqual([
      ['iPhoneのSafari', true],
      ['iPhoneのSafari', false],
      ['iPhoneのSafari', false],
    ]);
    // ほかの人のログインは切れない。
    const [theirs] = await stranger.get<LoginDevice[]>('account', '/login/devices');
    await phone.delete('account', `/login/devices/${theirs?.id}`);
    expect(await stranger.who('notes')).toBe(bob.uid);

    await phone.delete('account', `/login/devices/${listed[1]?.id}`);
    expect(await tablet.who('notes')).toBeNull();
    expect(await laptop.who('notes')).toBe(alice.uid);
    await phone.delete('account', '/login/devices');
    expect(await laptop.who('notes')).toBeNull();
    expect(await phone.who('notes')).toBe(alice.uid);
    expect(await devices()).toHaveLength(1);
  });

  it('同じブラウザで別の人がログインすると、前の人のログインは、どの製品でも切れる', async () => {
    const browser = new Browser();
    await browser.enter(alice);
    await browser.signIn(bob);
    expect([await browser.who('notes'), await browser.who('account')]).toEqual([null, bob.uid]);
  });
});

describe('ログインの続き', () => {
  const age = (column: string, interval: string) =>
    database.pool.query(`update account.logins set ${column} = now() - $1::interval`, [interval]);

  it('90日使わないか、1年たつと切れる。使うたびに延びる', async () => {
    const browser = new Browser();
    await browser.enter(alice);
    await age('seen_at', '89 days');
    expect(await browser.who('notes')).toBe(alice.uid);
    const { rows } = await database.pool.query(
      `select seen_at > now() - interval '1 minute' as fresh from account.logins`,
    );
    expect(rows).toEqual([{ fresh: true }]);
    await age('seen_at', '91 days');
    expect(await browser.who('notes')).toBeNull();
    await age('seen_at', '0 days');
    await age('created_at', '366 days');
    expect(await browser.who('notes')).toBeNull();
  });

  it('取り返しのつかない操作の前は、同じ人がログインし直す', async () => {
    const browser = new Browser();
    await browser.enter(alice);
    await browser.post('account', '/session');
    await age('signed_in_at', '10 minutes');
    const withdraw = () => browser.delete('account', '/account');
    expect(await codeOf(await withdraw())).toEqual([403, 'stale_sign_in']);
    const again = async (who: Person) =>
      browser.post('account', '/login/again', { token: await signToken(who) });
    expect(await codeOf(await again(bob))).toEqual([403, 'forbidden']);
    expect(await codeOf(await withdraw())).toEqual([403, 'stale_sign_in']);
    expect((await again(alice)).status).toBe(204);
    expect((await withdraw()).status).toBe(204);
    // 退会すると、どの端末の、どの製品のログインも消える。
    expect([await browser.who('notes'), await browser.who('account')]).toEqual([null, null]);
    expect((await database.pool.query('select 1 from account.logins')).rows).toEqual([]);
  });

  it('つないだサービスが変わると、ほかの端末のログインにも伝わる', async () => {
    const octo: Person = { ...alice, provider: 'github.com' };
    const [phone, laptop] = [new Browser(), new Browser()];
    await phone.enter(octo);
    await laptop.enter(octo);
    const emailOn = async (browser: Browser) =>
      (await browser.get<LoginState>('notes', '/login')).person?.email;
    expect(await emailOn(phone)).toBeNull();
    const token = await signToken(alice);
    expect((await laptop.post('account', '/login/again', { token })).status).toBe(204);
    expect(await emailOn(phone)).toBe(alice.email);
    expect((await ((await phone.post('notes', '/session')).json() as Promise<Me>)).email).toBe(
      alice.email,
    );
  });

  it('切れたログインと、登録しないまま離れた人の情報は、1日1回の掃除で消える', async () => {
    const [member, stranger, idle] = [new Browser(), new Browser(), new Browser()];
    await member.enter(alice);
    await member.post('notes', '/session');
    await stranger.enter(bob);
    await age('created_at', '2 days');
    await idle.enter(alice);
    await database.pool.query(
      `update account.logins set seen_at = now() - interval '91 days'
       where id = (select id from account.logins order by created_at desc limit 1)`,
    );
    expect(await purgeExpired(database.db)).toMatchObject({ logins: 2 });
    const { rows } = await database.pool.query('select uid from account.logins');
    expect(rows).toEqual([{ uid: alice.uid }]);
    expect(await member.who('notes')).toBe(alice.uid);
  });
});
