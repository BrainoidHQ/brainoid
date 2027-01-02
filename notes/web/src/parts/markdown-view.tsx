import {
  type Line,
  lineText,
  maskedLine,
  parseMarkdown,
  type Reference,
  type RowLine,
  type Span,
  scanReferences,
  splitCells,
} from '@brainoid/notes-document';
import { CopyButton } from '@brainoid/shared-web/parts/copy-button.tsx';
import { Fragment, type ReactNode, useEffect, useMemo, useState } from 'react';
import { Avatar } from './avatar.tsx';
import { type CodeToken, languageLabel, loadTokenizer, type Tokenize } from './code-tokens.ts';
import { NoteLink, UrlLink, urlLabel } from './note-link.tsx';
import { Picture } from './picture.tsx';

interface MarkdownViewProps {
  slug: string;
  markdown: string;
  /** falseなら、リンクの文字に色だけを付けて、押せないようにする。 */
  hasLinks?: boolean;
  /**
   * 画像とアイコンも、本文と同じように見せるか。ふだんは、AIが書いたものも見せるので、
   * 画像は読み込まずに、リンクにする。
   */
  hasFigures?: boolean;
}

/** 書き換えない場所で見せる、本文と同じ見た目の文章。 */
export function MarkdownView({
  slug,
  markdown,
  hasLinks = true,
  hasFigures = false,
}: MarkdownViewProps) {
  const lines = useMemo(() => parseMarkdown(markdown), [markdown]);
  const tokenize = useTokenizer(lines.some((line) => line.kind === 'code' && line.language));
  return useMemo(() => {
    const show = (line: Line) => (
      <LineText line={line} slug={hasLinks ? slug : null} hasFigures={hasFigures} />
    );
    return (
      <div className="markdown">
        {groupLines(lines).map((group, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 行は、文章の中の順番でしか区別できない
          <Group key={index} lines={group} show={show} tokenize={tokenize} />
        ))}
      </div>
    );
  }, [slug, lines, hasLinks, hasFigures, tokenize]);
}

/** コードがあるときだけ、読み分ける部品を読み込む。読み込むまでは、色を付けずに見せる。 */
function useTokenizer(isNeeded: boolean): Tokenize | null {
  const [tokenize, setTokenize] = useState<Tokenize | null>(null);
  useEffect(() => {
    if (!isNeeded) return;
    let isGone = false;
    void loadTokenizer().then((loaded) => {
      if (!isGone) setTokenize(() => loaded);
    });
    return () => {
      isGone = true;
    };
  }, [isNeeded]);
  return tokenize;
}

/** 1つの表と、1つのコードブロックを、それぞれまとめる。ほかは1行ずつ。 */
function groupLines(lines: readonly Line[]): Line[][] {
  const groups: Line[][] = [];
  for (const line of lines) {
    const group = groups.at(-1);
    const [first] = group ?? [];
    const isNext =
      (line.kind === 'row' && first?.kind === 'row') ||
      (line.kind === 'code' &&
        first?.kind === 'code' &&
        first.language === line.language &&
        first.indent === line.indent);
    if (group && isNext) group.push(line);
    else groups.push([line]);
  }
  return groups;
}

interface GroupProps {
  lines: readonly Line[];
  show: (line: Line) => ReactNode;
  tokenize: Tokenize | null;
}

function Group({ lines, show, tokenize }: GroupProps) {
  const [line] = lines;
  if (!line) return null;
  if (line.kind === 'row') return <Table rows={lines as readonly RowLine[]} show={show} />;
  if (line.kind === 'code') {
    return <CodeBlock lines={lines} language={line.language} tokenize={tokenize} />;
  }
  if (line.kind === 'divider') return <hr className="divider-line" />;
  const content = lineText(line) ? show(line) : <br />;
  if (line.kind === 'task') {
    return (
      <p className={classOf(line)} style={indentOf(line)} data-done={line.isDone || undefined}>
        <span className="unseen">{line.isDone ? '済み: ' : '未完了: '}</span>
        {content}
      </p>
    );
  }
  const number = line.kind === 'number' ? line.start : undefined;
  return (
    <p className={classOf(line)} style={indentOf(line)} data-number={number}>
      {content}
    </p>
  );
}

