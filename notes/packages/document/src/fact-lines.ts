import {
  isTypeRelation,
  NO_FACTS,
  type PageFacts,
  type PageKind,
  type PageProperty,
  PROPERTIES_MAX,
  PROPERTY_VALUES_MAX,
  pageKey,
  pageTitleSchema,
} from '@brainoid/contract';
import type { ElementNode } from 'lexical';
import { type FactsStore, isShortEnough, toName } from './facts.ts';
import { $readLine, type Line, lineText, textLine } from './lines.ts';
import { formatMarkdown } from './markdown.ts';
import { maskText } from './reference-sync.ts';
import { findRelation, linkedTitles, pageLink, pageMention, scanReferences } from './references.ts';

/**
 * 本文に書かれた「名前:: 値」の行と、タイトルの下の欄との行き来。
 * 本文に残っている行は、ただの文章として扱う。欄に移して、はじめてプロパティになる。
 */

/** 書式を無視した行の文字。コードの中は隠す。参照を探すときに使う。 */
export const maskedLine = (line: Line): string =>
  line.kind === 'code'
    ? ''
    : line.spans.map((span) => maskText(span.text, span.formats.includes('code'))).join('');

/**
 * 欄に移せる行。字下げした行、引用、見出しの中のものは、文章の一部なので移さない。
 * 値のない「参加者::」も、その下に続きを書くための行かもしれないので、そのままにする。
 */
export function readFactLine(line: Line): PageProperty | null {
  if (line.kind !== 'text' || line.indent > 0) return null;
  if (line.spans.some(({ formats }) => formats.includes('code'))) return null;
  const text = lineText(line);
  const relation = findRelation(text);
  const value = relation && text.slice(relation.stop).trim();
  if (!relation || !value) return null;
  const values = isTypeRelation(relation.name) ? typesIn(value) : splitValues(value);
  return values.length && values.every(isShortEnough) ? { name: relation.name, values } : null;
}

/** 「[[A]]、[[B]]」のように、リンクやメンションだけが並んでいたら、1つずつの値に分ける。 */
function splitValues(value: string): string[] {
  const found = scanReferences(value);
  const isList =
    found.length > 1 &&
    found.every(({ target }) =>
      target.kind === 'page' ? !target.title.startsWith('/') : target.kind === 'mention',
    );
  if (!isList) return [value];
  let rest = value;
  for (const { start, end } of found.toReversed()) rest = rest.slice(0, start) + rest.slice(end);
  if (!/^[\s、,，・]*$/.test(rest)) return [value];
  return found.map(({ start, end, target }) => {
    if (target.kind !== 'page') return value.slice(start, end);
    return target.isMention ? pageMention(target.title) : pageLink(target.title);
  });
}

/** 「[[本]]」とも、ただの「本」とも書ける。 */
function typesIn(value: string): string[] {
  const titles = linkedTitles(value);
  return titles.length ? titles : pageTitleSchema.safeParse(value).success ? [value] : [];
}

/** いまカーソルのある行を、欄に移す。移したら、その名前を返す。行は空になって残る。 */
export function $takeFactLine(line: ElementNode, facts: FactsStore): string | null {
  const found = readFactLine($readLine(line));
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

/** 種類を選べるようになる前は、「type:: [[エージェント]]」と書いてエージェントにしていた。 */
const OLD_AGENT_TYPES = ['エージェント', 'agent'];

export interface TakenFacts {
  facts: PageFacts;
  /** 本文から外す行の番号。 */
  taken: ReadonlySet<number>;
}

/**
 * 本文の「名前:: 値」の行を、まとめて欄に移す。前に書かれた本文と、取り込んだ本文に使う。
 * 箇条書きの中のものは、欄に写し、文章としても残す。
 * 型が2つ書かれていたら、先のものを型にする。残りは、消さずに本文に残す。
 */
export function takeFacts(
  lines: readonly Line[],
  before: PageFacts = NO_FACTS,
  kind: PageKind = 'page',
): TakenFacts {
  let { type } = before;
  const properties = before.properties.map(({ name, values }) => ({ name, values: [...values] }));
  const taken = new Set<number>();

  const put = ({ name, values }: PageProperty): boolean => {
    if (isTypeRelation(name)) {
      if (kind === 'agent' && values.every((one) => OLD_AGENT_TYPES.includes(pageKey(one)))) {
        return true;
      }
      type ??= values[0] ?? null;
      return values.every((value) => pageKey(value) === pageKey(type ?? ''));
    }
    if (toName(name) === null) return false;
    const known = properties.find((property) => pageKey(property.name) === pageKey(name));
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
    const relation = findRelation(text);
    const titles = relation ? linkedTitles(text.slice(relation.stop)) : [];
    if (relation && titles.length) {
      const values = isTypeRelation(relation.name) ? titles : titles.map(pageLink);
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
export const withFacts = ({ type, properties }: PageFacts, lines: readonly Line[]): Line[] => {
  const facts = [
    ...(type === null ? [] : [`型:: ${pageLink(type)}`]),
    ...properties.map(({ name, values }) => `${name}:: ${values.join('、')}`.trim()),
  ].map((text) => textLine(text));
  return facts.length && lines.length ? [...facts, textLine(''), ...lines] : [...facts, ...lines];
};
export const formatFacts = (facts: PageFacts, lines: readonly Line[]): string =>
  formatMarkdown(withFacts(facts, lines)).trim();
