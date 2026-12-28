import type { ReactNode } from 'react';

/** 見せ方を切り替えるボタンの並び。 */
export const Choices = ({ label, children }: { label: string; children: ReactNode }) => (
  // biome-ignore lint/a11y/useSemanticElements: 入力ではなく、見せ方の切り替え
  <div className="choices" role="group" aria-label={label}>
    {children}
  </div>
);

export function Choice(props: { isChosen: boolean; onChoose: () => void; children: ReactNode }) {
  return (
    <button type="button" className="quiet" aria-pressed={props.isChosen} onClick={props.onChoose}>
      {props.children}
    </button>
  );
}
