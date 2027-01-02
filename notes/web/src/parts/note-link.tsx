import { noteKey } from '@brainoid/notes-contract';
import { fileIdOf } from '@brainoid/notes-document';
import { driveUrl } from '@brainoid/shared-web/urls.ts';
import { createContext, type ReactNode, useContext } from 'react';
import { Link } from 'react-router';
import { linkPath } from '../links.ts';

/**
 * 一般公開したノートを読む画面で、行き先も公開しているリンク。`noteKey` から、行き先を引く。
 * 参加者の画面ではnull。入れた画像を受け取る場所も、これで決める。
 */
export const PublicLinks = createContext<ReadonlyMap<string, string> | null>(null);

interface NoteLinkProps {
  slug: string;
  title: string;
  children: ReactNode;
}

/** ほかのノートへのリンク。一般公開したノートでは、行き先も公開しているときだけ押せる。 */
export function NoteLink({ slug, title, children }: NoteLinkProps) {
  const publicLinks = useContext(PublicLinks);
  if (!publicLinks) return <Link to={linkPath(slug, title)}>{children}</Link>;
  const path = publicLinks.get(noteKey(title));
  return path ? <Link to={path}>{children}</Link> : children;
}

/** URLへのリンク。入れたファイルなら、Driveのファイルの画面を開く。一般公開したノートでは、あることだけを文字で見せる。 */
export function UrlLink({ url, children }: { url: string; children: ReactNode }) {
  const isPublic = useContext(PublicLinks) !== null;
  if (fileIdOf(url)) return isPublic ? children : <a href={driveUrl(url)}>{children}</a>;
  return (
    <a href={url} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** 文字の代わりに、行き先を見せるとき。入れたファイルの番号は、読んでもわからない。 */
export const urlLabel = (url: string) => (fileIdOf(url) ? '画像' : url);
