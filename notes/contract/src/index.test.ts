import { usernameSchema } from '@brainoid/account-contract';
import { describe, expect, it } from 'vitest';
import { createProjectSchema, noteTitleSchema, slugSchema, updateProjectSchema } from './index.ts';

describe('slugSchema', () => {
  it.each(['abc', 'my-notes', '2026', `a${'b'.repeat(30)}c`, 'admin', 'projects'])(
    '%s は使える',
    (slug) => {
      expect(slugSchema.safeParse(slug).success).toBe(true);
    },
  );

  it.each(['ab', '-abc', 'abc-', 'ABC', '日本語', 'a_b', `a${'b'.repeat(31)}c`])(
    '%s は使えない',
    (slug) => {
      expect(slugSchema.safeParse(slug).success).toBe(false);
    },
  );
});

describe('usernameSchema', () => {
  it.each([
    'alice',
    'Alice_2',
    'Алиса',
    'ありす',
    '山田-太郎',
    '佐々木',
    'スター',
    'が'.normalize('NFD'),
  ])('%s は使える', (name) => {
    expect(usernameSchema.safeParse(name).success).toBe(true);
  });

  it.each([
    ['空白', 'a b'],
    ['かっこ', 'a]b'],
    ['点', 'a.icon'],
    ['見えない文字', 'alice\u200b'],
    ['見えない文字だけ', '\u3164'],
    ['AIの名前', 'ＡＩ'],
    ['英数字のあとに日本語', 'ai太郎'],
    ['英字に似たキリル文字の混ざった名前', '\u0430lice'],
    ['31文字', 'a'.repeat(31)],
  ])('%sは使えない', (_, name) => {
    expect(usernameSchema.safeParse(name).success).toBe(false);
  });
});

describe('noteTitleSchema', () => {
  it.each(['A/B', '／etc/hosts', 'icon', '.icon', 'ロゴ．icon', 'ロゴ.icon の案', '日記 @AI'])(
    '%s は使える',
    (title) => {
      expect(noteTitleSchema.safeParse(title).success).toBe(true);
    },
  );

  it.each([
    '/etc/hosts の書き方',
    ' /etc',
    '/',
    'ロゴ.icon',
    'ロゴ.icon ',
    'a[b',
    'a]b',
    '..',
    ' ',
  ])('%s は使えない', (title) => {
    expect(noteTitleSchema.safeParse(title).success).toBe(false);
  });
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
