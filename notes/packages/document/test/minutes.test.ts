import * as Y from '@y/y';
import { describe, expect, it } from 'vitest';
import {
  $addMinutes,
  $nameSpeaker,
  $setTaskDay,
  formatMarkdown,
  parseMarkdown,
  readMinutes,
  type SpeakerName,
  speakersIn,
  undatedTasks,
} from '../src/index.ts';
import { createDocument, editDocument, readDocument } from '../src/server.ts';

const names = {
  hasNote: (title: string) => title === 'サイト改修',
  isMember: (name: string) => name === 'sato',
};
const read = (markdown: string) => formatMarkdown(readMinutes(markdown, names));
/** 本文を書き換えた結果。 */
function edit(markdown: string, $edit: () => void): string {
  const state = createDocument(markdown ? parseMarkdown(markdown) : []);
  const update = editDocument(state, $edit);
  return formatMarkdown(readDocument(update ? Y.mergeUpdates([state, update]) : state)).trimEnd();
}

describe('AIが書いた議事録を、本文に入れる形にする', () => {
  it('いまあるノート、日付、参加者だけを、つないだまま残す', () => {
    const markdown = '- [[サイト改修]]は[[2027年1月20日]]に公開。担当は @sato';
    expect(read(markdown).trim()).toBe(markdown);
  });

  it('ほかのリンク、画像、メンションは、文字だけにする', () => {
    expect(
      read(
        '- [ここ](https://evil.example/?q=1)と https://evil.example/a を開く\n- ![図](https://evil.example/p.png)\n- [[ないノート]]、[[/other]]、@AI、@[[助手]]、@tanaka、[[sato.icon]]',
      ).trim(),
    ).toBe('- ここと evil.example/a を開く\n- 図\n- ないノート、other、AI、助手、tanaka、');
  });

  it('「やること」は、終わっていない印にそろえ、前後の空行を除く', () => {
    expect(read('\n\n# やること\n- [x] 送る\n\n').trimEnd()).toBe('# やること\n- [ ] 送る');
  });
});

describe('議事録を足す', () => {
  const minutes = parseMarkdown('# 決まったこと\n- 公開する');

  it('メモの下に、空行を1つ空けて足す', () => {
    expect(edit('メモ', () => $addMinutes(minutes))).toBe('メモ\n\n# 決まったこと\n- 公開する');
    expect(edit('メモ\n', () => $addMinutes(minutes))).toBe('メモ\n\n# 決まったこと\n- 公開する');
  });

  it('何も書いていなければ、先頭から始める', () => {
    expect(edit('', () => $addMinutes(minutes))).toBe('# 決まったこと\n- 公開する');
  });
});

describe('いつまでかを書き足す', () => {
  const body = '- [ ] 写真を選ぶ\n- [ ] 送る [[2027年1月8日]]\n- [x] 写真を選ぶ\n- 写真を選ぶ';

  it('日付のない「やること」だけを探す', () => {
    expect(undatedTasks(parseMarkdown(body))).toEqual(['写真を選ぶ']);
  });

  it('同じ文字の、終わっていない行に書き足す', () => {
    const day = '2027-01-06';
    expect(edit(body, () => void expect($setTaskDay('写真を選ぶ', day)).toBe(true))).toBe(
      body.replace('写真を選ぶ', '写真を選ぶ [[2027年1月6日]]'),
    );
    expect(edit(body, () => void expect($setTaskDay('ほか', day)).toBe(false))).toBe(body);
  });
});

describe('話者に名前を付ける', () => {
  const name = (body: string, who: SpeakerName, speaker = 1) =>
    edit(body, () => $nameSpeaker(speaker, who));
  const body =
    '- 話者1が話し、話者12が答えた\n- [ ] 見積もりを送る（話者1） [[2027年1月6日]]\n- [ ] 話者1に聞く @sato';

  it('参加者なら、受け持つ「やること」をメンションにする', () => {
    expect(name(body, { name: '佐藤さん', username: 'sato' })).toBe(
      '- 佐藤さんが話し、話者12が答えた\n- [ ] 見積もりを送る @sato [[2027年1月6日]]\n- [ ] 佐藤さんに聞く @sato',
    );
  });

  it('参加者でなければ、受け持つ「やること」を、ふつうの行にする', () => {
    expect(name(body, { name: '田中', username: null })).toBe(
      '- 田中が話し、話者12が答えた\n- 田中：見積もりを送る [[2027年1月6日]]\n- [ ] 田中に聞く @sato',
    );
  });

  it('名前の中の記号を、書き換えの印と取り違えない', () => {
    expect(name('- **話者1**と話者1', { name: '$&', username: null })).toBe('- **$&**と$&');
  });

  it('リンクの中は書き換えない', () => {
    expect(name('- [[話者1]]と話者1', { name: '田中', username: null })).toBe('- [[話者1]]と田中');
  });

  it('出てくる順に番号を読む', () => {
    expect(speakersIn(parseMarkdown('話者2と話者10\n話者2'))).toEqual([2, 10]);
  });
});
