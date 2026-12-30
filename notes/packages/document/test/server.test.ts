import * as Y from '@y/y';
import { describe, expect, it } from 'vitest';
import { formatMarkdown, parseMarkdown } from '../src/index.ts';
import {
  $renameReferences,
  $setLines,
  type Bytes,
  createDocument,
  editDocument,
  InvalidUpdateError,
  readDocument,
  ServerDocument,
  takeDocumentWarnings,
} from '../src/server.ts';
import { Client, settle } from './client.ts';

const SAMPLE = '# 題\n- [[宮沢 賢治]]と**[[宮沢賢治]]**\n```ts\n[[宮沢 賢治]]\n```\n[[Other]]';
const markdownOf = (state: Bytes | null) => formatMarkdown(readDocument(state));

describe('サーバーでの本文', () => {
  it('Markdownから作り、読み戻せる', () => {
    expect(markdownOf(createDocument(parseMarkdown(SAMPLE)))).toBe(SAMPLE);
    expect(readDocument(null)).toEqual([]);
    expect(takeDocumentWarnings()).toEqual([]);
  });

  it('改名は、同じ名前のリンクだけに効き、コードには触らない', () => {
    const state = createDocument(parseMarkdown(SAMPLE));
    const document = new ServerDocument(state);
    const update = editDocument(state, () => $renameReferences('宮沢 賢治', 'Miyazawa'));
    expect(document.apply(update as Bytes)).not.toBeNull();
    expect(markdownOf(document.encode())).toBe(SAMPLE.replace('[[宮沢 賢治]]', '[[Miyazawa]]'));
    expect(editDocument(state, () => $renameReferences('ない', 'x'))).toBeNull();
  });

  it('エージェントのノートを改名すると、メンションの名前も変わる', () => {
    const state = createDocument(parseMarkdown('@[[旧 係]] と [[旧 係]] と @旧'));
    const document = new ServerDocument(state);
    document.apply(editDocument(state, () => $renameReferences('旧 係', '新しい係')) as Bytes);
    expect(markdownOf(document.encode())).toBe('@[[新しい係]] と [[新しい係]] と @旧');
  });

  it('表のセルの中のリンクも、改名で変わる', () => {
    const table = '| 本 | 著者 |\n| --- | --- |\n| 銀河 | [[宮沢 賢治]] |';
    const state = createDocument(parseMarkdown(table));
    const document = new ServerDocument(state);
    document.apply(editDocument(state, () => $renameReferences('宮沢 賢治', '賢治')) as Bytes);
    expect(markdownOf(document.encode())).toBe(table.replace('宮沢 賢治', '賢治'));
  });

  it('まだ何もない本文にも書ける', () => {
    const update = editDocument(null, () => $setLines(parseMarkdown('あ')));
    expect(markdownOf(update)).toBe('あ');
  });

  it('同じ更新が2回届いても、増えない', () => {
    const state = createDocument(parseMarkdown('あ'));
    const document = new ServerDocument();
    expect(document.apply(state)).not.toBeNull();
    expect(document.apply(state)).toBeNull();
  });

  it('壊れた更新と、前提の抜けた更新を見つける', () => {
    const state = createDocument(parseMarkdown('あ'));
    const later = editDocument(state, () => $setLines(parseMarkdown('い'))) as Bytes;
    expect(() => new ServerDocument().apply(new Uint8Array([9, 9, 9, 9]))).toThrow(
      InvalidUpdateError,
    );
    expect(() => new ServerDocument().apply(later)).toThrow(InvalidUpdateError);
  });

  it('サーバーが作った本文を、画面側がそのまま開いて書き足せる', async () => {
    const client = new Client();
    Y.applyUpdate(client.doc, createDocument(parseMarkdown(SAMPLE)));
    client.markSynced();
    await settle();
    expect(client.errors).toEqual([]);
    expect(client.markdown().join('\n')).toBe(SAMPLE);
  });
});
