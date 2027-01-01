import type { Upload } from '@brainoid/contract';

/**
 * ファイルの中身の置き場。別の置き場に替えるときは、これを満たすものを1つ作る。
 *
 * 中身は、画面と置き場のあいだで直接やりとりし、APIは通さない。Cloud Runが1回に受け取れるのは32MBまでで、
 * 録音はそれより大きくなる。
 */
export interface FileStorage {
  /** この大きさのファイルを、1度だけ置ける送り先。 */
  uploadTo(key: string, file: { type: string; size: number }): Promise<Upload>;
  /** 短い間だけ開けるURL。渡す前に、見てよい人かを確かめること。 */
  linkTo(key: string): Promise<string>;
  /** 届いている大きさ。まだ届いていなければnull。 */
  sizeOf(key: string): Promise<number | null>;
  /** ほかのプログラムに、中身を読ませるときに渡す。 */
  sourceOf(key: string): Promise<FileSource>;
  /** もうなければ、何もしない。 */
  remove(key: string): Promise<void>;
}

export interface FileSource {
  /** ファイルの場所か、URL。 */
  path: string;
  /** URLを読むときに付けるヘッダー。 */
  headers: Record<string, string>;
}

/** 開けるURLと、送り先を使える時間。大きなファイルを、遅い回線で送っても足りるようにする。 */
export const LINK_SECONDS = 10 * 60;
export const UPLOAD_SECONDS = 60 * 60;
