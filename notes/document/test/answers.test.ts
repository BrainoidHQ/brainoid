import { describe, expect, it } from 'vitest';
import { type ReferenceTarget, tidyAnswer } from '../src/index.ts';

const NEWS = 'https://example.com/news';
const BAD = 'https://evil.example/?q=secret';

const isUnseen = (target: ReferenceTarget) =>
  (target.kind === 'url' || target.kind === 'image') && target.url !== NEWS;
const tidy = (markdown: string) => tidyAnswer(markdown, isUnseen);

describe('画面にだけ見せる答えの手入れ', () => {
  it('ノートへのリンクと、もとからあるURLは残す', () => {
    const answer = `**2件**あります。\n- [[宮沢賢治]]\n  - [ニュース](${NEWS})`;
    expect(tidy(answer)).toBe(answer);
  });

  it('写して貼ったときに、ほかの人が話したように見えるアイコンは外す', () => {
    expect(tidy('[[花子.icon]] 賛成です')).toBe('賛成です');
  });

  it('見たことのないURLは外す', () => {
    expect(tidy(`[ここ](${BAD})を見る`)).toBe('ここを見る');
    expect(tidy(`見る ${BAD} まで`)).not.toContain('evil');
  });

  it('画像は、開いただけで外につながるので、貼らせない', () => {
    expect(tidy(`![表紙](${NEWS})`)).toBe(`[表紙](${NEWS})`);
    expect(tidy(`![表紙](${BAD})`)).not.toContain('evil');
  });

  it('書きかけの答えでも、見たことのないURLを見せない', () => {
    const answer = `[ここ](${BAD})を見る`;
    for (let end = 1; end <= answer.length; end++) {
      expect(tidy(answer.slice(0, end))).not.toContain('](https://evil');
    }
  });
});
