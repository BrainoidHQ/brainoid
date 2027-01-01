import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Upload } from '@brainoid/contract';
import { type Context, Hono } from 'hono';
import { type FileSource, type FileStorage, LINK_SECONDS, UPLOAD_SECONDS } from './storage.ts';

/** 手元と試験で使う、このPCの中の置き場。Cloud Storageと同じように、期限つきのURLで送り、開く。本番では使えない。 */
export class LocalStorage implements FileStorage {
  private readonly root: string;
  /** 起動するたびに変わる。前に渡したURLは、使えなくなる。 */
  private readonly secret = randomBytes(32);

  private readonly base: string;

  /** baseは、routes() を置いたところ。 */
  constructor(root: string, base: string) {
    this.root = resolve(root);
    this.base = base;
  }

  async uploadTo(key: string, { type, size }: { type: string; size: number }): Promise<Upload> {
    const url = this.sign({ method: 'PUT', key, size, until: after(UPLOAD_SECONDS) });
    return { url, headers: { 'content-type': type } };
  }

  async linkTo(key: string): Promise<string> {
    return this.sign({ method: 'GET', key, size: 0, until: after(LINK_SECONDS) });
  }

  async sizeOf(key: string): Promise<number | null> {
    return (await stat(this.pathOf(key)).catch(() => null))?.size ?? null;
  }

  async sourceOf(key: string): Promise<FileSource> {
    return { path: this.pathOf(key), headers: {} };
  }

  async remove(key: string): Promise<void> {
    await rm(this.pathOf(key), { force: true });
  }

  /** 送り先と、開けるURLの先。 */
  routes(): Hono {
    return new Hono()
      .put('/:ticket', async (c) => {
        const ticket = this.read(c.req.param('ticket'), 'PUT');
        const body = c.req.raw.body;
        if (!ticket || !body) return c.body(null, 403);
        const path = this.pathOf(ticket.key);
        if (await this.sizeOf(ticket.key)) return c.body(null, 412);
        await mkdir(dirname(path), { recursive: true });
        // 途中で切れたものを、届いたことにしない。
        const partial = `${path}.part`;
        await pipeline(Readable.fromWeb(body as never), createWriteStream(partial));
        if ((await stat(partial)).size !== ticket.size) {
          await rm(partial);
          return c.body(null, 400);
        }
        await rename(partial, path);
        return c.body(null, 200);
      })
      .get('/:ticket', async (c) => {
        const ticket = this.read(c.req.param('ticket'), 'GET');
        const size = ticket && (await this.sizeOf(ticket.key));
        return ticket && size ? send(c, this.pathOf(ticket.key), size) : c.body(null, 404);
      });
  }

  private pathOf(key: string): string {
    const path = resolve(this.root, key);
    if (!path.startsWith(`${this.root}/`)) throw new Error('置き場の外は指せません');
    return path;
  }

  private sign(ticket: Ticket): string {
    const text = Buffer.from(JSON.stringify(ticket)).toString('base64url');
    return `${this.base}/${text}.${this.seal(text).toString('base64url')}`;
  }

  private seal(text: string): Buffer {
    return createHmac('sha256', this.secret).update(text).digest();
  }

  private read(value: string, method: Ticket['method']): Ticket | null {
    const [text = '', seal = ''] = value.split('.');
    const [given, wanted] = [Buffer.from(seal, 'base64url'), this.seal(text)];
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
    const ticket = JSON.parse(Buffer.from(text, 'base64url').toString()) as Ticket;
    return ticket.method === method && ticket.until > Date.now() ? ticket : null;
  }
}

interface Ticket {
  method: 'GET' | 'PUT';
  key: string;
  size: number;
  until: number;
}

const after = (seconds: number) => Date.now() + seconds * 1000;

/** 再生する位置を変えると、画面は、途中からの分だけを頼んでくる。 */
function send(c: Context, path: string, size: number): Response {
  const [, from, to] = c.req.header('Range')?.match(/^bytes=(\d+)-(\d*)$/) ?? [];
  const start = Number(from ?? 0);
  const end = Math.min(to ? Number(to) : size - 1, size - 1);
  if (start > end) return c.body(null, 416);
  const stream = Readable.toWeb(
    createReadStream(path, { start, end }),
  ) as unknown as ReadableStream;
  return c.body(stream, from === undefined ? 200 : 206, {
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    'Content-Type': 'application/octet-stream',
    ...(from === undefined ? {} : { 'Content-Range': `bytes ${start}-${end}/${size}` }),
  });
}
