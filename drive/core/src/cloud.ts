import { createHash } from 'node:crypto';
import type { Upload } from '@brainoid/drive-contract';
import { GoogleAuth } from 'google-auth-library';
import {
  attachment,
  encodeStrictly,
  type FileSource,
  type FileStorage,
  LINK_SECONDS,
  type LinkedFile,
  UPLOAD_SECONDS,
} from './storage.ts';

const HOST = 'storage.googleapis.com';
export const STORAGE_ORIGIN = `https://${HOST}`;
const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const ALGORITHM = 'GOOG4-RSA-SHA256';

/** 使うところだけ。試験で差し替える。 */
type Auth = Pick<GoogleAuth, 'request' | 'sign' | 'getCredentials' | 'getAccessToken'>;

/**
 * Google CloudのCloud Storage。
 *
 * 画面には、期限つきのURLだけを渡す。鍵は持たず、サービスアカウントとしてGoogleに署名してもらう。
 * 署名の作り方：https://docs.cloud.google.com/storage/docs/access-control/signing-urls-manually
 */
export class CloudStorage implements FileStorage {
  private readonly bucket: string;
  private readonly auth: Auth;

  constructor(bucket: string, auth: Auth = new GoogleAuth({ scopes: SCOPE })) {
    this.bucket = bucket;
    this.auth = auth;
  }

  async uploadTo(key: string, { type, size }: { type: string; size: number }): Promise<Upload> {
    const headers = {
      'content-type': type,
      // 伝えた大きさと違うものは、Cloud Storageが断る。
      'x-goog-content-length-range': `${size},${size}`,
      // 一度届いたものを、あとから別の中身に入れ替えさせない。
      'x-goog-if-generation-match': '0',
    };
    return { url: await this.sign('PUT', key, UPLOAD_SECONDS, headers), headers };
  }

  linkTo(key: string, { saveAs }: LinkedFile): Promise<string> {
    return this.sign('GET', key, LINK_SECONDS, {}, saveAs);
  }

  async sizeOf(key: string): Promise<number | null> {
    const { status, data } = await this.auth.request<{ size?: string }>({
      url: `${this.objectUrl(key)}?fields=size`,
      validateStatus: isFoundOrMissing,
    });
    return status === 404 ? null : Number(data.size);
  }

  async sourceOf(key: string): Promise<FileSource> {
    return {
      path: STORAGE_ORIGIN + this.pathOf(key),
      headers: { Authorization: `Bearer ${await this.auth.getAccessToken()}` },
    };
  }

  async read(key: string): Promise<ReadableStream<Uint8Array>> {
    const { path, headers } = await this.sourceOf(key);
    const response = await fetch(path, { headers });
    if (response.ok && response.body) return response.body;
    throw new Error(`Cloud Storageが ${response.status} を返しました`);
  }

  async remove(key: string): Promise<void> {
    await this.auth.request({
      url: this.objectUrl(key),
      method: 'DELETE',
      validateStatus: isFoundOrMissing,
    });
  }

  private objectUrl(key: string): string {
    return `${STORAGE_ORIGIN}/storage/v1/b/${this.bucket}/o/${encodeURIComponent(key)}`;
  }

  private pathOf(key: string): string {
    return `/${this.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  }

  private async sign(
    method: 'GET' | 'PUT',
    key: string,
    seconds: number,
    headers: Record<string, string> = {},
    saveAs?: string,
  ): Promise<string> {
    const { client_email: account } = await this.auth.getCredentials();
    if (!account) throw new Error('URLに署名する、サービスアカウントがありません');
    const time = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
    const scope = `${time.slice(0, 8)}/auto/storage/goog4_request`;
    const signed = Object.entries({ ...headers, host: HOST }).toSorted(([a], [b]) =>
      a < b ? -1 : 1,
    );
    const names = signed.map(([name]) => name).join(';');
    // 名前の順に並べる。署名するときと同じ並びと書き方でないと、断られる。
    const query = [
      ['X-Goog-Algorithm', ALGORITHM],
      ['X-Goog-Credential', `${account}/${scope}`],
      ['X-Goog-Date', time],
      ['X-Goog-Expires', String(seconds)],
      ['X-Goog-SignedHeaders', names],
      ...(saveAs === undefined ? [] : [['response-content-disposition', attachment(saveAs)]]),
    ]
      .map(([name = '', value = '']) => `${name}=${encodeStrictly(value)}`)
      .join('&');
    const path = this.pathOf(key);
    const request = [
      method,
      path,
      query,
      ...signed.map(([name, value]) => `${name}:${value}`),
      '',
      names,
      'UNSIGNED-PAYLOAD',
    ].join('\n');
    const digest = createHash('sha256').update(request).digest('hex');
    const signature = await this.auth.sign([ALGORITHM, time, scope, digest].join('\n'));
    return `${STORAGE_ORIGIN}${path}?${query}&X-Goog-Signature=${Buffer.from(signature, 'base64').toString('hex')}`;
  }
}

const isFoundOrMissing = (status: number) => (status >= 200 && status < 300) || status === 404;
