import { DOCUMENT_FORMAT } from '@brainoid/contract';
import * as Y from '@y/y';
import { afterEach, describe, expect, it } from 'vitest';
import { formatMarkdown, parseMarkdown } from '../src/index.ts';
import {
  type Bytes,
  createDocument,
  editDocument,
  migrateDocument,
  readDocument,
  readFacts,
  ServerDocument,
  takeDocumentWarnings,
} from '../src/server.ts';
import { Client, settle } from './client.ts';
import { OLD_BODY } from './old-body.ts';

const OLD = DOCUMENT_FORMAT - 1;
const markdownOf = (state: Bytes) => formatMarkdown(readDocument(state));

/** 元の本文に、移すための更新を重ねる。サーバーが保存するのも、この2つ。 */
function migrated(): ServerDocument {
  const document = new ServerDocument(OLD_BODY.state);
  document.apply(migrateDocument(OLD_BODY.state, OLD) as Bytes);
  return document;
}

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
    const migrations = {
      [OLD - 1]: (body: Bytes) => editDocument(body, undefined, (facts) => facts.setType('雑誌')),
      [OLD]: (body: Bytes) =>
        editDocument(body, undefined, (facts) => facts.add('元の型', [readFacts(body).type ?? ''])),
      [DOCUMENT_FORMAT]: () => {
        throw new Error('今の形式より先には進まない');
      },
    };
    const document = new ServerDocument(state);
    document.apply(migrateDocument(state, OLD - 1, migrations) as Bytes);
    expect(document.facts()).toEqual({
      type: '雑誌',
      properties: [{ name: '元の型', values: ['雑誌'] }],
    });
    expect(markdownOf(document.encode())).toBe('本文');
    expect(migrateDocument(state, DOCUMENT_FORMAT, migrations)).toBeNull();
  });
});
