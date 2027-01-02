import { NO_FACTS, type NoteFacts, PROPERTY_VALUE_MAX } from '@brainoid/notes-contract';
import { describe, expect, it } from 'vitest';
import {
  formatIndexFile,
  formatNoteFile,
  isIndexFile,
  noteFileName,
  readNoteFile,
} from '../src/index.ts';

const FACTS: NoteFacts = {
  type: '本',
  properties: [
    { name: '著者', values: ['[[宮沢賢治]]', '[[藤原嘉藤治]]（編）'] },
    { name: '読んだ日', values: ['2024-05-01'] },
    { name: 'URL', values: ['https://example.com/?a=1#b'] },
    { name: '貸し出し中', values: ['true'] },
    { name: "it's #1", values: ['"引用": \\ [a, b]'] },
    { name: '訳者', values: [] },
  ],
};

const find = (title: string) => ({ title, file: noteFileName(title) });
const format = (note: Partial<Parameters<typeof formatNoteFile>[0]>) =>
  formatNoteFile(
    {
      title: 'メモ',
      kind: 'note',
      facts: NO_FACTS,
      markdown: '',
      isProvisional: false,
      writer: null,
      updatedAt: new Date('2026-12-30T07:00:00Z'),
      ...note,
    },
    find,
  );
const withProperty = (name: string, ...values: string[]): NoteFacts => ({
  type: null,
  properties: [{ name, values }],
});

