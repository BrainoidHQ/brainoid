import { createHash, createVerify, generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudStorage } from '../src/cloud.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const requests: { url: string; method?: string }[] = [];
const answers: { status: number; data?: unknown }[] = [];
const storage = new CloudStorage('my-bucket', {
  getCredentials: async () => ({ client_email: 'api@my-project.iam.gserviceaccount.com' }),
  getAccessToken: async () => 'token',
  sign: async (text: string) => sign('sha256', Buffer.from(text), privateKey).toString('base64'),
  request: async (request: never) => {
    requests.push(request);
    return answers.shift() ?? { status: 204 };
  },
} as never);

beforeEach(() => {
  requests.length = 0;
  vi.useFakeTimers({ now: new Date('2027-01-05T05:06:07.890Z') });
});
afterEach(() => vi.useRealTimers());

/** Cloud Storageがするのと同じように、URLとヘッダーから署名を確かめる。 */
function isSigned(method: string, address: string, headers: Record<string, string>): boolean {
  const url = new URL(address);
  const signature = url.searchParams.get('X-Goog-Signature') ?? '';
  const query = url.search.slice(1).replace(/&X-Goog-Signature=.*/, '');
  const all: Record<string, string> = { ...headers, host: url.host };
  const names = Object.keys(all).sort();
  const request = [
    method,
    url.pathname,
    query,
    ...names.map((name) => `${name}:${all[name]}`),
    '',
    names.join(';'),
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const text = [
    'GOOG4-RSA-SHA256',
    url.searchParams.get('X-Goog-Date'),
    '20270105/auto/storage/goog4_request',
    createHash('sha256').update(request).digest('hex'),
  ].join('\n');
  return createVerify('sha256').update(text).verify(publicKey, signature, 'hex');
}

describe('Cloud Storageの、期限つきのURL', () => {
  it('送り先は、伝えた種類と大きさのものを、1度だけ受け取る', async () => {
    const { url, headers } = await storage.uploadTo('project/file', { type: 'audio/mp4', size: 9 });
    expect(headers).toEqual({
      'content-type': 'audio/mp4',
      'x-goog-content-length-range': '9,9',
      'x-goog-if-generation-match': '0',
    });
    const { origin, pathname, searchParams } = new URL(url);
    expect(origin + pathname).toBe('https://storage.googleapis.com/my-bucket/project/file');
    expect(searchParams.get('X-Goog-Date')).toBe('20270105T050607Z');
    expect(searchParams.get('X-Goog-Expires')).toBe('3600');
    expect(searchParams.get('X-Goog-SignedHeaders')).toBe(
      'content-type;host;x-goog-content-length-range;x-goog-if-generation-match',
    );
    expect(isSigned('PUT', url, headers)).toBe(true);
    expect(isSigned('PUT', url, { ...headers, 'x-goog-content-length-range': '9,99' })).toBe(false);
  });

  it('開くURLは、10分だけ使える', async () => {
    const url = await storage.linkTo('project/file', { type: 'image/png' });
    expect(new URL(url).searchParams.get('X-Goog-Expires')).toBe('600');
    expect(isSigned('GET', url, {})).toBe(true);
  });

  it('保存するURLは、ファイルの名前も決める', async () => {
    const url = await storage.linkTo('project/file', { type: 'image/png', saveAs: "猫's (1).png" });
    expect(new URL(url).searchParams.get('response-content-disposition')).toBe(
      "attachment; filename*=UTF-8''%E7%8C%AB%27s%20%281%29.png",
    );
    expect(isSigned('GET', url, {})).toBe(true);
  });
});

describe('Cloud Storageの中身', () => {
  it('届いた大きさを読み、なければnullを返す', async () => {
    answers.push({ status: 200, data: { size: '9' } }, { status: 404 });
    expect(await storage.sizeOf('project/file')).toBe(9);
    expect(await storage.sizeOf('project/file')).toBeNull();
    expect(requests[0]?.url).toBe(
      'https://storage.googleapis.com/storage/v1/b/my-bucket/o/project%2Ffile?fields=size',
    );
  });

  it('消す', async () => {
    await storage.remove('project/file');
    expect(requests).toMatchObject([{ method: 'DELETE' }]);
  });
});
