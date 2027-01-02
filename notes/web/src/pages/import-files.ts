import {
  IMPORT_BATCH_MAX,
  IMPORT_NOTE_MAX,
  type ImportNotes,
  NOTE_TITLE_MAX,
  noteTitleSchema,
} from '@brainoid/notes-contract';
import {
  type CosenseExport,
  type CosensePage,
  convertCosensePage,
  formatMarkdown,
  isIndexFile,
  lineText,
  parseMarkdown,
  readNoteFile,
  unlinkStored,
} from '@brainoid/notes-document';
import { canAddImages } from '../images/available.ts';
import { readZip, type ZipEntry } from './zip.ts';

export type ImportNote = ImportNotes['notes'][number];

/** 1回に送る大きさ。サーバーの上限（8MB）に収める。大きいと、時間内に終わらず、ほかの人の取り込みも待たせる。 */
const BATCH_CHARACTERS = 1_000_000;
/** 1回に選べるファイルの、合わせた大きさ。読み込む前に確かめる。大きすぎると、画面が固まるか、落ちる。 */
const FILES_MAX_BYTES = 200 * 1024 * 1024;
/** これより大きいMarkdownは、読むまでもなく長すぎる。UTF-8では、1文字が3バイトまで。 */
const MARKDOWN_MAX_BYTES = IMPORT_NOTE_MAX * 3;

/** ノートと一緒に取り込む画像。ノートに先に番号を書いておき、ノートができてから送る。 */
export interface ImportImage {
  id: string;
  size: number;
  /** この画像を使っているノートのタイトル。 */
  titles: string[];
  read(): Promise<File>;
}

/** 選んだファイルか、選んだzipの中のファイル。 */
type Source = ZipEntry;

interface ReadFiles {
  notes: ImportNote[];
  images: ImportImage[];
  problem: string | null;
}

/** 選んだファイルを読み、取り込むノートと画像にする。変換はブラウザの中で済ませる。 */
export async function readImportFiles(files: readonly File[]): Promise<ReadFiles> {
  const failed: string[] = [];
  const long: string[] = [];
  const sources: Source[] = [];
  for (const file of files) {
    if (!file.name.toLowerCase().endsWith('.zip')) {
      sources.push({
        path: file.name,
        size: file.size,
        modifiedAt: file.lastModified,
        read: async () => file,
      });
      continue;
    }
    try {
      sources.push(...(await readZip(file)).filter(({ path }) => !HIDDEN.test(path)));
    } catch {
      failed.push(file.name);
    }
  }
  const isFromZip = files.some(({ name }) => name.toLowerCase().endsWith('.zip'));
  const pictures = sources.filter(({ path }) => IMAGE.test(path));
  const texts = sources.filter(
    ({ path }) => (isFromZip ? TEXT : ANY).test(path) && !IMAGE.test(path),
  );
  if (texts.reduce((sum, { size }) => sum + size, 0) > FILES_MAX_BYTES) {
    return {
      notes: [],
      images: [],
      problem: `ファイルが大きすぎて読み取れません。1回に選択できるのは合計${FILES_MAX_BYTES / 1024 / 1024}MBまでです。ファイルを分けて、もう一度選択してください`,
    };
  }
  const notes: ImportNote[] = [];
  const images = new Map<Source, ImportImage>();
  const add = (note: ImportNote) => {
    if (note.markdown.length > IMPORT_NOTE_MAX) long.push(note.title);
    else notes.push(note);
  };
  for (const source of texts) {
    const name = nameOf(source);
    const isCosense = name.toLowerCase().endsWith('.json');
    if (!isCosense && source.size > MARKDOWN_MAX_BYTES) {
      long.push(name);
      continue;
    }
    try {
      const text = await (await source.read()).text();
      if (isCosense) {
        const { notes, tooLong } = readCosense(text);
        for (const note of notes) add(note);
        long.push(...tooLong);
        continue;
      }
      // 書き出したものに付く、すべてのノートの一覧。ノートではない。
      if (isIndexFile(text)) continue;
      const used = new Set<ImportImage>();
      const note = readMarkdown(source, text, (path) => {
        const picture = canAddImages() ? findPicture(pictures, source.path, path) : undefined;
        if (!picture) return null;
        const image = images.get(picture) ?? toImage(picture);
        images.set(picture, image);
        used.add(image);
        return image.id;
      });
      add(note);
      for (const image of used) image.titles.push(note.title);
    } catch {
      failed.push(name);
    }
  }
  const problems = [
    failed.length &&
      `読み取れないファイルがありました：${failed.join('、')}。Brainoid Notesが書き出したzip、Cosenseの「Export pages」で書き出したJSON、Markdownのファイルのいずれかを選択してください`,
    long.length &&
      `長すぎて取り込めないノートがありました：${long.join('、')}。1つのノートに取り込めるのは${IMPORT_NOTE_MAX / 10_000}万文字までです。内容を分けて、もう一度選択してください`,
  ].filter(Boolean);
  return {
    notes,
    images: [...images.values()],
    problem: problems.length ? problems.join('。') : null,
  };
}

const ANY = /./;
/** zipの中では、ノートと画像のほかのファイルには、触れない。 */
const TEXT = /\.(?:json|md|markdown|txt)$/i;
const IMAGE = /\.(?:png|jpe?g|gif|webp|avif|hei[cf])$/i;
/** MacやObsidianがzipに入れる、人の目には見えないファイル。 */
const HIDDEN = /(?:^|\/)(?:\.|__MACOSX\/)/;

const nameOf = ({ path }: Source) => path.slice(path.lastIndexOf('/') + 1);

const toImage = (picture: Source): ImportImage => ({
  id: crypto.randomUUID(),
  size: picture.size,
  titles: [],
  read: async () => {
    const name = nameOf(picture);
    const content = await picture.read();
    return content instanceof File ? content : new File([content], name);
  },
});

/** ノートから見た場所にある画像。なければ、同じ名前の画像。ノートと画像だけを選んだときは、場所がわからない。 */
function findPicture(pictures: readonly Source[], from: string, path: string): Source | undefined {
  const parts = from.split('/').slice(0, -1);
  for (const part of path.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part) parts.push(part);
  }
  const place = parts.join('/').normalize();
  const name = parts.at(-1)?.normalize();
  const same = pictures.filter((picture) => nameOf(picture).normalize() === name);
  return (
    pictures.find((picture) => picture.path.normalize() === place) ??
    (same.length === 1 ? same[0] : undefined)
  );
}

/** 長すぎるページは、変換せずに、名前だけを返す。 */
function readCosense(text: string): { notes: ImportNote[]; tooLong: string[] } {
  const { pages } = JSON.parse(text) as CosenseExport;
  if (!Array.isArray(pages)) throw new Error('Cosenseの形式ではありません');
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
function readMarkdown(
  source: Source,
  text: string,
  findImage: (path: string) => string | null,
): ImportNote {
  const { title: written, kind, facts, rest } = readNoteFile(text.replace(/^\uFEFF/, ''));
  const properties = facts.properties.map(({ name, values }) => ({
    name,
    values: values.map((value) => unlinkStored(value, findImage)),
  }));
  const lines = parseMarkdown(unlinkStored(rest, findImage));
  const [first] = lines;
  let title = written ?? nameOf(source).replace(/\.[^.]+$/, '');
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
    facts: { ...facts, properties },
    markdown: formatMarkdown(lines),
    // zipの時刻には時差が書かれていないので、少し先の時刻に見えることがある。
    updatedAt: toIso(Math.min(source.modifiedAt, Date.now())),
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
