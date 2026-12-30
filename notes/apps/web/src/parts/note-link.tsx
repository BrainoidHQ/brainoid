import { noteKey } from '@brainoid/contract';
import { createContext, type ReactNode, useContext } from 'react';
import { Link } from 'react-router';
import { linkPath } from '../links.ts';

/** 一般公開したノートを読む画面で、行き先も公開しているリンク。`noteKey` から、行き先を引く。 */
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
