import { describe, expect, it } from 'vitest';
import { Pacer } from '../../worker/src/pacer.ts';

const TICK_MS = 100;

/** 決まった間隔で受け取り、それぞれの回に見せた文字を並べる。pushesは、その時刻に届く文章。 */
function show(pushes: Record<number, string>): string[] {
  const pacer = new Pacer();
  const last = Math.max(...Object.keys(pushes).map(Number));
  const shown: string[] = [];
  for (let now = 0; now <= last || !pacer.isEmpty; now += TICK_MS) {
    if (now > 0 && !pacer.isEmpty) shown.push(pacer.take(now));
    const text = pushes[now];
    if (text) pacer.push(text, now);
  }
  return shown;
}

describe('打っているように見せる', () => {
  it('まとまって届いた文章を、同じくらいずつに分けて渡す', () => {
    const text = 'これは、一度に届いた短い返事です。';
    const shown = show({ 0: text });
    expect(shown.join('')).toBe(text);
    expect(shown.length).toBeGreaterThanOrEqual(5);
    expect(Math.max(...shown.map((part) => part.length))).toBeLessThanOrEqual(3);
  });

  it('どれだけ長くても、1秒はかけない', () => {
    const shown = show({ 0: 'あ'.repeat(5_000) });
    expect(shown.join('')).toHaveLength(5_000);
    expect(shown.length * TICK_MS).toBeLessThan(1_000);
  });

  it('続けて届くときも、間が空いたあとも、順番どおりに残らず渡す', () => {
    const pushes = { 0: 'あいう', 100: 'えお', 200: 'か'.repeat(90), 3000: 'きく', 3100: 'け' };
    expect(show(pushes).join('')).toBe(Object.values(pushes).join(''));
  });

  it('書き込みに時間がかかった回は、そのぶん多く渡して追いつく', () => {
    const pacer = new Pacer();
    pacer.push('あ'.repeat(70), 0);
    expect(pacer.take(100)).toHaveLength(10);
    expect(pacer.take(400)).toHaveLength(30);
    expect(pacer.takeAll()).toHaveLength(30);
    expect(pacer.isEmpty).toBe(true);
  });
});
