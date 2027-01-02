import {
  isTypeRelation,
  NO_FACTS,
  type NoteFacts,
  type NoteProperty,
  noteKey,
  noteTitleSchema,
  PROPERTIES_MAX,
  PROPERTY_VALUES_MAX,
} from '@brainoid/notes-contract';
import type { ElementNode } from 'lexical';
import { type FactsStore, isShortEnough, toName } from './facts.ts';
import { $readLine, CELL_BREAK, type Line, lineText, textLine } from './lines.ts';
import { formatMarkdown } from './markdown.ts';
import { $isTableCellNode } from './nodes.ts';
import { maskText } from './reference-sync.ts';
import { findRelation, linkedTitles, noteLink, noteMention, scanReferences } from './references.ts';

/**
 * 本文に書かれた「名前:: 値」の行と、タイトルの下の欄との行き来。
 * 本文に残っている行は、ただの文章として扱う。欄に移して、はじめてプロパティになる。
 */

/**
 * 書式を無視した行の文字。コードの中は隠す。参照を探すときに使う。
 * 表のセルの区切りは、改行にする。参照は改行をまたがないので、隣のセルとつながらない。
 */
export function maskedLine(line: Line): string {
  if (line.kind === 'code') return '';
  const text = line.spans
    .map((span) => maskText(span.text, span.formats.includes('code')))
    .join('');
  return line.kind === 'row' ? text.replaceAll(CELL_BREAK, '\n') : text;
}

/**
 * 欄に移せる行。字下げした行、引用、見出しの中のものは、文章の一部なので移さない。
 * 値のない「参加者::」も、その下に続きを書くための行かもしれないので、そのままにする。
 */
export function readFactLine(line: Line): NoteProperty | null {
  if (line.kind !== 'text' || line.indent > 0) return null;
  if (line.spans.some(({ formats }) => formats.includes('code'))) return null;
  const text = lineText(line);
  const relation = findRelation(text);
  const value = relation && text.slice(relation.stop).trim();
  if (!relation || !value) return null;
  const values = isTypeRelation(relation.name) ? typesIn(value) : splitValues(value);
  return values.length && values.every(isShortEnough) ? { name: relation.name, values } : null;
}

/** 欄に移せる行なら、その名前と値。表のセルは、表の一部なので移さない。 */
export const $readFactLine = (line: ElementNode): NoteProperty | null =>
  $isTableCellNode(line) ? null : readFactLine($readLine(line));

/** 「[[A]]、[[B]]」のように、リンクやメンションだけが並んでいたら、1つずつの値に分ける。 */
function splitValues(value: string): string[] {
  const found = scanReferences(value);
  const isList =
    found.length > 1 &&
    found.every(({ target }) =>
      target.kind === 'note' ? !target.title.startsWith('/') : target.kind === 'mention',
    );
  if (!isList) return [value];
  let rest = value;
  for (const { start, end } of found.toReversed()) rest = rest.slice(0, start) + rest.slice(end);
  if (!/^[\s、,，・]*$/.test(rest)) return [value];
  return found.map(({ start, end, target }) => {
    if (target.kind !== 'note') return value.slice(start, end);
    return target.isMention ? noteMention(target.title) : noteLink(target.title);
  });
}

/** 「[[本]]」とも、ただの「本」とも書ける。 */
function typesIn(value: string): string[] {
  const titles = linkedTitles(value);
  return titles.length ? titles : noteTitleSchema.safeParse(value).success ? [value] : [];
}

/** いまカーソルのある行を、欄に移す。移したら、その名前を返す。行は空になって残る。 */
export function $takeFactLine(line: ElementNode, facts: FactsStore): string | null {
  const found = $readFactLine(line);
  if (!found) return null;
  const { name, values } = found;
  const [first = ''] = values;
  if (isTypeRelation(name)) {
    // 型は1つなので、2つ並べて書かれていたら、どちらにするかを決めない。
    if (values.length > 1) return null;
    facts.edit(() => facts.setType(first));
  } else {
    if (toName(name) === null) return null;
    facts.edit(() => facts.add(name, values));
  }
  line.clear();
  line.select();
  return name;
}

export interface TakenFacts {
  facts: NoteFacts;
  /** 本文から外す行の番号。 */
  taken: ReadonlySet<number>;
}

/**
 * 本文の「名前:: 値」の行を、まとめて欄に移す。取り込んだ本文と、エージェントが書いた本文に使う。
 * 箇条書きの中のものは、欄に写し、文章としても残す。
 * 型が2つ書かれていたら、先のものを型にする。残りは、消さずに本文に残す。
 */
export function takeFacts(lines: readonly Line[], before: NoteFacts = NO_FACTS): TakenFacts {
  let { type } = before;
  const properties = before.properties.map(({ name, values }) => ({ name, values: [...values] }));
  const taken = new Set<number>();

  const put = ({ name, values }: NoteProperty): boolean => {
    if (isTypeRelation(name)) {
      type ??= values[0] ?? null;
      return values.every((value) => noteKey(value) === noteKey(type ?? ''));
    }
    if (toName(name) === null) return false;
    const known = properties.find((property) => noteKey(property.name) === noteKey(name));
    const added = values.filter((value) => !known?.values.includes(value));
    const count = (known?.values.length ?? 0) + added.length;
    if (count > PROPERTY_VALUES_MAX || (!known && properties.length === PROPERTIES_MAX))
      return false;
    if (known) known.values.push(...added);
    else properties.push({ name, values: added });
    return true;
  };

  lines.forEach((line, index) => {
    const own = readFactLine(line);
    if (own) {
      if (put(own)) taken.add(index);
      return;
    }
    const text = maskedLine(line);
    const relation = line.kind === 'row' ? null : findRelation(text);
    const titles = relation ? linkedTitles(text.slice(relation.stop)) : [];
    if (relation && titles.length) {
      const values = isTypeRelation(relation.name) ? titles : titles.map(noteLink);
      put({ name: relation.name, values });
    }
  });
  if (taken.size) {
    // 欄に移した行の下にあった空行を、本文の先頭に残さない。
    for (const [index, line] of lines.entries()) {
      if (taken.has(index)) continue;
      if (lineText(line).trim() || line.kind !== 'text') break;
      taken.add(index);
    }
  }
  return { facts: { type, properties }, taken };
}

/** 欄に移したあとの本文。 */
export const withoutTaken = (lines: readonly Line[], { taken }: TakenFacts): Line[] =>
  lines.filter((_, index) => !taken.has(index));

/** 欄と本文を、1つの文章として並べる。AIに読ませるときと、エージェントの指示を比べるときに使う。 */
export const withFacts = ({ type, properties }: NoteFacts, lines: readonly Line[]): Line[] => {
  const facts = [
    ...(type === null ? [] : [`型:: ${noteLink(type)}`]),
    ...properties.map(({ name, values }) => `${name}:: ${values.join('、')}`.trim()),
  ].map((text) => textLine(text));
  return facts.length && lines.length ? [...facts, textLine(''), ...lines] : [...facts, ...lines];
};
export const formatFacts = (facts: NoteFacts, lines: readonly Line[]): string =>
  formatMarkdown(withFacts(facts, lines)).trim();
