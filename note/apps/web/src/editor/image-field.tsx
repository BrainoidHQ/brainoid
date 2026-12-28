import { $insertImage, imageText } from '@brainoid/document';
import type { LexicalEditor } from 'lexical';
import { type FormEvent, useState } from 'react';

interface ImageFieldProps {
  editor: LexicalEditor;
  left: number;
  top: number;
  onClose: () => void;
}

/** 「/」のメニューで「画像」を選んだ場所に出る、URLを入れる欄。 */
export function ImageField({ editor, left, top, onClose }: ImageFieldProps) {
  const [url, setUrl] = useState('');
  const [isWrong, setWrong] = useState(false);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!imageText(url.trim())) {
      setWrong(true);
      return;
    }
    // 欄を開いた間も、本文のカーソルは、開いたときの場所に残っている。
    editor.update(() => $insertImage(url.trim()), { discrete: true });
    finish();
  }
  function finish() {
    onClose();
    editor.focus();
  }
  return (
    <form
      className="suggestions image-field"
      // 狭い画面でも、右の端からはみ出さない。
      style={{ left: `clamp(0px, ${left}px, 100% - 21rem)`, top }}
      onSubmit={submit}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') finish();
      }}
    >
      <input
        // biome-ignore lint/a11y/noAutofocus: 「画像」を選んだ人が、続けてURLを貼る欄
        autoFocus
        aria-label="画像のURL"
        aria-invalid={isWrong}
        placeholder="画像のURLを貼り付け"
        inputMode="url"
        autoComplete="off"
        value={url}
        onChange={(event) => {
          setUrl(event.currentTarget.value);
          setWrong(false);
        }}
      />
      <button type="submit">追加</button>
      {isWrong && <small role="alert">「https://」で始まるURLを入力してください</small>}
    </form>
  );
}
