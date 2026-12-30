import { NO_FACTS, type PageFacts, PROPERTY_VALUE_MAX } from '@brainoid/contract';
import { describe, expect, it } from 'vitest';
import { formatPageFile, readPageFile } from '../src/index.ts';

const FACTS: PageFacts = {
  type: '本',
  properties: [
    { name: '著者', values: ['[[宮沢賢治]]', '[[藤原嘉藤治]]'] },
    { name: '読んだ日', values: ['2024-05-01'] },
    { name: 'URL', values: ['https://example.com/?a=1#b'] },
    { name: '貸し出し中', values: ['true'] },
    { name: "it's #1", values: ['"引用": \\ [a, b]'] },
    { name: '訳者', values: [] },
  ],
};

describe('書き出したファイル', () => {
  it('種類と欄を先頭に付け、読み込むと元に戻る', () => {
    const page = { title: '銀河鉄道の夜', kind: 'class', facts: FACTS, markdown: '感想' } as const;
    const file = formatPageFile(page);
    expect(file).toBe(`---
kind: class
type: 本
著者:
  - "[[宮沢賢治]]"
  - "[[藤原嘉藤治]]"
読んだ日: 2024-05-01
URL: "https://example.com/?a=1#b"
貸し出し中: "true"
"it's #1": "\\"引用\\": \\\\ [a, b]"
訳者:
---

# 銀河鉄道の夜

感想
`);
    const rest = '# 銀河鉄道の夜\n\n感想\n';
    expect(readPageFile(file)).toEqual({ kind: 'class', facts: FACTS, rest });
    expect(readPageFile(file.replaceAll('\n', '\r\n'))).toMatchObject({
      kind: 'class',
      facts: FACTS,
    });
  });

  it('ただのページには、何も付けない', () => {
    const file = formatPageFile({ title: 'メモ', kind: 'page', facts: NO_FACTS, markdown: 'あ' });
    expect(file).toBe('# メモ\n\nあ\n');
    expect(readPageFile(file)).toEqual({ kind: 'page', facts: NO_FACTS, rest: file });
  });

  it('「kind」という名前のプロパティを、種類と取り違えない', () => {
    const facts = { type: null, properties: [{ name: 'kind', values: ['agent'] }] };
    const file = formatPageFile({ title: 'a', kind: 'page', facts, markdown: '' });
    expect(readPageFile(file)).toMatchObject({ kind: 'page', facts });
  });

  it('ほかの道具が書いた項目も、欄になる', () => {
    const text = `---
title: 'it''s'
tags: [本, "a, b"]
up: [[目次]]
aliases:
- 夜
date: 2024-05-01
empty: []
---
あ`;
    expect(readPageFile(text)).toEqual({
      kind: 'page',
      facts: {
        type: null,
        properties: [
          { name: 'title', values: ["it's"] },
          { name: 'tags', values: ['本', 'a, b'] },
          { name: 'up', values: ['[[目次]]'] },
          { name: 'aliases', values: ['夜'] },
          { name: 'date', values: ['2024-05-01'] },
          { name: 'empty', values: [] },
        ],
      },
      rest: 'あ',
    });
  });

  it.each([
    '---\na:\n  b: 1\n---\nあ',
    '---\na: |\n  長い文\n---\nあ',
    '---\n- a\n---\nあ',
    '---\ntype: [a, b]\n---\nあ',
    '---\nただの文\n---\nあ',
    '---\n\n---\nあ',
    '---\nあ',
    'kind: agent',
    `---\na: ${'長'.repeat(PROPERTY_VALUE_MAX + 1)}\n---\nあ`,
    '---\ntype: "[a"\n---\nあ',
  ])('読み取れないものは、文章として残す：%j', (text) => {
    expect(readPageFile(text)).toEqual({ kind: 'page', facts: NO_FACTS, rest: text });
  });
});
