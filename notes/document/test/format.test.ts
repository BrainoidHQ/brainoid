import { DOCUMENT_FORMAT } from '@brainoid/notes-contract';
import * as Y from '@y/y';
import { afterEach, describe, expect, it } from 'vitest';
import { formatMarkdown, parseMarkdown } from '../src/index.ts';
import {
  $lines,
  type Bytes,
  createDocument,
  editDocument,
  migrateDocument,
  readDocument,
  readFacts,
  ServerDocument,
  takeDocumentWarnings,
} from '../src/server.ts';
import { $type, Client, settle } from './client.ts';
import { FORMAT_1, OLD_BODY } from './old-body.ts';

/** 前の版の本文に付いていた番号。 */
const OLD = 0;
const markdownOf = (state: Bytes) => formatMarkdown(readDocument(state));

/** 元の本文に、移すための更新を重ねる。サーバーが保存するのも、この2つ。 */
function migrated(): ServerDocument {
  const document = new ServerDocument(OLD_BODY.state);
  document.apply(migrateDocument(OLD_BODY.state, OLD) as Bytes);
  return document;
}

/** 番号1の本文を、今の形式に移す。 */
function adopted(state: Bytes, ...drafts: Bytes[]): Bytes {
  const document = new ServerDocument(state);
  const update = migrateDocument(state, 1);
  if (update) document.apply(update);
  for (const draft of drafts) document.apply(draft);
  return document.encode();
}

/** 記号のまま、ふつうの行に書いた本文。番号1の形式と同じ形になる。 */
const plain = (...rows: string[]): Bytes =>
  createDocument(
    rows.map((row) => {
      const [, spaces = '', bullet = '', text = ''] = row.match(/^( *)(- )?(.*)$/) ?? [];
      const indent = spaces.length / 2 + (bullet ? 1 : 0);
      const [line] = parseMarkdown(`x ${text}`);
      const spans = line?.spans.map((span) => ({ ...span })) ?? [];
      if (spans[0]) spans[0].text = spans[0].text.slice(2);
      return { kind: 'text', indent, spans };
    }),
  );
const adopt = (...rows: string[]) => markdownOf(adopted(plain(...rows))).split('\n');
const kinds = (...rows: string[]) => readDocument(adopted(plain(...rows))).map(({ kind }) => kind);

describe('番号1の本文にある、記号のままの行', () => {
  afterEach(() => void takeDocumentWarnings());

  it('表、番号、チェック、区切り線になり、ほかの行と欄は変わらない', async () => {
    const state = adopted(FORMAT_1.state);
    expect(markdownOf(state).split('\n')).toEqual([
      '# 題',
      '- [[宮沢賢治]]と**太字の[[銀河鉄道の夜]]**',
      '  - *斜め*と~~取り消し~~と`コード`',
      '> 引用した行',
      '```ts',
      '[[リンクではない]]',
      '```',
      '@[[調べる係]] これを調べて',
      '![](https://example.com/a.png)',
      '1. 数字で始めた行',
      '- [ ] かっこで始めた行',
      '',
      '| 項目 | 値段 |',
      '| --- | --- |',
      '',
      '***',
      '**最後の行に書き足す**',
    ]);
    expect(readFacts(state)).toEqual(FORMAT_1.facts);
    expect(takeDocumentWarnings()).toEqual([]);
    expect(migrateDocument(state, 1)).toBeNull();

    const client = new Client();
    Y.applyUpdate(client.doc, state);
    client.markSynced();
    await settle();
    expect(client.errors).toEqual([]);
    expect(client.markdown().join('\n')).toBe(markdownOf(state));
  });

  it('移す前の画面が書いて、送れていなかった分を、移したあとに重ねても残る', async () => {
    const state = adopted(FORMAT_1.state, FORMAT_1.draft);
    expect(markdownOf(state)).toContain('# 題（オフラインで直した）');
    expect(takeDocumentWarnings()).toEqual([]);
  });

  it('記号に変わる行に、移す前の画面が書き足した文字も残る', async () => {
    const before = plain('1. 一', '- [ ] 二', '---', '| 三 | 四 |', '| --- | --- |', '| 五 | 六 |');
    const old = new Client();
    Y.applyUpdate(old.doc, before);
    old.markSynced();
    await settle();
    const added = ['あ', 'い', 'う', 'え', 'お', 'か'];
    for (const [index, text] of added.entries()) {
      old.edit(() => {
        $type(index, 0, text);
        $type(index, $lines()[index]?.getTextContentSize() ?? 0, text);
      });
      await settle();
    }
    const draft = Y.encodeStateAsUpdate(old.doc, Y.encodeStateVectorFromUpdate(before));
    const text = markdownOf(adopted(before, draft as Bytes));
    for (const letter of added) expect(text.split(letter)).toHaveLength(3);
    for (const letter of '一二三四五六') expect(text).toContain(letter);
    expect(takeDocumentWarnings()).toEqual([]);
  });

  it('表は、寄せ方、書式、リンクの中の | を保つ。線のない行は変えない', () => {
    expect(adopt('| 本 | [[a|b]] |', '| :-- | --: |', '| **銀河** | `x|y` |', '| 風 |')).toEqual([
      '| 本 | [[a\\|b]] |',
      '| :--- | ---: |',
      '| **銀河** | `x\\|y` |',
      '| 風 | |',
    ]);
    expect(kinds('本 | 値段', '--- | ---', '銀河 | 500', '次')).toEqual(['row', 'row', 'text']);
    expect(kinds('| 本 | 値段 |', '| 銀河 | 500 |')).toEqual(['text', 'text']);
    expect(kinds('| 本 | 値段 |', '| --- |')).toEqual(['text', 'text']);
    expect(kinds('| 本 |', '  | --- |')).toEqual(['text', 'text']);
    expect(adopt('- 上', '- | a |', '- | - |', '- | b |', '- 下')).toEqual([
      '- 上',
      '',
      '  | a |',
      '  | --- |',
      '  | b |',
      '',
      '- 下',
    ]);
  });

  it('書いてある番号が変わってしまうものは、文字のまま残す', () => {
    expect(adopt('1. 一', '  - 中', '2. 二', '3) 三')).toEqual([
      '1. 一',
      '   - 中',
      '2. 二',
      '3. 三',
    ]);
    expect(adopt('1. 一', '1. 二', '次', '5. 五')).toEqual(['1. 一', '2. 二', '次', '5. 五']);
    expect(kinds('2024. 今年', '2020. 前')).toEqual(['text', 'text']);
    expect(kinds('3. 三', '2. 二', '1. 一')).toEqual(['text', 'text', 'text']);
    expect(kinds('1.一', '**1. 太字**', '1.', '12.30 に会う')).toEqual(Array(4).fill('text'));
  });

  it('チェックは箇条書きのときだけ、線は字下げがなく線だけのときに変える', () => {
    expect(adopt('- [x] 済み', '  - [ ] **まだ**')).toEqual(['- [x] 済み', '  - [ ] **まだ**']);
    expect(kinds('[ ] 文', '- [ ]文', '- ---', '--- 文', '--')).toEqual(Array(5).fill('text'));
    expect(kinds('___', '-----')).toEqual(['divider', 'divider']);
  });
});

