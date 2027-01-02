import { checkImage } from '@brainoid/drive-web/shrink.ts';
import { $insertImages, $removeImage, fileUrl } from '@brainoid/notes-document';
import type { YCollabBinding } from '@lexical/y';
import { $onUpdate, type LexicalEditor } from 'lexical';
import { refuseImage, sendImage } from '../images/images.ts';

/**
 * 選んだ画像を、本文のカーソルの場所に入れ、送り始める。
 * 送り終えるのを待たないので、すぐに続きを書ける。入れられなかった画像は、本文から外す。
 */
export function insertImages(
  editor: LexicalEditor,
  collab: YCollabBinding,
  slug: string,
  files: readonly File[],
): void {
  if (!editor.isEditable()) return;
  const sent = files.flatMap((file) => {
    const problem = checkImage(file);
    if (problem) refuseImage(file, problem);
    return problem ? [] : [{ id: crypto.randomUUID(), file }];
  });
  if (!sent.length) return;
  // 直前に打った文字とは別に、元に戻せるようにする。
  collab.binding.undoManager?.stopCapturing();
  const send = () => {
    for (const { id, file } of sent) {
      sendImage(slug, id, file, () =>
        editor.update(() => $removeImage(fileUrl(id)), { discrete: true }),
      );
    }
  };
  const refuse = () => {
    for (const { file } of sent) refuseImage(file, 'コードの中に画像は追加できません');
  };
  editor.update(() => $onUpdate($insertImages(sent.map(({ id }) => fileUrl(id))) ? send : refuse), {
    discrete: true,
  });
  editor.focus();
}
