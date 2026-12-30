import {
  IMPORT_BATCH_MAX,
  IMPORT_NOTE_MAX,
  type ImportNotes,
  NOTE_TITLE_MAX,
  noteTitleSchema,
} from '@brainoid/contract';
import {
  type CosenseExport,
  type CosensePage,
  convertCosensePage,
  formatMarkdown,
  isIndexFile,
  lineText,
  parseMarkdown,
  readNoteFile,
} from '@brainoid/document';

export type ImportNote = ImportNotes['notes'][number];

/** 1回に送る大きさ。サーバーの上限（8MB）に収める。大きいと、時間内に終わらず、ほかの人の取り込みも待たせる。 */
const BATCH_CHARACTERS = 1_000_000;
/** 1回に選べるファイルの、合わせた大きさ。読み込む前に確かめる。大きすぎると、画面が固まるか、落ちる。 */
const FILES_MAX_BYTES = 200 * 1024 * 1024;
/** これより大きいMarkdownは、読むまでもなく長すぎる。UTF-8では、1文字が3バイトまで。 */
const MARKDOWN_MAX_BYTES = IMPORT_NOTE_MAX * 3;

/** 選んだファイルを読み、取り込むノートにする。変換はブラウザの中で済ませる。 */
export async function readImportFiles(
  files: readonly File[],
): Promise<{ notes: ImportNote[]; problem: string | null }> {
  if (files.reduce((sum, { size }) => sum + size, 0) > FILES_MAX_BYTES) {
    return {
      notes: [],
      problem: `ファイルが大きすぎて読み取れません。1回に選べるのは、合わせて${FILES_MAX_BYTES / 1024 / 1024}MBまでです。分けてから、もう一度選んでください`,
    };
  }
  const found: ImportNote[] = [];
  const failed: string[] = [];
  const long: string[] = [];
  const add = (note: ImportNote) => {
    if (note.markdown.length > IMPORT_NOTE_MAX) long.push(note.title);
    else found.push(note);
  };
  for (const file of files) {
    const isCosense = file.name.endsWith('.json');
    if (!isCosense && file.size > MARKDOWN_MAX_BYTES) {
      long.push(file.name);
      continue;
    }
    try {
      const text = await file.text();
      if (isCosense) {
        const { notes, tooLong } = readCosense(text);
        for (const note of notes) add(note);
        long.push(...tooLong);
      }
      // 書き出したものに付く、すべてのノートの一覧。ノートではない。
      else if (!isIndexFile(text)) add(readMarkdown(file, text));
    } catch {
      failed.push(file.name);
    }
  }
  const problems = [
    failed.length &&
      `読み取れないファイルがありました：${failed.join('、')}。Cosenseの「Export pages」で書き出したJSONか、Markdownのファイルを選んでください`,
    long.length &&
      `長すぎて取り込めないノートがありました：${long.join('、')}。1つのノートは${IMPORT_NOTE_MAX / 10_000}万文字までです。分けてから、もう一度選んでください`,
  ].filter(Boolean);
  return {
    notes: found,
    problem: problems.length ? problems.join('。') : null,
  };
}

/** 長すぎるページは、変換せずに、名前だけを返す。 */
function readCosense(text: string): { notes: ImportNote[]; tooLong: string[] } {
  const { pages } = JSON.parse(text) as CosenseExport;
  if (!Array.isArray(pages)) throw new Error('Cosenseの形ではありません');
  const isLong = (page: CosensePage) => sizeOf(page) > IMPORT_NOTE_MAX;
  return {
    notes: pages
      .filter((page) => !isLong(page))
      .map((page) => ({
        title: toTitle(page.title),
        markdown: formatMarkdown(convertCosensePage(page)),
        ...(page.created ? { createdAt: toIso(page.created * 1000) } : {}),
        ...(page.updated ? { updatedAt: toIso(page.updated * 1000) } : {}),
      })),
    tooLong: pages.filter(isLong).map(({ title }) => toTitle(title)),
  };
}

const sizeOf = ({ lines }: CosensePage) =>
  lines.reduce((sum, line) => sum + (typeof line === 'string' ? line : line.text).length, 0);

/** タイトルが書かれていなければ、1行目の見出しか、ファイル名を使う。 */
function readMarkdown(file: File, text: string): ImportNote {
  const { title: written, kind, facts, rest } = readNoteFile(text.replace(/^\uFEFF/, ''));
  const lines = parseMarkdown(rest);
  const [first] = lines;
  let title = written ?? file.name.replace(/\.[^.]+$/, '');
  if (
    written === null &&
    first?.kind === 'heading' &&
    first.level === 1 &&
    lineText(first).trim()
  ) {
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
  const cleaned = title
    .trim()
    .replaceAll('[', '［')
    .replaceAll(']', '］')
    .replace(/^\//, '／')
    .slice(0, NOTE_TITLE_MAX)
    .replace(/(?<=.)\.icon$/, '．icon');
  return noteTitleSchema.catch('無題').parse(cleaned);
}

export function* splitIntoBatches(notes: readonly ImportNote[]): Generator<ImportNote[]> {
  let batch: ImportNote[] = [];
  let size = 0;
  for (const note of notes) {
    if (batch.length === IMPORT_BATCH_MAX || (batch.length && size > BATCH_CHARACTERS)) {
      yield batch;
      batch = [];
      size = 0;
    }
    batch.push(note);
    size += note.markdown.length;
  }
  if (batch.length) yield batch;
}
