import type { NoteFacts } from '@brainoid/notes-contract';
import { readImage, scanReferences } from '@brainoid/notes-document';
import { Fragment, type ReactNode, useMemo } from 'react';
import { NoteLink, UrlLink, urlLabel } from './note-link.tsx';
import { Picture } from './picture.tsx';

/** プロパティの値。中のリンクは押せる。画像は、人が画像として入れた値だけを見せ、ほかのURLはリンクにする。 */
export function ValueText({ slug, text }: { slug: string; text: string }) {
  return useMemo(() => {
    const image = readImage(text);
    if (image) return <Picture slug={slug} {...image} />;
    const parts: ReactNode[] = [];
    let from = 0;
    for (const { start, end, target } of scanReferences(text)) {
      parts.push(text.slice(from, start));
      from = end;
      if (target.kind === 'note') {
        parts.push(
          <NoteLink key={start} slug={slug} title={target.title}>
            {target.isMention && '@'}
            {target.title}
          </NoteLink>,
        );
      } else if (target.kind === 'icon') {
        parts.push(target.name);
      } else if (target.kind === 'mention') {
        parts.push(text.slice(start, end));
      } else {
        const label = text.slice(start, end).match(/^!?\[([^\]]+)\]/)?.[1];
        parts.push(
          <UrlLink key={start} url={target.url}>
            {label ?? urlLabel(target.url)}
          </UrlLink>,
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
export function FactList({ slug, facts }: { slug: string; facts: NoteFacts }) {
  const { type, properties } = facts;
  if (type === null && !properties.length) return null;
  return (
    <dl className="fact-list">
      {type !== null && (
        <div className="fact">
          <dt className="fact-name">型</dt>
          <dd>
            <NoteLink slug={slug} title={type}>
              {type}
            </NoteLink>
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
