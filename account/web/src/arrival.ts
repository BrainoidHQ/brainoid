import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router';

/** `/account#balance` のように開いたら、その節まで送る。中身が届いて、高さが決まってから送る。 */
export function useArrival(name: string, isReady: boolean) {
  const { hash } = useLocation();
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (isReady && hash === name) section.current?.scrollIntoView();
  }, [isReady, hash, name]);
  return section;
}
