import { DOCUMENT_FORMAT, NO_FACTS, type NoteFacts, noteKey } from '@brainoid/notes-contract';
import { DEFAULT_ROOT_NAME } from '@lexical/y';
import { createYWriter, editYState, readYState, seedYState } from '@lexical/y/headless';
import { createYDoc, prepareYRoom } from '@lexical/y/server';
import * as Y from '@y/y';
import { $getRoot, $isTextNode, type ElementNode } from 'lexical';
import { $adoptNotation } from './adoption.ts';
import { maskedLine } from './fact-lines.ts';
import { FACTS_ROOT, FactsStore, hasFacts } from './facts.ts';
import { $createLineNode, $readLine, $readLines, type Line, lineText } from './lines.ts';
import { formatMarkdown } from './markdown.ts';
import { $isReferenceNode, $isSyntaxNode, documentNodes } from './nodes.ts';
import { $lines, $textLines } from './positions.ts';
import { $syncReferences } from './reference-sync.ts';
import { scanReferences } from './references.ts';
import { $addresseeOf, $endOfBlock, $findReference, replyIdOf, replyMark } from './replies.ts';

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

  facts(): NoteFacts {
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
  schemaVersion: DOCUMENT_FORMAT,
  nodes: [...documentNodes],
  onWarn: (warning: { message: string }) => void warnings.push(warning.message),
};
// 1つのプロセスにつき1つ。編集のたびに作ると、書いた人の番号が本文に溜まり続ける。
const writer = createYWriter('server');

/** 行から、新しい本文を作る。欄がなければ、同じ行からは、いつも同じものができる。 */
export function createDocument(lines: readonly Line[], facts: NoteFacts = NO_FACTS): Bytes {
  const state = seedYState(config, () => $setLines(lines)) as Bytes;
  if (!hasFacts(facts)) return state;
  const update = editDocument(state, undefined, (store) => store.replace(facts));
  return update ? Y.mergeUpdates([state, update]) : state;
}

/** 本文に重ねると、次の番号の形式になる更新を作る。変える所がなければnull。 */
type Migration = (state: Bytes) => Bytes | null;

/**
 * 私たちが決めた形を変えたときの、移し方。鍵は、移す前の番号。
 * `@lexical/y` が書く形式は、部品が自分で移すので、ここには要らない。
 */
const MIGRATIONS: Record<number, Migration | undefined> = {
  1: (state) => editDocument(state, $adoptNotation),
};

/**
 * 古い形式の本文を、今の形式に移す更新を作る。変える所がなければnull。
 * 元の本文に重ねる更新なので、すでにある文字は動かず、消えない。
 */
export function migrateDocument(state: Bytes, from: number, migrations = MIGRATIONS): Bytes | null {
  const document = new ServerDocument(state);
  const added: Bytes[] = [];
  const take = (update: Bytes | null | undefined) => {
    const part = update ? document.apply(update) : null;
    if (part) added.push(part);
  };
  const layout = prepareYRoom(state, { incarnation: '' });
  if (layout.changed) {
    if (layout.write.pending) throw new InvalidUpdateError('前提になる更新が抜けています');
    take(layout.write.state as Bytes);
  }
  for (let format = from; format < DOCUMENT_FORMAT; format++) {
    take(migrations[format]?.(document.encode()));
  }
  document.destroy();
  return added.length > 1 ? (Y.mergeUpdates(added) as Bytes) : (added[0] ?? null);
}

/**
 * 行から本文を作ると、少なくともこの大きさ（バイト）になる。
 * 細かいものばかりの長いノートは、作り終えてから大きさを測ると、それだけでメモリと時間を使い切る。
 */
export const leastSizeOf = (lines: readonly Line[]): number =>
  lines.reduce((size, line) => {
    const references = scanReferences(maskedLine(line)).reduce(
      (sum, { target }) => sum + (target.kind === 'note' ? 250 : 70),
      0,
    );
    const cells = line.kind === 'row' ? line.aligns.length : 0;
    return size + 10 + cells * 100 + references + line.spans.length * 20;
  }, 0);

/** まだ何も書かれていない本文は、読み書きの前に最初の空行を用意する。 */
const prepared = (state: Bytes | null) => state ?? createDocument([]);

export const readDocument = (state: Bytes | null): Line[] =>
  state ? readYState(state, config, $readLines) : [];

/** 人が書いた行だけ。AIやエージェントの返事は、人が書き直していても、その下の行まで除く。 */
export const readWritten = (state: Bytes | null): Line[] =>
  state
    ? readYState(state, config, () => {
        const lines = $lines();
        const replies = new Set<ElementNode>();
        for (const [at, line] of lines.entries()) {
          const references = line.getChildren().filter($isReferenceNode);
          if (!references.some((node) => replyIdOf(node.getRefId()) !== null)) continue;
          const last = lines.indexOf($endOfBlock(line));
          for (const one of lines.slice(at, last + 1)) replies.add(one);
        }
        return lines.filter((line) => !replies.has(line)).map((line) => $readLine(line));
      })
    : [];

export function readFacts(state: Bytes | null): NoteFacts {
  const document = new ServerDocument(state);
  const facts = document.facts();
  document.destroy();
  return facts;
}

export interface AskedDocument {
  facts: NoteFacts;
  lines: Line[];
  /** 頼まれた行。もう消えていれば-1。 */
  question: number;
  /** 頼まれたエージェントの、ノートのタイトル。AIに聞いたのならnull。 */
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

/**
 * 本文の最後に足す。もう同じ行で終わっていれば、何もしない。
 * 電波が途切れて、届いたかわからないまま送り直しても、2つにならない。
 */
export function $appendLines(lines: readonly Line[]): void {
  if (!lines.length) return;
  const written = $readLines();
  if (formatMarkdown(written.slice(-lines.length)) === formatMarkdown([...lines])) return;
  const last = written.at(-1);
  // 書き終えたあとの空行は、使ってしまう。
  if (last?.kind === 'text' && !lineText(last)) $getRoot().getLastChild()?.remove();
  $getRoot().append(...lines.map((line) => $createLineNode(line)));
}

/** 改名したノートへのリンクを、新しい名前に書き換える。 */
export function $renameReferences(oldKey: string, newTitle: string): void {
  for (const line of $textLines()) {
    // 同時に書かれた直後は、リンクの印がまだ付いていないことがある。
    $syncReferences(line);
    for (const reference of line.getChildren().filter($isReferenceNode)) {
      const target = reference.getTarget();
      if (target?.kind !== 'note' || noteKey(target.title) !== oldKey) continue;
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
