import { useState } from 'react';

export function CopyButton({ text, className }: { text: string; className?: string }) {
  const [isCopied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  return (
    <button type="button" className={className} onClick={() => void copy()}>
      {isCopied ? 'コピーしました' : 'コピー'}
    </button>
  );
}
