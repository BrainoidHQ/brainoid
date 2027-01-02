import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { AppError } from './errors.ts';

export const MAX_BODY_BYTES = 64 * 1024;

export const limitBody = (maxSize: number) =>
  bodyLimit({
    maxSize,
    onError: () => {
      throw new AppError('too_large', '送られた内容が大きすぎます');
    },
  });

/** 送られてきたものを、形を確かめてから受け取る。 */
export async function readJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
  const value: unknown = await c.req.json().catch((error: unknown) => {
    if (error instanceof AppError) throw error;
    throw new AppError('bad_request', '送られた内容を読み取れません');
  });
  return check(schema, value);
}

/** URLの「?」の後ろを、形を確かめてから受け取る。 */
export const readQuery = <T extends z.ZodType>(c: Context, schema: T): z.output<T> =>
  check(schema, c.req.query());

function check<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new AppError(
    'bad_request',
    result.error.issues[0]?.message ?? '入力内容を確認してください',
  );
}

export function readId(value: string): string {
  const result = z.uuid().safeParse(value);
  if (!result.success) throw new AppError('not_found', '見つかりません');
  return result.data;
}

const skipSchema = z.coerce.number().int().min(0).max(10_000).catch(0);
/** 一覧を、いくつ飛ばして読むか。 */
export const readSkip = (c: Context) => skipSchema.parse(c.req.query('skip'));