function Table({ rows, show }: { rows: readonly RowLine[]; show: (line: Line) => ReactNode }) {
  const [header, ...body] = rows;
  if (!header) return null;
  const cellsOf = (row: RowLine) =>
    splitCells(row.spans).map((spans) => show({ kind: 'text', indent: 0, spans }));
  return (
    // 幅に収まらない表は、キーボードでも横に動かせるようにする。
    // biome-ignore lint/a11y/useSemanticElements: 表を囲むだけの枠
    // biome-ignore lint/a11y/noNoninteractiveTabindex: 横に動かすために、選べるようにする
    <div className="table-frame" style={indentOf(header)} role="group" aria-label="表" tabIndex={0}>
      <table>
        <thead>
          <tr>
            {cellsOf(header).map((cell, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 列は、順番でしか区別できない
              <th key={index} scope="col" data-align={header.aligns[index]}>
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 行は、順番でしか区別できない
            <tr key={at}>
              {cellsOf(row).map((cell, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 列は、順番でしか区別できない
                <td key={index} data-align={row.aligns[index]}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface CodeBlockProps {
  lines: readonly Line[];
  language: string;
  tokenize: Tokenize | null;
}

function CodeBlock({ lines, language, tokenize }: CodeBlockProps) {
  const texts = lines.map(lineText);
  const code = texts.join('\n');
  const tokens = useMemo(() => tokenize?.(code, language) ?? [], [tokenize, code, language]);
  let at = 0;
  const [first] = lines;
  return (
    <div className="code-block" style={first && indentOf(first)}>
      <CopyButton text={code} className="quiet" />
      {texts.map((text, index) => {
        const start = at;
        at += text.length + 1;
        return (
          <p
            // biome-ignore lint/suspicious/noArrayIndexKey: 行は、順番でしか区別できない
            key={index}
            className="code-line"
            data-first={index === 0 ? languageLabel(language) : undefined}
            data-last={index === texts.length - 1 ? '' : undefined}
          >
            {text ? <Colored text={text} start={start} tokens={tokens} /> : <br />}
          </p>
        );
      })}
    </div>
  );
}

/** コードの1行。startは、ブロックの先頭から数えた位置。 */
function Colored({ text, start, tokens }: { text: string; start: number; tokens: CodeToken[] }) {
  const nodes: ReactNode[] = [];
  let from = 0;
  for (const token of tokens) {
    const begin = Math.max(0, token.start - start);
    const end = Math.min(text.length, token.end - start);
    if (begin >= end) continue;
    nodes.push(text.slice(from, begin));
    nodes.push(
      <span key={begin} className={`code-${token.kind}`}>
        {text.slice(begin, end)}
      </span>,
    );
    from = end;
  }
  return [...nodes, text.slice(from)];
}

function classOf(line: Line): string {
  const kind =
    line.kind === 'heading'
      ? `heading-${line.level}`
      : line.kind === 'text'
        ? ''
        : `${line.kind}-line`;
  return [kind, line.indent > 0 ? 'indented' : ''].filter(Boolean).join(' ');
}

const indentOf = ({ indent }: Line) =>
  indent > 0 ? { marginInlineStart: `${indent * 1.5}rem` } : undefined;

interface LineTextProps {
  line: Line;
  slug: string | null;
  hasFigures: boolean;
}

function LineText({ line, slug, hasFigures }: LineTextProps) {
  const nodes: ReactNode[] = [];
  let from = 0;
  const show = (start: number, end: number) => <Spans spans={slice(line.spans, start, end)} />;
  for (const reference of scanReferences(maskedLine(line))) {
    const { start, end } = reference;
    nodes.push(<Fragment key={`before-${start}`}>{show(from, start)}</Fragment>);
    nodes.push(
      <ReferenceText key={start} slug={slug} hasFigures={hasFigures} reference={reference}>
        {reference.parts.map((part) =>
          part.syntax ? null : <Fragment key={part.start}>{show(part.start, part.end)}</Fragment>,
        )}
      </ReferenceText>,
    );
    from = end;
  }
  return [...nodes, <Fragment key="rest">{show(from, Number.POSITIVE_INFINITY)}</Fragment>];
}

interface ReferenceTextProps {
  slug: string | null;
  hasFigures: boolean;
  reference: Reference;
  children: ReactNode;
}

function ReferenceText({ slug, hasFigures, reference, children }: ReferenceTextProps) {
  const { target } = reference;
  if (target.kind === 'mention') return children;
  if (hasFigures && target.kind === 'icon') return <Icon name={target.name} />;
  if (hasFigures && target.kind === 'image' && slug !== null) {
    return <Picture slug={slug} url={target.url} alt={target.alt} />;
  }
  if (target.kind === 'icon') return target.name;
  const label = target.kind === 'image' ? target.alt || urlLabel(target.url) : children;
  if (slug === null) return <span className="ref">{label}</span>;
  if (target.kind === 'note') {
    return (
      <NoteLink slug={slug} title={target.title}>
        {label}
      </NoteLink>
    );
  }
  return <UrlLink url={target.url}>{label}</UrlLink>;
}

const Icon = ({ name }: { name: string }) => (
  <span className="ref-figure" title={name}>
    <Avatar name={name} photoUrl={null} />
    <span className="unseen">{name}</span>
  </span>
);

const Spans = ({ spans }: { spans: readonly Span[] }) =>
  spans.map(({ text, formats }, index) =>
    formats.length ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: 書式の区切りは、行の中の順番でしか区別できない
      <span key={index} className={formats.join(' ')}>
        {text}
      </span>
    ) : (
      text
    ),
  );

function slice(spans: readonly Span[], start: number, end: number): Span[] {
  let at = 0;
  return spans.flatMap(({ text, formats }) => {
    const part = text.slice(Math.max(0, start - at), Math.max(0, end - at));
    at += text.length;
    return part ? [{ text: part, formats }] : [];
  });
}
