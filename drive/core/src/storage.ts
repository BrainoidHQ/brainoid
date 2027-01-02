import type { Upload } from '@brainoid/drive-contract';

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
  linkTo(key: string, file: LinkedFile): Promise<string>;
  /** 届いている大きさ。まだ届いていなければnull。 */
  sizeOf(key: string): Promise<number | null>;
  /** ほかのプログラムに、中身を読ませるときに渡す。 */
  sourceOf(key: string): Promise<FileSource>;
  /** 中身を、初めから終わりまで読む。 */
  read(key: string): Promise<ReadableStream<Uint8Array>>;
  /** もうなければ、何もしない。 */
  remove(key: string): Promise<void>;
}

export interface LinkedFile {
  type: string;
  /** 開かずに、この名前で保存してもらう。 */
  saveAs?: string | undefined;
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

/** encodeURIComponentが残す記号も、%に替える。ヘッダーでも、署名つきのURLでも、そう書く決まり。 */
export const encodeStrictly = (text: string): string =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** 開かずに保存してもらうための、Content-Dispositionの値。 */
export const attachment = (name: string): string =>
  `attachment; filename*=UTF-8''${encodeStrictly(name)}`;