describe('古い形式の本文', () => {
  afterEach(() => void takeDocumentWarnings());

  it('そのままでは読めない本文も、文字も欄もそのままで移せる', async () => {
    expect(() => readDocument(OLD_BODY.state)).toThrow();
    takeDocumentWarnings();
    const state = migrated().encode();
    expect(markdownOf(state)).toBe(OLD_BODY.markdown);
    expect(readFacts(state)).toEqual(OLD_BODY.facts);
    expect(takeDocumentWarnings()).toEqual([]);
    expect(migrateDocument(state, OLD)).toBeNull();

    const client = new Client();
    Y.applyUpdate(client.doc, state);
    client.markSynced();
    await settle();
    expect(client.errors).toEqual([]);
    expect(client.markdown().join('\n')).toBe(OLD_BODY.markdown);
  });

  it('移す前の画面が書いて、送れていなかった分を、移したあとに重ねても残る', () => {
    const document = migrated();
    document.apply(OLD_BODY.draft);
    expect(markdownOf(document.encode())).toBe(
      OLD_BODY.markdown.replace('# 題', '# 題（オフラインで直した）'),
    );
    expect(takeDocumentWarnings()).toEqual([]);
  });

  it('私たちが決めた形の移し方を、番号の順に重ねる', () => {
    const state = createDocument(parseMarkdown('本文'), { type: '本', properties: [] });
    expect(migrateDocument(state, OLD)).toBeNull();
    const [first, second] = [DOCUMENT_FORMAT - 2, DOCUMENT_FORMAT - 1];
    const migrations = {
      [first]: (body: Bytes) => editDocument(body, undefined, (facts) => facts.setType('雑誌')),
      [second]: (body: Bytes) =>
        editDocument(body, undefined, (facts) => facts.add('元の型', [readFacts(body).type ?? ''])),
      [DOCUMENT_FORMAT]: () => {
        throw new Error('今の形式より先には進まない');
      },
    };
    const document = new ServerDocument(state);
    document.apply(migrateDocument(state, first, migrations) as Bytes);
    expect(document.facts()).toEqual({
      type: '雑誌',
      properties: [{ name: '元の型', values: ['雑誌'] }],
    });
    expect(markdownOf(document.encode())).toBe('本文');
    expect(migrateDocument(state, DOCUMENT_FORMAT, migrations)).toBeNull();
  });
});
