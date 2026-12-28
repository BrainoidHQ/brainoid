import { describe, expect, it } from 'vitest';
import { createProjectSchema, slugSchema, updateProjectSchema } from './index.ts';

describe('slugSchema', () => {
  it.each(['abc', 'my-notes', '2026', `a${'b'.repeat(30)}c`])('%s は使える', (slug) => {
    expect(slugSchema.safeParse(slug).success).toBe(true);
  });

  it.each(['ab', '-abc', 'abc-', 'ABC', '日本語', 'a_b', `a${'b'.repeat(31)}c`, 'api', 'invite'])(
    '%s は使えない',
    (slug) => {
      expect(slugSchema.safeParse(slug).success).toBe(false);
    },
  );
});

describe('プロジェクトの入力', () => {
  it('前後の空白を落とす', () => {
    expect(createProjectSchema.parse({ name: '  読書メモ  ' })).toEqual({ name: '読書メモ' });
  });

  it('空白だけの名前は受け取らない', () => {
    expect(createProjectSchema.safeParse({ name: '   ' }).success).toBe(false);
  });

  it('知らない項目や、中身のない変更は受け取らない', () => {
    expect(createProjectSchema.safeParse({ name: 'a', role: 'owner' }).success).toBe(false);
    expect(updateProjectSchema.safeParse({}).success).toBe(false);
  });
});
