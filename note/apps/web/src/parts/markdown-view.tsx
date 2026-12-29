import {
  type Line,
  lineText,
  maskedLine,
  parseMarkdown,
  type Reference,
  type Span,
  scanReferences,
} from '@brainoid/document';
import { Fragment, type ReactNode, useMemo } from 'react';
import { Link } from 'react-router';
import { linkPath } from '../links.ts';

interface MarkdownViewProps {
  slug: string;
  markdown: string;
  /** falseなら、リンクの文字に色だけを付けて、押せないようにする。 */
  hasLinks?: boolean;
}

/**
 * 書き換えない場所で見せる、本文と同じ見た目の文章。
 * AIが書いたものも見せるので、画像は読み込まずに、リンクにする。
 */
export function MarkdownView({ slug, markdown, hasLinks = true }: MarkdownViewProps) {
  return useMemo(
    () => (
      <div className="markdown">
        {parseMarkdown(markdown).map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 行は、文章の中の順番でしか区別できない
          <p key={index} className={classOf(line)} style={indentOf(line)}>
            {lineText(line) ? <LineText line={line} slug={hasLinks ? slug : null} /> : <br />}
          </p>
        ))}
      </div>
    ),
    [slug, markdown, hasLinks],
  );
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

function LineText({ line, slug }: { line: Line; slug: string | null }) {
  const nodes: ReactNode[] = [];
  let from = 0;
  const show = (start: number, end: number) => <Spans spans={slice(line.spans, start, end)} />;
  for (const reference of scanReferences(maskedLine(line))) {
    const { start, end } = reference;
    nodes.push(<Fragment key={`before-${start}`}>{show(from, start)}</Fragment>);
    nodes.push(
      <ReferenceText key={start} slug={slug} reference={reference}>
        {reference.parts.map((part) =>
          part.syntax ? null : <Fragment key={part.start}>{show(part.start, part.end)}</Fragment>,
        )}
      </ReferenceText>,
    );
    from = end;
  }
  return [...nodes, <Fragment key="rest">{show(from, Number.POSITIVE_INFINITY)}</Fragment>];
}

function ReferenceText(props: { slug: string | null; reference: Reference; children: ReactNode }) {
  const { slug, reference, children } = props;
  const { target } = reference;
  if (target.kind === 'mention') return children;
  if (target.kind === 'icon') return target.name;
  const label = target.kind === 'image' ? target.alt || target.url : children;
  if (slug === null) return <span className="ref">{label}</span>;
  if (target.kind === 'page') return <Link to={linkPath(slug, target.title)}>{label}</Link>;
  return (
    <a href={target.url} target="_blank" rel="noreferrer">
      {label}
    </a>
  );
}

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
