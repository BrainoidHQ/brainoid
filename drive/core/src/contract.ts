/** ファイルの預け方について、APIと画面が共有する約束。 */

/** ファイルの送り先。この期限だけ使え、この大きさのものしか受け取らない。 */
export interface Upload {
  url: string;
  headers: Record<string, string>;
}