describe('書き出したファイル', () => {
  it('OKFの形で書き、読み込むと元に戻る', () => {
    const note = { title: '銀河鉄道の夜', kind: 'class', facts: FACTS } as const;
    const markdown = '\n# 感想\n[[ジョバンニ]]の話';
    const file = format({ ...note, markdown, writer: { kind: 'human', username: 'alice' } });
    expect(file).toBe(`---
type: 本
title: 銀河鉄道の夜
x-brainoid-kind: class
著者:
  - "[[宮沢賢治]]"
  - "[[藤原嘉藤治]]（編）"
読んだ日: 2024-05-01
URL: "https://example.com/?a=1#b"
貸し出し中: "true"
"it's #1": "\\"引用\\": \\\\ [a, b]"
訳者:
generated: { by: "human:alice", at: "2026-12-30T07:00:00.000Z" }
---


# 感想
[ジョバンニ](ジョバンニ.md)の話

# プロパティ

- 著者: [宮沢賢治](宮沢賢治.md)、[藤原嘉藤治](藤原嘉藤治.md)（編）
`);
    expect(readNoteFile(file)).toEqual({ ...note, rest: markdown });
    expect(readNoteFile(file.replaceAll('\n', '\r\n'))).toEqual({ ...note, rest: markdown });
    // 欄から作った文章を人が書き換えていたら、消さない。
    const edited = readNoteFile(file.replace('（編）\n', '（編）と、ほか\n'));
    expect(edited.rest).toContain('- 著者: [[宮沢賢治]]、[[藤原嘉藤治]]（編）と、ほか');
  });

  it('入れた画像は、一緒に書き出したファイルを指す', () => {
    const url = '/files/0198c0de-0000-7000-8000-00000000000a';
    const file = formatNoteFile(
      {
        title: 'メモ',
        kind: 'note',
        facts: withProperty('表紙', `![](${url})`),
        markdown: `![図](${url})`,
        isProvisional: false,
        writer: null,
        updatedAt: new Date('2026-12-30T07:00:00Z'),
      },
      find,
      () => 'files/図.png',
    );
    expect(file).toContain('\n表紙: "![](files/図.png)"\n');
    expect(file).toContain('\n\n![図](files/図.png)\n');
  });

  it('型のないノートのtypeには、種類の名前を入れ、読み込むと、型なしに戻る', () => {
    for (const [kind, type] of [
      ['note', 'ノート'],
      ['agent', 'エージェント'],
      ['class', 'クラス'],
    ] as const) {
      const file = format({ kind });
      expect(file).toContain(`type: ${type}\n`);
      expect(readNoteFile(file)).toEqual({ title: 'メモ', kind, facts: NO_FACTS, rest: '' });
      const facts = { type, properties: [] };
      expect(readNoteFile(format({ kind, facts }))).toMatchObject({ kind, facts });
    }
  });

  it('OKFが意味を決めた名前のプロパティは、名前を変えて書き、読み込むと元に戻る', () => {
    for (const name of ['status', 'Title', 'generated', 'x-brainoid-kind', 'Tags']) {
      const facts = withProperty(name, '完了');
      const file = format({ facts });
      expect(file).toContain(`\nx-brainoid-${name}: 完了\n`);
      expect(readNoteFile(file).facts).toEqual(facts);
    }
    const kind = withProperty('kind', 'agent');
    expect(readNoteFile(format({ facts: kind }))).toMatchObject({ kind: 'note', facts: kind });
  });

  it('tagsとdescriptionは、OKFの項目としても読める形で書く', () => {
    const facts = {
      type: null,
      properties: [
        { name: 'tags', values: ['2024'] },
        { name: 'description', values: ['一言'] },
      ],
    };
    const file = format({ facts });
    expect(file).toContain('\ntags:\n  - "2024"\ndescription: 一言\n');
    expect(readNoteFile(file).facts).toEqual(facts);
    expect(format({ facts: withProperty('description', 'a', 'b') })).toContain(
      '\nx-brainoid-description:\n',
    );
  });

  it('数や日付に見えるタイトルは、文字だとわかるように書く', () => {
    for (const title of ['2024', '2024-05-01', 'true']) {
      const file = format({ title });
      expect(file).toContain(`\ntitle: "${title}"\n`);
      expect(readNoteFile(file).title).toBe(title);
    }
  });

  it('人が確かめていないノートは下書きにし、AIと取り込みを、人と分ける', () => {
    const file = format({ isProvisional: true, writer: { kind: 'ai', model: 'claude-x' } });
    expect(file).toContain('\nstatus: draft\ngenerated: { by: "brainoid-notes/claude-x", at: ');
    expect(format({ writer: { kind: 'import' } })).toContain('by: "process:brainoid-notes-import"');
    expect(readNoteFile(file)).toEqual({ title: 'メモ', kind: 'note', facts: NO_FACTS, rest: '' });
  });

  it('ほかの道具が、だれが確かめたかを書き足しても読める', () => {
    const file = format({ facts: withProperty('著者', 'A'), writer: { kind: 'import' } })
      .replace(/generated: .*\n/, 'generated:\n  by: human:bob\n  at: "2026-12-31T00:00:00Z"\n')
      .replace('x-brainoid-kind', 'verified:\n- { by: "human:bob", at: "2027-01-01" }\n$&');
    expect(readNoteFile(file)).toMatchObject({
      title: 'メモ',
      facts: withProperty('著者', 'A'),
      rest: '',
    });
  });

  it('前の版が書き出したファイルも読める', () => {
    const text = '---\nkind: class\ntype: 本\n著者: "[[宮沢賢治]]"\n---\n\n# こころ\n\n感想\n';
    expect(readNoteFile(text)).toEqual({
      title: null,
      kind: 'class',
      facts: { type: '本', properties: [{ name: '著者', values: ['[[宮沢賢治]]'] }] },
      rest: '# こころ\n\n感想\n',
    });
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
    expect(readNoteFile(text)).toEqual({
      title: null,
      kind: 'note',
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
    expect(readNoteFile(text)).toEqual({
      title: null,
      kind: 'note',
      facts: NO_FACTS,
      rest: text,
    });
  });
});

describe('すべてのノートの一覧', () => {
  it('OKFの版を書き、typeごとに並べる', () => {
    const file = formatIndexFile(
      '読書: 2024',
      [
        { type: '本', title: 'A/B', file: 'A_B.md', description: '*星* [[宮沢賢治]]の話' },
        { type: 'ノート', title: 'メモ', file: 'メモ (2).md', description: '' },
        { type: '本', title: 'こころ', file: 'こころ.md', description: '- 先生' },
      ],
      find,
    );
    expect(file).toBe(`---
okf_version: "0.3"
title: "読書: 2024"
---

# 本

- [A/B](A_B.md) - \\*星\\* [宮沢賢治](宮沢賢治.md)の話
- [こころ](こころ.md) - \\- 先生

# ノート

- [メモ](メモ%20%282%29.md)
`);
    expect(isIndexFile(file)).toBe(true);
    expect(isIndexFile(format({ markdown: 'okf_version: 0.3' }))).toBe(false);
  });
});
