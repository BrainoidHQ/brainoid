import { pageKey } from '@brainoid/contract';
import { createContext, type ReactNode, useContext } from 'react';
import { Link } from 'react-router';
import { linkPath, publicPagePath } from '../links.ts';

/** 一般公開したページを読む画面で、行き先も公開しているリンク。`pageKey` から、公開のURLの番号を引く。 */
export const PublicLinks = createContext<ReadonlyMap<string, string> | null>(null);

interface PageLinkProps {
  slug: string;
  title: string;
  children: ReactNode;
}

/** ほかのページへのリンク。一般公開したページでは、行き先も公開しているときだけ押せる。 */
export function PageLink({ slug, title, children }: PageLinkProps) {
  const publicLinks = useContext(PublicLinks);
  if (!publicLinks) return <Link to={linkPath(slug, title)}>{children}</Link>;
  const publicId = publicLinks.get(pageKey(title));
  return publicId ? <Link to={publicPagePath(publicId)}>{children}</Link> : children;
}
