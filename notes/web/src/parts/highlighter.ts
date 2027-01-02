import highlighter from 'highlight.js/lib/common';
import dart from 'highlight.js/lib/languages/dart';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import elixir from 'highlight.js/lib/languages/elixir';
import haskell from 'highlight.js/lib/languages/haskell';
import nginx from 'highlight.js/lib/languages/nginx';
import powershell from 'highlight.js/lib/languages/powershell';
import scala from 'highlight.js/lib/languages/scala';
import type { CodeToken, TokenKind } from './code-tokens.ts';

/** コードを読み分ける部品。大きいので、コードがある画面でだけ読み込む（code-tokens.ts）。 */

for (const [name, language] of Object.entries({
  dart,
  dockerfile,
  elixir,
  haskell,
  nginx,
  powershell,
  scala,
})) {
  highlighter.registerLanguage(name, language);
}

/** これより長いコードは、打つたびに待たされるので、色を付けない。 */
const MAX_LENGTH = 100_000;

/** 知らない言語なら、色を付けない。言葉から言語を推し量ると、よく外れる。 */
export function tokenize(code: string, language: string): CodeToken[] {
  if (code.length > MAX_LENGTH || !highlighter.getLanguage(language)) return [];
  return readTokens(highlighter.highlight(code, { language, ignoreIllegals: true }).value);
}

/** 部品が返すHTMLから、色を付ける範囲を読み取る。HTMLとしては使わない。 */
function readTokens(html: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  const open: (TokenKind | null)[] = [];
  let at = 0;
  for (const [part, classes] of html.matchAll(
    /<span class="([^"]*)">|<\/span>|&[#\w]+;|[^<&]+|[<&]/g,
  )) {
    if (classes !== undefined) open.push(kindOf(classes) ?? open.at(-1) ?? null);
    else if (part === '</span>') open.pop();
    else {
      const start = at;
      at += part.length > 1 && part.startsWith('&') ? 1 : part.length;
      const kind = open.at(-1);
      const last = tokens.at(-1);
      if (kind && last?.kind === kind && last.end === start) last.end = at;
      else if (kind) tokens.push({ start, end: at, kind });
    }
  }
  return tokens;
}

const KINDS: Record<string, TokenKind> = {
  comment: 'comment',
  quote: 'comment',
  keyword: 'keyword',
  'selector-tag': 'keyword',
  meta: 'keyword',
  string: 'string',
  regexp: 'string',
  char: 'string',
  link: 'string',
  code: 'string',
  number: 'number',
  literal: 'number',
  symbol: 'number',
  bullet: 'number',
  title: 'title',
  section: 'title',
  name: 'title',
  'selector-id': 'title',
  'selector-class': 'title',
  type: 'type',
  built_in: 'type',
  attr: 'attribute',
  attribute: 'attribute',
  variable: 'attribute',
  'template-variable': 'attribute',
  'selector-attr': 'attribute',
  'selector-pseudo': 'attribute',
  addition: 'added',
  deletion: 'removed',
};

/** 「hljs-title class_」のような名前から、色の種類を決める。 */
function kindOf(classes: string): TokenKind | null {
  const [name = '', detail] = classes.split(' ');
  if (detail === 'class_') return 'type';
  if (detail === 'language_') return 'keyword';
  return KINDS[name.replace('hljs-', '')] ?? null;
}
