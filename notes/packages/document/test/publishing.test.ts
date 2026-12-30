import { describe, expect, it } from 'vitest';
import { formatFacts, formatMarkdown, hideNames, parseMarkdown, takeFacts } from '../src/index.ts';

const PEOPLE = new Set(['alice', 'ボブ']);
function shown(markdown: string): string {
  const lines = parseMarkdown(markdown);
  const hidden = hideNames({ lines, facts: { type: null, properties: [] } }, (name) =>
    PEOPLE.has(name),
  );
  return formatMarkdown(hidden.lines);
}

describe('一般公開するノートの名前', () => {
  it('メンションとアイコンの、人の名前を伏せる', () => {
    expect(shown('@alice と @ボブ に聞いた')).toBe('@メンバー と @メンバー に聞いた');
    expect(shown('- [[alice.icon]] 賛成\n- [[ボブ.icon]][[alice.icon]]')).toBe(
      '- [[メンバー.icon]] 賛成\n- [[メンバー.icon]][[メンバー.icon]]',
    );
  });

  it('人ではない名前、ふつうのリンク、AIはそのまま', () => {
    const text = '@AI [[宮沢賢治]] [[AI.icon]] @[[司書]] https://example.com/@alice';
    expect(shown(text)).toBe(text);
  });

  it('装飾の中や、またいだ場所でも伏せ、ほかの装飾は残す', () => {
    expect(shown('**@alice の案** と *[[ボブ.icon]]*')).toBe(
      '**@メンバー の案** と *[[メンバー.icon]]*',
    );
    expect(shown('> @alice')).toBe('> @メンバー');
  });

  it('コードの中は、メンションではないので、そのまま', () => {
    expect(shown('`@alice`')).toBe('`@alice`');
    expect(shown('```\n@alice\n```')).toBe('```\n@alice\n```');
  });

  it('ほかのプロジェクトの名前を伏せる', () => {
    expect(shown('[[/secret-team/給与]] と [[/secret-team]]')).toBe('給与 と 別のプロジェクト');
  });

  it('型とプロパティの値でも伏せる', () => {
    const { facts } = takeFacts(
      parseMarkdown('担当:: @alice、[[宮沢賢治]]\n出典:: [[/secret-team/給与]]'),
    );
    const hidden = hideNames({ lines: [], facts: { ...facts, type: '/secret-team/本' } }, (name) =>
      PEOPLE.has(name),
    );
    const text = formatFacts(hidden.facts, []);
    expect(hidden.facts.type).toBe('本');
    expect(text).toContain('@メンバー');
    expect(text).toContain('[[宮沢賢治]]');
    expect(text).not.toMatch(/alice|secret-team/);
  });
});
