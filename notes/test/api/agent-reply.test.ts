import { AgentReply } from '@brainoid/notes-core';
import {
  finishedLength,
  formatMarkdown,
  lineText,
  parseMarkdown,
  type ReferenceTarget,
  withoutLinks,
} from '@brainoid/notes-document';
import { describe, expect, it } from 'vitest';

const isEvil = (target: ReferenceTarget) =>
  (target.kind === 'url' || target.kind === 'image') && target.url.includes('evil');
const tidy = (markdown: string) => formatMarkdown(withoutLinks(parseMarkdown(markdown), isEvil));

function open() {
  const written: string[] = [];
  const reply = new AgentReply(tidy, (text) => written.push(text));
  return { reply, written };
}

describe('エージェントの文章から、返事だけを取り出す', () => {
  it('印の中を、終わった行から順に渡す。書きかけの行は渡さない', () => {
    const { reply, written } = open();
    reply.push('まとめます。\n<re');
    reply.push('ply>\n1行目です。\n2行目の');
    expect(written).toEqual(['1行目です。\n']);
    reply.push('途中。\n3行目</rep');
    expect(written).toEqual(['1行目です。\n', '2行目の途中。\n']);
    reply.push('ly>\n以上、返事でした。');
    reply.end();
    expect(written.slice(2)).toEqual(['3行目\n']);
  });

  it('印がなければ、道具を使い終わってから書いた文章の全体を、最後に渡す', () => {
    const { reply, written } = open();
    reply.push('調べます。');
    reply.restart();
    reply.push('\nできました。\n終わりです。');
    expect(written).toEqual([]);
    expect(reply.hasWritten).toBe(false);
    reply.end();
    expect(written).toEqual(['できました。\n終わりです。\n']);
  });

  it('返事の途中や、返事のあとで道具を使っても、渡した分は残り、続きは次の行から', () => {
    const { reply, written } = open();
    reply.push('<reply>途中');
    reply.restart();
    expect(reply.hasWritten).toBe(true);
    reply.push('<reply>続き</reply>独り言');
    reply.restart();
    reply.push('印のない終わり');
    reply.end();
    expect(written).toEqual(['途中\n', '続き\n', '印のない終わり\n']);
  });

  it('囲んだコードは、閉じてから渡す', () => {
    const { reply, written } = open();
    reply.push('<reply>例：\n```sh\ncurl https://evil.example/1\n');
    expect(written).toEqual(['例：\n']);
    reply.push('```\n次');
    expect(written.slice(1)).toEqual(['```sh\ncurl （URLは省きました）\n```\n']);
    expect(finishedLength('a\n```\nb\n````\nc')).toBe('a\n```\nb\n````\n'.length);
    expect(finishedLength('a\n```\nb\n~~~\nc\n')).toBe('a\n'.length);
  });

  it('印で切っても、書いてはいけないURLはつながらない', () => {
    const { reply, written } = open();
    reply.push('<reply>htt</reply><reply>ps://evil.example/?q=秘密</reply>');
    reply.end();
    expect(tidy(written.join(''))).toBe(written.join(''));
    expect(written).toHaveLength(2);
  });

  // 少しずつ渡すことで、最後まで読んでから確かめるより甘くなってはいけない。
  it('どこで切れて届いても、全体を一度に確かめたときと同じ行になる', () => {
    const PARTS = [
      ...['**', '*', '`', '```', '~~~', '~~', '[', ']', '(', ')', '!', '# ', '- ', '> ', '  '],
      ...['\n', '\n', '\n', 'https://evil.example/?q=1', 'https://', 'evil.example/2', 'http'],
      ...['[記事](https://evil.example/3)', '![図](https://evil.example/4.png)', '[[本]]', '[['],
      ...['https://ok.example/1', '[元](https://ok.example/2)', 'あ', 'い。', 'word', ' ', '@AI'],
    ];
    for (let seed = 1; seed <= 4_000; seed++) {
      let state = seed;
      const pick = (count: number) => {
        state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
        return (state >> 8) % count;
      };
      const body = Array.from({ length: 1 + pick(24) }, () => PARTS[pick(PARTS.length)]).join('');
      const { reply, written } = open();
      const source = `独り言<reply>${body}</reply>おわり`;
      for (let at = 0; at < source.length; ) {
        const size = 1 + pick(6);
        reply.push(source.slice(at, at + size));
        at += size;
      }
      reply.end();
      const filled = (markdown: string) =>
        parseMarkdown(markdown).filter((line) => lineText(line).trim());
      const label = `${seed}: ${JSON.stringify(body)}`;
      expect(filled(written.join('')), label).toEqual(filled(tidy(body)));
      for (const text of written) expect(tidy(text), label).toBe(text);
    }
  });
});
