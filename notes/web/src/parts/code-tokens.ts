/** コードの色分け。本文の画面（editor/code-colors.ts）と、読むだけの画面（markdown-view.tsx）で使う。 */

export const TOKEN_KINDS = [
  'comment',
  'keyword',
  'string',
  'number',
  'title',
  'type',
  'attribute',
  'added',
  'removed',
] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];

export interface CodeToken {
  start: number;
  end: number;
  kind: TokenKind;
}

export type Tokenize = (code: string, language: string) => CodeToken[];

let loading: Promise<Tokenize | null> | null = null;

/** 読み分ける部品を、使うときに1度だけ読み込む。読み込めなければ、色を付けずに見せる。 */
export function loadTokenizer(): Promise<Tokenize | null> {
  loading ??= import('./highlighter.ts').then(
    ({ tokenize }) => tokenize,
    () => {
      loading = null;
      return null;
    },
  );
  return loading;
}

/** 選べる言語。valueはMarkdownに書く名前で、aliasesは同じ言語のほかの書き方。 */
export const LANGUAGES: readonly { value: string; label: string; aliases?: readonly string[] }[] = [
  { value: 'bash', label: 'Bash', aliases: ['sh', 'zsh', 'shell', 'console'] },
  { value: 'c', label: 'C', aliases: ['h'] },
  { value: 'cpp', label: 'C++', aliases: ['c++', 'cc', 'hpp'] },
  { value: 'csharp', label: 'C#', aliases: ['cs', 'c#'] },
  { value: 'css', label: 'CSS' },
  { value: 'dart', label: 'Dart' },
  { value: 'diff', label: 'Diff', aliases: ['patch'] },
  { value: 'dockerfile', label: 'Dockerfile', aliases: ['docker'] },
  { value: 'elixir', label: 'Elixir', aliases: ['ex', 'exs'] },
  { value: 'go', label: 'Go', aliases: ['golang'] },
  { value: 'graphql', label: 'GraphQL', aliases: ['gql'] },
  { value: 'haskell', label: 'Haskell', aliases: ['hs'] },
  { value: 'html', label: 'HTML', aliases: ['xhtml'] },
  { value: 'java', label: 'Java' },
  { value: 'js', label: 'JavaScript', aliases: ['javascript', 'jsx', 'mjs', 'cjs'] },
  { value: 'json', label: 'JSON', aliases: ['jsonc', 'json5'] },
  { value: 'kotlin', label: 'Kotlin', aliases: ['kt'] },
  { value: 'lua', label: 'Lua' },
  { value: 'makefile', label: 'Makefile', aliases: ['mk', 'make'] },
  { value: 'markdown', label: 'Markdown', aliases: ['md'] },
  { value: 'nginx', label: 'Nginx' },
  { value: 'php', label: 'PHP' },
  { value: 'powershell', label: 'PowerShell', aliases: ['ps1', 'pwsh', 'ps'] },
  { value: 'python', label: 'Python', aliases: ['py'] },
  { value: 'r', label: 'R' },
  { value: 'ruby', label: 'Ruby', aliases: ['rb'] },
  { value: 'rust', label: 'Rust', aliases: ['rs'] },
  { value: 'scala', label: 'Scala' },
  { value: 'scss', label: 'SCSS' },
  { value: 'sql', label: 'SQL' },
  { value: 'swift', label: 'Swift' },
  { value: 'toml', label: 'TOML', aliases: ['ini'] },
  { value: 'ts', label: 'TypeScript', aliases: ['typescript', 'tsx', 'mts', 'cts'] },
  { value: 'xml', label: 'XML', aliases: ['svg'] },
  { value: 'yaml', label: 'YAML', aliases: ['yml'] },
];

/** 言語の名前。知らない言語なら、書いてあるまま。 */
export function languageLabel(language: string): string {
  const key = language.toLowerCase();
  const known = LANGUAGES.find(({ value, aliases }) => value === key || aliases?.includes(key));
  return known?.label ?? language;
}
