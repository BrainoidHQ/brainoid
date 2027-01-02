import { useState } from 'react';

/** 作った直後にだけ見せる、人に送るためのリンク。 */
export function FreshLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(link);
    setCopied(true);
  }

  return (
    <div className="fresh">
      <label>
        このリンクを送ってください。表示されるのは今回だけです
        <input readOnly value={link} onFocus={(event) => event.currentTarget.select()} />
      </label>
      <button type="button" className="primary" onClick={copy}>
        リンクをコピー
      </button>
      <span role="status">{copied && 'コピーしました'}</span>
    </div>
  );
}
