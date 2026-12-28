import type { PageFacts } from '@brainoid/contract';
import { readImage, scanReferences } from '@brainoid/document';
import { Fragment, type ReactNode, useMemo } from 'react';
import { Link } from 'react-router';
import { linkPath, pagePath } from '../links.ts';
import { Picture } from './picture.tsx';

/** プロパティの値。中のリンクは押せる。画像は、人が画像として入れた値だけを見せ、ほかのURLはリンクにする。 */
export function ValueText({ slug, text }: { slug: string; text: string }) {
  return useMemo(() => {
    const image = readImage(text);
    if (image) return <Picture {...image} />;
    const parts: ReactNode[] = [];
    let from = 0;
    for (const { start, end, target } of scanReferences(text)) {
      parts.push(text.slice(from, start));
      from = end;
      if (target.kind === 'page') {
        parts.push(
          <Link key={start} to={linkPath(slug, target.title)}>
            {target.isMention && '@'}
            {target.title}
          </Link>,
        );
      } else if (target.kind === 'icon') {
        parts.push(target.name);
      } else if (target.kind === 'mention') {
        parts.push(text.slice(start, end));
      } else {
        const label = text.slice(start, end).match(/^!?\[([^\]]+)\]/)?.[1];
        parts.push(
          <a key={start} href={target.url} target="_blank" rel="noreferrer">
            {label ?? target.url}
          </a>,
        );
      }
    }
    return [...parts, text.slice(from)];
  }, [slug, text]);
}

/** 値を並べる。文字の値は「、」で区切る。 */
export const ValueTexts = ({ slug, values }: { slug: string; values: readonly string[] }) =>
  values.map((value, index) => (
    <Fragment key={value}>
      {index > 0 && '、'}
      <ValueText slug={slug} text={value} />
    </Fragment>
  ));

/** 書き換えない場所で見せる、型とプロパティ。 */
export function FactList({ slug, facts }: { slug: string; facts: PageFacts }) {
  const { type, properties } = facts;
  if (type === null && !properties.length) return null;
  return (
    <dl className="fact-list">
      {type !== null && (
        <div className="fact">
          <dt className="fact-name">型</dt>
          <dd>
            <Link to={pagePath(slug, type)}>{type}</Link>
          </dd>
        </div>
      )}
      {properties.map(({ name, values }) => (
        <div key={name} className="fact">
          <dt className="fact-name">{name}</dt>
          <dd>
            <ValueTexts slug={slug} values={values} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** 値の、画面で読めるとおりの文字。並べ替えに使う。 */
export const plainValue = (text: string) =>
  text
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim();
