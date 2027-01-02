import { dayOf } from '@brainoid/notes-contract';
import { useSyncExternalStore } from 'react';

const CHECK_MS = 30_000;

/** 端末の時計で見た、今日の日付。開いたまま0時を過ぎたら、次の日に変わる。 */
export const useToday = (): string => useSyncExternalStore(subscribe, () => dayOf(new Date()));

function subscribe(onChange: () => void): () => void {
  const timer = setInterval(onChange, CHECK_MS);
  // スマホでは、隠れている間は時計が止まる。戻ってきたときにも確かめる。
  document.addEventListener('visibilitychange', onChange);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onChange);
  };
}
