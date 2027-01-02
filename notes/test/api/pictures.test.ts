import { createServer, get as getPlain, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { findPicture } from '@brainoid/notes-worker';
import { isOpenable } from '@brainoid/shared-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isPublicAddress } from '../../../shared/server/src/public-fetch.ts';
import { decode, readPicture } from '../../worker/src/pictures.ts';

/** 外部のサイトの代わりに、手元のサーバーが答える。宛先の番号の確かめは、別に試す。 */
let server: Server;
const asked: string[] = [];
let isReal = false;
vi.mock('node:https', async (original) => {
  const real = await original<typeof import('node:https')>();
  return {
    ...real,
    get(url: URL, options: object, onResponse: () => void) {
      if (isReal) return real.get(url, options as never, onResponse);
      asked.push(url.href);
      const { port } = server.address() as AddressInfo;
      const { lookup: _, agent: __, ...rest } = options as Record<string, unknown>;
      const path = `/${url.hostname}${url.pathname}`;
      return getPlain({ ...rest, host: '127.0.0.1', port, path }, onResponse);
    },
  };
});

const html = (head: string) => ({ type: 'text/html; charset=utf-8', body: `<head>${head}</head>` });
const PAGES: Record<string, { type?: string; body?: string | Buffer; to?: string }> = {
  '/books.example/1': html(
    '<title>別の題</title><meta property="og:title" content="銀河鉄道の夜 &amp; 他"><meta property="og:image" content="/cover.jpg?a=1&amp;b=2">',
  ),
  '/books.example/cover.jpg': { type: 'image/jpeg', body: 'x' },
  '/books.example/moved': { to: 'https://books.example/1' },
  '/books.example/loop': { to: '/loop' },
  '/books.example/inside': { to: 'https://10.0.0.1/' },
  '/books.example/plain': { to: 'http://books.example/1' },
  '/books.example/gone': html('<meta property="og:image" content="/none.jpg">'),
  '/books.example/page': html('<meta property="og:image" content="/1">'),
  '/books.example/none': html('<title>何もない</title>'),
  '/books.example/pdf': { type: 'application/pdf', body: 'x' },
};

beforeAll(async () => {
  server = createServer((request, response) => {
    const page = PAGES[(request.url ?? '').split('?')[0] ?? ''];
    if (!page) response.writeHead(404).end();
    else if (page.to) response.writeHead(302, { Location: page.to }).end();
    else response.writeHead(200, { 'Content-Type': page.type }).end(page.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterAll(() => server.close());

const find = (url: string) => findPicture(url, new AbortController().signal);

describe('ページが示す画像を見つける', () => {
  const found = { url: 'https://books.example/cover.jpg?a=1&b=2', title: '銀河鉄道の夜 & 他' };

  it('紹介用の画像と題を返す。移った先のページでも読む', async () => {
    expect(await find('https://books.example/1')).toEqual(found);
    expect(await find('https://books.example/moved')).toEqual(found);
  });

  it.each(['gone', 'page', 'none', 'pdf', 'loop', 'missing'])(
    '画像がないか、開けなければ、何も返さない：%s',
    async (path) => {
      expect(await find(`https://books.example/${path}`)).toBeNull();
    },
  );

  it('転送された先が、内側の宛先やhttpなら、つながない', async () => {
    asked.length = 0;
    expect(await find('https://books.example/inside')).toBeNull();
    expect(await find('https://books.example/plain')).toBeNull();
    expect(asked).toEqual(['https://books.example/inside', 'https://books.example/plain']);
  });

  it('名前を引いた先が手元のサーバーなら、つながない', async () => {
    isReal = true;
    try {
      let count = 0;
      const local = createServer(() => count++).listen(0, '127.0.0.1');
      expect(await find('https://localhost/')).toBeNull();
      expect(count).toBe(0);
      local.close();
    } finally {
      isReal = false;
    }
  });

  it('止められたら、見つからなかったことにはしない', async () => {
    await expect(findPicture('https://books.example/1', AbortSignal.abort())).rejects.toThrow();
  });
});

describe('つないでよい宛先', () => {
  it.each(['93.184.216.34', '2606:4700::6810:84e5'])('公開された番号：%s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.31.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a00:1',
    '2002:7f00:1::',
    '2001:db8::1',
    'localhost',
  ])('公開されていない番号：%s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    'http://example.com/',
    'https://example.com:8443/',
    'https://user@example.com/',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://2130706433/',
    'https://0x7f.1/',
    'file:///etc/passwd',
  ])('開かないURL：%s', (url) => {
    expect(isOpenable(new URL(url))).toBe(false);
  });
});

describe('印を読む', () => {
  const page = new URL('https://books.example/1');
  const read = (head: string) => readPicture(head, page)?.url ?? null;

  it('属性の順や引用符が違っても読む。httpの画像は、httpsにする', () => {
    expect(read("<meta content='http://img.example/a.png' property='og:image' />")).toBe(
      'https://img.example/a.png',
    );
    expect(read('<META NAME=twitter:image CONTENT=//img.example/b.png>')).toBe(
      'https://img.example/b.png',
    );
  });

  it('画像の書き方の記号とぶつかる文字は、置き換える', () => {
    expect(read('<meta property="og:image" content="/a_(1).png">')).toBe(
      'https://books.example/a_%281%29.png',
    );
  });

  it.each(['data:image/png;base64,AAAA', 'javascript:alert(1)', 'https://10.0.0.1/a.png', ''])(
    '使えない画像は、ないものとする：%s',
    (url) => {
      expect(read(`<meta property="og:image" content="${url}">`)).toBeNull();
    },
  );

  it.each([
    ['閉じていない印', '<meta '],
    ['閉じていない題', '<title'],
    ['長い名前', 'a', '<meta '],
    ['名前と空白', 'a ', '<meta '],
    ['閉じていない引用符', "a='", '<meta '],
    ['空白', ' ', '<meta a'],
  ])('読みにくく作られたページでも、すぐに終わる：%s', (_, unit, before = '') => {
    const hostile = `${before}${unit.repeat(500_000 / unit.length)}>`;
    const start = performance.now();
    expect(read(hostile)).toBeNull();
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it('UTF-8でないページの題も読む', () => {
    const bytes = Buffer.concat([
      Buffer.from('<meta charset="Shift_JIS"><title>'),
      Buffer.from([0x8b, 0xe2, 0x89, 0xcd]),
      Buffer.from('</title><meta property="og:image" content="/a.png">'),
    ]);
    expect(readPicture(decode(bytes, 'text/html'), page)?.title).toBe('銀河');
  });
});
