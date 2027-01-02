import { DOCUMENT_FORMAT } from '@brainoid/notes-contract';
import { $createHeadingNode } from '@lexical/rich-text';
import { createYBinding, createYDoc, describeStorage } from '@lexical/y';
import * as Y from '@y/y';
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  createEditor,
  type ElementNode,
} from 'lexical';
import {
  $readLines,
  documentNodes,
  formatMarkdown,
  MAX_INDENT,
  registerReferences,
  registerTables,
} from '../src/index.ts';
import { $createCodeLineNode, $createQuoteLineNode } from '../src/nodes.ts';
import { $placeCaret, $textLines, $textsBetween } from '../src/positions.ts';

const REMOTE = 'remote';

/** 画面のない、1人分の編集クライアント。 */
export class Client {
  readonly doc = createYDoc();
  readonly errors: string[] = [];
  private readonly binding;
  private readonly editor;

  constructor() {
    this.editor = createEditor({
      namespace: 'convergence',
      nodes: [...documentNodes],
      onError: (error) => this.errors.push(String(error)),
    });
    registerReferences(this.editor);
    registerTables(this.editor);
    // 新しいノートは、空の1行から始まる。全員が同じ1行を書くので、1つになる。
    this.edit(() => $getRoot().append($createParagraphNode()));
    this.binding = createYBinding(this.editor, {
      doc: this.doc,
      schemaVersion: DOCUMENT_FORMAT,
      synced: false,
      history: false,
      onStatus: (status) => {
        if (status.kind === 'readonly') this.errors.push(`readonly: ${JSON.stringify(status)}`);
      },
    });
  }

  markSynced(): void {
    this.binding.markSynced();
  }

  edit(change: () => void): void {
    this.editor.update(change, { discrete: true });
  }

  /** 全員の画面が同じかを比べるための、本文のすべて。 */
  snapshot(): string {
    return JSON.stringify(this.editor.getEditorState().toJSON());
  }

  markdown(): string[] {
    return this.editor.getEditorState().read(() => formatMarkdown($readLines()).split('\n'));
  }

  storage(): Record<string, unknown> {
    return describeStorage(this.editor);
  }

  text(): string {
    return this.editor.getEditorState().read(() =>
      $textLines()
        .map((line) => line.getTextContent())
        .join(''),
    );
  }
}

export const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 全員の更新を配り終えて、全員が同じ更新を持つ状態にする。 */
export async function syncAll(clients: readonly Client[]): Promise<void> {
  // 1周目で配られた更新への反応（正規化など）も届くよう、もう1周する。
  for (let round = 0; round < 2; round++) {
    for (const from of clients) {
      for (const to of clients) {
        if (from === to) continue;
        const update = Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc));
        Y.applyUpdate(to.doc, update, REMOTE);
      }
      await settle();
    }
  }
}

export async function connect(count: number, lines: readonly string[]): Promise<Client[]> {
  const clients = Array.from({ length: count }, () => new Client());
  const [first] = clients;
  if (!first) return clients;
  first.markSynced();
  await settle();
  first.edit(() => {
    const root = $getRoot().clear();
    for (const line of lines) root.append($createParagraphNode().append($createTextNode(line)));
  });
  await syncAll(clients);
  for (const client of clients.slice(1)) client.markSynced();
  await settle();
  await syncAll(clients);
  return clients;
}

/** 表の中では、セルを1行と数える。 */
export function $line(index: number): ElementNode {
  const line = $textLines()[index];
  if (!line) throw new Error(`行がありません: ${index}`);
  return line;
}

function $rangeSelection() {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) throw new Error('カーソルがありません');
  return selection;
}

export function $type(index: number, offset: number, text: string): void {
  $placeCaret($line(index), offset);
  $rangeSelection().insertText(text);
}

export function $split(index: number, offset: number): void {
  $placeCaret($line(index), offset);
  $rangeSelection().insertParagraph();
}

export function $joinWithNext(index: number): void {
  const next = $line(index + 1);
  $line(index).append(...next.getChildren());
  next.remove();
}

export function $indent(index: number): void {
  const line = $line(index);
  line.setIndent(Math.min(MAX_INDENT, line.getIndent() + 1));
}

export function $makeHeading(index: number): void {
  $line(index).replace($createHeadingNode('h2'), true);
}

export function $makeCode(index: number): void {
  $line(index).replace($createCodeLineNode('ts'), true);
}

export function $makeQuote(index: number): void {
  $line(index).replace($createQuoteLineNode(), true);
}

export function $bold(index: number, start: number, end: number): void {
  for (const text of $textsBetween($line(index), start, end)) text.toggleFormat('bold');
}

export function $moveAfter(index: number, target: number): void {
  if (index !== target) $line(target).insertAfter($line(index));
}
