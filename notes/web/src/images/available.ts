let hasImages = false;
let hasFiles = false;

/** このサーバーが画像を預かれるかと、容量の画面があるかは、起動したときに受け取る。 */
export function prepareImages(images: boolean, recordings: boolean): void {
  hasImages = images;
  hasFiles = images || recordings;
}
/** falseなら、外にある画像のURLだけを入れられる。 */
export const canAddImages = () => hasImages;
export const serverHasFiles = () => hasFiles;
