import {
  IMPORT_BATCH_MAX,
  type ImportPages,
  PAGE_TITLE_MAX,
  pageTitleSchema,
} from '@brainoid/contract';
import {
  type CosenseExport,
  convertCosensePage,
  formatMarkdown,
  lineText,
  parseMarkdown,
  readPageFile,
} from '@brainoid/document';

export type ImportPage = ImportPages['pages'][number];

/** 1回に送る大きさ。サーバーの上限（24MB）に、余裕を持って収める。 */
const BATCH_CHARACTERS = 4_000_000;

/** 選んだファイルを読み、取り込むページにする。変換はブラウザの中で済ませる。 */
export async function readImportFiles(
  files: readonly File[],
): Promise<{ pages: ImportPage[]; problem: string | null }> {
  const pages: ImportPage[] = [];
  const failed: string[] = [];
  for (const file of files) {
    try {
      const text = await file.text();
      if (file.name.endsWith('.json')) pages.push(...readCosense(text));
      else pages.push(readMarkdown(file, text));
    } catch {
      failed.push(file.name);
    }
  }
  const problem = failed.length
    ? `読み取れないファイルがありました：${failed.join('、')}。Cosenseの「Export pages」で書き出したJSONか、Markdownのファイルを選んでください`
    : null;
  return { pages, problem };
}

function readCosense(text: string): ImportPage[] {
  const exported = JSON.parse(text) as CosenseExport;
  if (!Array.isArray(exported.pages)) throw new Error('Cosenseの形ではありません');
  return exported.pages.map((page) => ({
    title: toTitle(page.title),
    markdown: formatMarkdown(convertCosensePage(page)),
    ...(page.created ? { createdAt: toIso(page.created * 1000) } : {}),
    ...(page.updated ? { updatedAt: toIso(page.updated * 1000) } : {}),
  }));
}

/** 1行目が見出しなら、それをタイトルにする。なければファイル名を使う。 */
function readMarkdown(file: File, text: string): ImportPage {
  const { kind, facts, rest } = readPageFile(text.replace(/^\uFEFF/, ''));
  const lines = parseMarkdown(rest);
  const [first] = lines;
  let title = file.name.replace(/\.[^.]+$/, '');
  if (first?.kind === 'heading' && first.level === 1 && lineText(first).trim()) {
    title = lineText(first);
    lines.shift();
    if (lines[0] && !lineText(lines[0]).trim()) lines.shift();
  }
  while (lines.length > 0 && !lineText(lines[lines.length - 1] as (typeof lines)[number])) {
    lines.pop();
  }
  return {
    title: toTitle(title),
    kind,
    facts,
    markdown: formatMarkdown(lines),
    updatedAt: toIso(file.lastModified),
  };
}

const toIso = (time: number) => new Date(time).toISOString();

/** タイトルに使えない文字は、よく似た文字に置き換える。 */
function toTitle(title: string): string {
  const cleaned = title.replaceAll('[', '［').replaceAll(']', '］').slice(0, PAGE_TITLE_MAX);
  return pageTitleSchema.catch('無題').parse(cleaned);
}

export function* splitIntoBatches(pages: readonly ImportPage[]): Generator<ImportPage[]> {
  let batch: ImportPage[] = [];
  let size = 0;
  for (const page of pages) {
    if (batch.length === IMPORT_BATCH_MAX || (batch.length && size > BATCH_CHARACTERS)) {
      yield batch;
      batch = [];
      size = 0;
    }
    batch.push(page);
    size += page.markdown.length;
  }
  if (batch.length) yield batch;
}
