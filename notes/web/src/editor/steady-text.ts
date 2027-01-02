import { type RefObject, useEffect } from 'react';

/**
 * 本文を書いている間に、上の欄が増えたり減ったりしても、書いている行を画面の中で動かさない。
 * AIや、ほかの人が欄を埋めると起きる。ブラウザが自分で合わせたときは、何もしない。
 */
export function useSteadyText(area: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const facts = area.current;
    if (!facts) return;
    const text = () => document.querySelector<HTMLElement>('.text');
    const placeOf = () => text()?.getBoundingClientRect().top ?? 0;
    const heightOf = () => facts.getBoundingClientRect().height;
    let height = heightOf();
    let place = placeOf();
    // 欄の高さが変わったことを、まだ知らされていないうちに呼ばれることもある。その分は、ずれとして残しておく。
    const remember = () => {
      place = placeOf() - (heightOf() - height);
    };
    const resizing = new ResizeObserver(() => {
      const moved = placeOf() - place;
      if (moved && document.activeElement === text()) window.scrollBy(0, moved);
      height = heightOf();
      place = placeOf();
    });
    resizing.observe(facts);
    const events = ['scroll', 'resize', 'keydown', 'focusin'];
    for (const name of events) window.addEventListener(name, remember, { passive: true });
    return () => {
      resizing.disconnect();
      for (const name of events) window.removeEventListener(name, remember);
    };
  }, [area]);
}
