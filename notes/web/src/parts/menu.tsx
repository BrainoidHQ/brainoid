import { type ReactNode, useEffect, useRef } from 'react';

/** 「…」を押すと開く、小さな操作の一覧。選ぶか、外を押すと閉じる。 */
export function Menu({ label, children }: { label: string; children: ReactNode }) {
  const details = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const close = (event: Event) => {
      const element = details.current;
      if (!element?.open) return;
      const isEscape = event instanceof KeyboardEvent && event.key === 'Escape';
      const isOutside = event.type === 'pointerdown' && !element.contains(event.target as Node);
      const isChosen = event.type === 'click' && event.target instanceof HTMLButtonElement;
      if (isEscape || isOutside || isChosen) element.open = false;
    };
    const events = ['pointerdown', 'click', 'keydown'];
    for (const name of events) document.addEventListener(name, close);
    return () => {
      for (const name of events) document.removeEventListener(name, close);
    };
  }, []);

  return (
    <details ref={details} className="menu">
      <summary aria-label={label}>…</summary>
      <div>{children}</div>
    </details>
  );
}
