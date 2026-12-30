import { NO_FACTS, type PageFacts, pageKey } from '@brainoid/contract';
import { DEFAULT_ROOT_NAME } from '@lexical/y';
import { createYWriter, editYState, readYState, seedYState } from '@lexical/y/headless';
import { createYDoc } from '@lexical/y/server';
import * as Y from '@y/y';
import { $getRoot, $isTextNode, type ElementNode } from 'lexical';
import { FACTS_ROOT, FactsStore, hasFacts } from './facts.ts';
import { $createLineNode, $readLines, type Line } from './lines.ts';
import { $isReferenceNode, $isSyntaxNode, documentNodes, SCHEMA_VERSION } from './nodes.ts';
import { $lines } from './positions.ts';
import { $syncReferences } from './reference-sync.ts';
import { $addresseeOf, $findReference, replyMark } from './replies.ts';

export { $lines };

/** サーバーで本文を扱う入口。Yjsを直接使うのは、この中だけにする。 */

/** 送受信と保存に使うバイト列。 */
export type Bytes = Uint8Array<ArrayBuffer>;

/** 壊れているか、前提になる更新が抜けている更新。保存も配信もしてはいけない。 */
export class InvalidUpdateError extends Error {
  override readonly name = 'InvalidUpdateError';
}

export class ServerDocument {
  private readonly doc;

  constructor(state?: Bytes | null) {
    this.doc = createYDoc(state ?? undefined);
  }

  /**
   * 更新を取り込み、新しく増えた分だけを返す。すでに持っている更新ならnull。
   * InvalidUpdateErrorが出たら中身は信用できないので、この文書は捨てて作り直すこと。
   */
  apply(update: Bytes): Bytes | null {
    const added: Bytes[] = [];
    const collect = (part: Bytes) => added.push(part);
    this.doc.on('update', collect);
    try {
      Y.applyUpdate(this.doc, update);
    } catch (cause) {
      throw new InvalidUpdateError('更新を読み取れません', { cause });
    } finally {
      this.doc.off('update', collect);
    }
    if (this.doc.store.pendingStructs || this.doc.store.pendingDs) {
      throw new InvalidUpdateError('前提になる更新が届いていません');
    }
    if (added.length === 0) return null;
    return added.length === 1 ? (added[0] as Bytes) : Y.mergeUpdates(added);
  }

  encode(): Bytes {
    return Y.encodeStateAsUpdate(this.doc);
  }

  facts(): PageFacts {
    return new FactsStore(this.doc).read();
  }

  destroy(): void {
    this.doc.destroy();
  }
}

const warnings: string[] = [];
/** 本文を読み書きしたときの警告。呼んだ側がログに残す。 */
export const takeDocumentWarnings = (): string[] => warnings.splice(0);

const config = {
  schemaVersion: SCHEMA_VERSION,
  nodes: [...documentNodes],
  onWarn: (warning: { message: string }) => void warnings.push(warning.message),
};
// 1つのプロセスにつき1つ。編集のたびに作ると、書いた人の番号が本文に溜まり続ける。
const writer = createYWriter('server');

/** 行から、新しい本文を作る。欄がなければ、同じ行からは、いつも同じものができる。 */
export function createDocument(lines: readonly Line[], facts: PageFacts = NO_FACTS): Bytes {
  const state = seedYState(config, () => $setLines(lines)) as Bytes;
  if (!hasFacts(facts)) return state;
  const update = editDocument(state, undefined, (store) => store.replace(facts));
  return update ? Y.mergeUpdates([state, update]) : state;
}

/** まだ何も書かれていない本文は、読み書きの前に最初の空行を用意する。 */
const prepared = (state: Bytes | null) => state ?? createDocument([]);

export const readDocument = (state: Bytes | null): Line[] =>
  state ? readYState(state, config, $readLines) : [];

export function readFacts(state: Bytes | null): PageFacts {
  const document = new ServerDocument(state);
  const facts = document.facts();
  document.destroy();
  return facts;
}

export interface AskedDocument {
  facts: PageFacts;
  lines: Line[];
  /** 頼まれた行。もう消えていれば-1。 */
  question: number;
  /** 頼まれたエージェントの、ページのタイトル。AIに聞いたのならnull。 */
  agent: string | null;
  /** 返事の最初の行。まだなければ-1。 */
  reply: number;
}

/** 本文と、AIやエージェントに頼んだ行の場所を読む。 */
export function readAsked(state: Bytes, questionId: string, replyId = ''): AskedDocument {
  const facts = readFacts(state);
  return readYState(state, config, () => {
    const at = (found: { line: ElementNode } | null) =>
      found ? found.line.getIndexWithinParent() : -1;
    const question = $findReference(questionId);
    const to = $addresseeOf(question?.node);
    return {
      facts,
      lines: $readLines(),
      question: at(to && question),
      agent: to?.agent ?? null,
      reply: at($findReference(replyMark(replyId))),
    };
  });
}

/** 本文を書き換え、続けて欄を書き換える。配るべき更新を返す。何も変わらなければnull。 */
export function editDocument(
  state: Bytes | null,
  $edit: () => void = () => {},
  editFacts?: (facts: FactsStore) => void,
): Bytes | null {
  const base = prepared(state);
  const { update } = editYState(base, config, $edit, {
    writer,
    ...(editFacts && {
      allowedRoots: [DEFAULT_ROOT_NAME, FACTS_ROOT],
      transact: (doc) => editFacts(new FactsStore(doc)),
    }),
  }) as { update: Bytes | null };
  if (state) return update;
  return update ? Y.mergeUpdates([base, update]) : base;
}

export function $setLines(lines: readonly Line[]): void {
  const content = lines.length ? lines : [{ kind: 'text', indent: 0, spans: [] } as const];
  $getRoot()
    .clear()
    .append(...content.map((line) => $createLineNode({ ...line, spans: [...line.spans] })));
}

/** 改名したページへのリンクを、新しい名前に書き換える。 */
export function $renameReferences(oldKey: string, newTitle: string): void {
  for (const line of $lines()) {
    // 同時に書かれた直後は、リンクの印がまだ付いていないことがある。
    $syncReferences(line);
    for (const reference of line.getChildren().filter($isReferenceNode)) {
      const target = reference.getTarget();
      if (target?.kind !== 'page' || pageKey(target.title) !== oldKey) continue;
      // メンションなら、先頭に「@」がある。
      const [body, ...rest] = reference
        .getChildren()
        .filter((node) => $isTextNode(node) && !$isSyntaxNode(node))
        .slice(target.isMention ? 1 : 0);
      if (!$isTextNode(body)) continue;
      body.setTextContent(newTitle);
      for (const node of rest) node.remove();
    }
    $syncReferences(line);
  }
}
