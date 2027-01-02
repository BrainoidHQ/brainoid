import type { ListFiles, StoredFile } from '@brainoid/drive/contract';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { driveApi, filesKey } from './api.ts';

/** 見本を見るURLが切れる、少し前。 */
const LINK_MS = 8 * 60_000;
const links = new Map<string, { url: string; at: number }>();

/** 見るURLは、一覧を読むたびに変わる。切れるまでは前のものを使い、同じ画像を読み直さない。 */
function keepLink(file: StoredFile): StoredFile {
  if (!file.thumbUrl) return file;
  const held = links.get(file.id);
  if (held && Date.now() - held.at < LINK_MS) return { ...file, thumbUrl: held.url };
  links.set(file.id, { url: file.thumbUrl, at: Date.now() });
  return file;
}

/** 一覧。絞る条件が変わるたびに、初めから読む。 */
export function useFiles(wanted: ListFiles) {
  const list = useInfiniteQuery({
    queryKey: [...filesKey, 'list', wanted],
    queryFn: async ({ pageParam }) => {
      const { files, next } = await driveApi.listFiles({ ...wanted, after: pageParam });
      return { files: files.map(keepLink), next };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    // ほかの画面で入れたり、片付けたりしたものも、開くたびに確かめる。
    staleTime: 0,
  });
  return { list, files: list.data?.pages.flatMap((page) => page.files) ?? [] };
}

/** 時期を選ぶための、ファイルのある月。 */
export const useMonths = (wanted: ListFiles) =>
  useQuery({
    queryKey: [...filesKey, 'months', wanted],
    queryFn: () => driveApi.listMonths(wanted),
  });

export const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const monthFormat = new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'long' });
/** 例：2027年1月 */
export const formatMonth = (at: Date) => monthFormat.format(at);
/** 「2027-01」を、画面に出す形にする。 */
export function nameMonth(month: string): string {
  const [year = 0, number = 1] = month.split('-').map(Number);
  return formatMonth(new Date(year, number - 1, 1));
}
