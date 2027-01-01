import type { Context } from 'hono';
import { z } from 'zod';
import { AppError } from './errors.ts';

/** 送られてきたものを、形を確かめてから受け取る。 */
export async function readJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
  const value: unknown = await c.req.json().catch((error: unknown) => {
    if (error instanceof AppError) throw error;
    throw new AppError('bad_request', '送られた内容を読み取れません');
  });
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new AppError('bad_request', result.error.issues[0]?.message ?? '入力を確かめてください');
}

export function readId(value: string): string {
  const result = z.uuid().safeParse(value);
  if (!result.success) throw new AppError('not_found', '見つかりません');
  return result.data;
}
