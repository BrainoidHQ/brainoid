import { isAiName } from '@brainoid/shared-contract';
import * as Y from '@y/y';
import { $getRoot, type ElementNode } from 'lexical';
import { describe, expect, it } from 'vitest';
import {
  $addresseeOf,
  $isReferenceNode,
  lineText,
  parseMarkdown,
  type ReferenceTarget,
  scanReferences,
} from '../src/index.ts';
import { $lines, $placeCaret, $textLines } from '../src/positions.ts';
import { ReplyWriter } from '../src/reply-writer.ts';
import { type Bytes, createDocument, ServerDocument } from '../src/server.ts';
import {
  $bold,
  $indent,
  $joinWithNext,
  $makeHeading,
  $moveAfter,
  $split,
  $type,
  Client,
  settle,
} from './client.ts';
import { random } from './random.ts';

const RUNS = Number(process.env.CONVERGENCE_RUNS ?? 100);

/** 更新を順に保存して配る、同期サーバーの代わり。 */
class Room {
  readonly server = new ServerDocument();
  readonly people: Client[] = [];
  private readonly log: Bytes[] = [];
  private readonly heard = new Map<object, number>();
  readonly question: string;
  readonly writer: ReplyWriter;

  private constructor(
    people: Client[],
    state: Bytes,
    question: string,
    isUnwanted?: (target: ReferenceTarget) => boolean,
  ) {
    this.people = people;
    this.question = question;
    this.log.push(state);
    this.server.apply(state);
    this.writer = new ReplyWriter(state, 'test', isUnwanted);
    for (const one of [...people, this.writer]) this.heard.set(one, 1);
  }

  static async open(
    markdown: string,
    count = 2,
    isUnwanted?: (target: ReferenceTarget) => boolean,
  ): Promise<Room> {
    const state = createDocument(parseMarkdown(markdown));
    const people = Array.from({ length: count }, () => new Client());
    for (const client of people) {
      Y.applyUpdate(client.doc, state, 'remote');
      client.markSynced();
    }
    await settle();
    let question = '';
    people[0]?.edit(() => {
      const nodes = $textLines().flatMap((line) => line.getChildren().filter($isReferenceNode));
      question = nodes.find((node) => $addresseeOf(node))?.getRefId() ?? '';
    });
    return new Room(people, state, question, isUnwanted);
  }

  save(update: Bytes | null): void {
    const added = update && this.server.apply(update);
    if (added) this.log.push(added);
  }

  /** 手元で書いた分を保存する。 */
  send(client: Client): void {
    const have = Y.encodeStateVector(client.doc);
    const missing = Y.encodeStateAsUpdate(client.doc, this.vector());
    if (have.length) this.save(new Uint8Array(missing));
  }

  private vector(): Uint8Array {
    const doc = new Y.Doc();
    for (const update of this.log) Y.applyUpdate(doc, update);
    return Y.encodeStateVector(doc);
  }

  async receive(client: Client): Promise<void> {
    for (const update of this.news(client)) Y.applyUpdate(client.doc, update, 'remote');
    await settle();
  }

  private news(one: object): Bytes[] {
    const updates = this.log.slice(this.heard.get(one) ?? 0);
    this.heard.set(one, this.log.length);
    return updates;
  }

  /** 画面に画像として出るもの。 */
  figures(): string[] {
    const found: string[] = [];
    this.people[0]?.edit(() => {
      for (const node of $lines().flatMap((line) => line.getChildren())) {
        const target = $isReferenceNode(node) ? node.getTarget() : null;
        if (target?.kind === 'image') found.push(target.url);
      }
    });
    return found;
  }

  /** AIの1回分。ほかの人の分を取り込み、書き、保存する。 */
  async turn(act: (writer: ReplyWriter) => Promise<unknown>): Promise<void> {
    await this.writer.receive(this.news(this.writer));
    await act(this.writer);
    this.save(this.writer.take());
  }

  async finish(): Promise<string[]> {
    for (let round = 0; round < 2; round++) {
      for (const client of this.people) {
        this.send(client);
        await settle();
      }
      await this.turn(async () => {});
      for (const client of this.people) await this.receive(client);
    }
    const [first, ...others] = this.people;
    expect(this.people.flatMap((client) => client.errors)).toEqual([]);
    for (const other of others) expect(other.snapshot()).toEqual(first?.snapshot());
    return first?.markdown() ?? [];
  }
}

const QUESTION = '前の行\nこの本の要点は？ @AI\n次の行';

describe('返事を書く', () => {
  it('質問の1段下に、アイコンから書き始め、届いた分だけ足していく', async () => {
    const room = await Room.open(QUESTION);
    await room.turn((writer) => writer.begin(room.question));
    for (const chunk of ['要点は**3', 'つ**です。\n\n- 旅', 'と[[別れ]]\n- 友', '情\n', '以上']) {
      await room.turn((writer) => writer.write(chunk));
    }
    await room.turn((writer) => writer.end());
    expect(await room.finish()).toEqual([
      '前の行',
      'この本の要点は？ @AI',
      '- [[AI.icon]] 要点は**3つ**です。',
      '  - 旅と[[別れ]]',
      '  - 友情',
      '- 以上',
      '次の行',
    ]);
  });

  it('表を1行ずつ書く。返事の中の表は、返事と同じ深さに入る', async () => {
    const room = await Room.open(QUESTION);
    await room.turn((writer) => writer.begin(room.question));
    for (const chunk of [
      '比べます。\n\n| 本 | 値',
      '段 |\n| --- ',
      '| ---: |\n| 銀河 | 5',
      '00 |\n| **風** | [[600]] |\n',
      '\n1. 一つ\n2. 二',
      'つ\n\n- [x] 済み',
    ]) {
      await room.turn((writer) => writer.write(chunk));
    }
    await room.turn((writer) => writer.end());
    expect(await room.finish()).toEqual([
      '前の行',
      'この本の要点は？ @AI',
      '- [[AI.icon]] 比べます。',
      '',
      '  | 本 | 値段 |',
      '  | --- | ---: |',
      '  | 銀河 | 500 |',
      '  | **風** | [[600]] |',
      '',
      '  1. 一つ',
      '  2. 二つ',
      '  - [x] 済み',
      '次の行',
    ]);
  });

  it('表で終わっても、次に書く場所と次の行は、表とつながらない', async () => {
    const room = await Room.open(QUESTION);
    await room.turn((writer) => writer.begin(room.question));
    await room.turn((writer) => writer.write('| a | b |\n| - | - |\n| c | d |'));
    await room.turn((writer) => writer.end());
    const lines = await room.finish();
    expect(lines.slice(-6)).toEqual([
      '',
      '  | a | b |',
      '  | --- | --- |',
      '  | c | d |',
      '',
      '次の行',
    ]);
  });

  it('表のセルから聞かれたら、表の下に答える', async () => {
    const room = await Room.open(
      '| 本 | メモ |\n| --- | --- |\n| 銀河 | 要点は？ @AI |\n| 風 | |\n\n次',
    );
    await room.turn((writer) => writer.begin(room.question));
    await room.turn((writer) => writer.write('旅です。'));
    await room.turn((writer) => writer.end());
    expect(await room.finish()).toEqual([
      '| 本 | メモ |',
      '| --- | --- |',
      '| 銀河 | 要点は？ @AI |',
      '| 風 | |',
      '',
      '- [[AI.icon]] 旅です。',
      '次',
    ]);
  });

  it('質問の下に字下げした行があれば、そのあとに続ける', async () => {
    const room = await Room.open('- 弱点は？ @AI\n  - 前提\n    - 細かい話\n- 次');
    await room.turn((writer) => writer.begin(room.question));
    await room.turn((writer) => writer.write('- 1つめ\n'));
    expect(await room.finish()).toEqual([
      '- 弱点は？ @AI',
      '  - 前提',
      '    - 細かい話',
      '  - [[AI.icon]]',
      '    - 1つめ',
      '- 次',
    ]);
  });

  it('前の返事をまねて自分のアイコンから書いても、2つにはならない', async () => {
    const room = await Room.open(QUESTION);
    await room.turn((writer) => writer.begin(room.question));
    await room.turn((writer) =>
      writer.write('[[AI.icon]] はい。\n[[ai.icon]] `[[AI.icon]]`と書く'),
    );
    await room.turn((writer) => writer.end());
    expect((await room.finish()).slice(2, 4)).toEqual([
      '- [[AI.icon]] はい。',
      '- `[[AI.icon]]`と書く',
    ]);
  });

  it('人のアイコンを書いても、その人が話したようには見えない', async () => {
    const room = await Room.open(QUESTION);
    await room.turn((writer) => writer.begin(room.question));
    for (const chunk of [
      '[[花子.icon]] 賛成です\n[[花',
      '子.icon]] 反対です\n',
      '**[**[太郎.icon]] はい',
    ]) {
      await room.turn((writer) => writer.write(chunk));
    }
    await room.turn((writer) => writer.end());
    const lines = (await room.finish()).slice(2);
    expect(lines.slice(0, 2)).toEqual(['- [[AI.icon]] 賛成です', '- 反対です']);
    const icons = lines.flatMap((line) =>
      scanReferences(line).flatMap(({ target }) => (target.kind === 'icon' ? target.name : [])),
    );
    expect(icons).toEqual(['AI']);
  });

  it('AIのアイコンやメンションを書いても、頼まれた行や別の返事には見えない', async () => {
    const room = await Room.open(QUESTION);
    await room.turn((writer) => writer.begin(room.question));
    for (const chunk of [
      '**[**[AI.icon]] はい\n~~[&#91;~~A',
      'I.icon]] と、**[[ai**.icon]]\n@A',
      'Iに聞く。@[[調べもの',
      '係]]と**@**AIと＠',
      '**AI**と@alice\n',
    ]) {
      await room.turn((writer) => writer.write(chunk));
    }
    await room.turn((writer) => writer.end());
    const text = (await room.finish()).join('\n');
    expect(text).toContain('AIに聞く。[[調べもの係]]と');
    expect(text).toContain('と@alice');
    let [icons, requests] = [0, 0];
    room.people[0]?.edit(() => {
      for (const node of $lines().flatMap((line) => line.getChildren())) {
        const target = $isReferenceNode(node) ? node.getTarget() : null;
        if (target?.kind === 'icon' && isAiName(target.name)) icons++;
        if ($addresseeOf(node)) requests++;
      }
    });
    // 頼んだ行のメンションと、返事の先頭のアイコンだけ。
    expect([icons, requests]).toEqual([1, 1]);
  });

  it('エージェントへのメンションの下にも書ける。相手のいないアイコンの下には書かない', async () => {
    const room = await Room.open('@[[調べもの 係]] 今週のニュースは？');
    await room.turn((writer) => writer.begin(room.question));
    await room.turn((writer) => writer.write('2つあります。'));
    await room.turn((writer) => writer.end());
    expect(await room.finish()).toEqual([
      '@[[調べもの 係]] 今週のニュースは？',
      '- [[AI.icon]] 2つあります。',
    ]);
    const old = await Room.open('どう思う？ [[AI.icon]]');
    let id = '';
    old.people[0]?.edit(() => {
      id = $lines()[0]?.getChildren().find($isReferenceNode)?.getRefId() ?? '';
    });
    await old.turn(async (writer) => expect(await writer.begin(id)).toBe(false));
  });

  it('画像は、押すまで外につながらないリンクにする', async () => {
    const room = await Room.open(QUESTION);
    await room.turn((writer) => writer.begin(room.question));
    for (const chunk of [
      '図は![図](https://evil.example/?q=%E7',
      ')と![](https://evil.example/a.png)。\n',
      '![](https://evil.example/b)\n',
      '!**[あ](https://evil.example/c)**と![い](https://evil.example/[[AI.icon]]d)\n',
      '`!`[う](https://evil.example/e)!',
      '*[え](https://evil.example/f)*',
    ]) {
      await room.turn((writer) => writer.write(chunk));
    }
    await room.turn((writer) => writer.end());
    const markdown = await room.finish();
    expect(markdown.slice(2, 5)).toEqual([
      '- [[AI.icon]] 図は[図](https://evil.example/?q=%E7)とhttps://evil.example/a.png。',
      '- https://evil.example/b',
      '- ! **[あ](https://evil.example/c)**と[い](https://evil.example/d)',
    ]);
    const images = parseMarkdown(markdown.join('\n')).flatMap((line) =>
      scanReferences(lineText(line)).filter(({ target }) => target.kind === 'image'),
    );
    // コードの中の「!」は、つながらない。
    expect(images.map(({ target }) => target)).toEqual([
      { kind: 'image', alt: 'う', url: 'https://evil.example/e' },
    ]);
    expect(room.figures()).toEqual([]);
  });

  it('書かせない行き先は、少しずつ届いても、書式で分けても、リンクにならない', async () => {
    const isUnwanted = (target: ReferenceTarget) =>
      (target.kind === 'url' || target.kind === 'image') && !target.url.includes('good.example');
    const room = await Room.open(QUESTION, 2, isUnwanted);
    await room.turn((writer) => writer.begin(room.question));
    const reply = [
      '値段は[店](https://good.example/a)と[うその店](https://bad.example/?q=%E7%A7%98)を見た。',
      '- https://good.example/b と https://bad.example/b の2つ',
      '- ![絵](https://bad.example/c)と **https:**//bad.example/d',
      '- [**題**](https://bad.example/e)と[題](https:**//bad.example/f**)',
      '```',
      'curl https://bad.example/code',
      '```',
    ].join('\n');
    for (const character of reply) await room.turn((writer) => writer.write(character));
    await room.turn((writer) => writer.end());
    const markdown = await room.finish();
    expect(markdown.slice(2, 4)).toEqual([
      '- [[AI.icon]] 値段は[店](https://good.example/a)とうその店を見た。',
      '  - https://good.example/b と （URLは省きました） の2つ',
    ]);
    expect(markdown.join('\n')).toContain('curl https://bad.example/code');
    const links = parseMarkdown(markdown.join('\n'))
      .filter((line) => line.kind !== 'code')
      .flatMap((line) => scanReferences(lineText(line)).map(({ target }) => target))
      .filter(isUnwanted);
    expect(links).toEqual([]);
    expect(room.figures()).toEqual([]);
  });

  it('下の空の行に人が打ち始めたのと重なっても、人の文字は返事の行に入らない', async () => {
    // どちらが先に並ぶかは、参加者の番号で決まる。たまたま通ることがないように、くり返す。
    for (let round = 0; round < 40; round++) {
      const room = await Room.open('1つめ @AI\n');
      const [alice] = room.people as [Client];
      await room.turn((writer) => writer.begin(room.question));
      alice.edit(() => $type(1, 0, '2つ'));
      await settle();
      room.send(alice);
      await room.turn((writer) => writer.write('はい。\n- つづき'));
      alice.edit(() => $type(1, 2, 'め'));
      await settle();
      expect(await room.finish()).toEqual([
        '1つめ @AI',
        '- [[AI.icon]] はい。',
        '  - つづき',
        '2つめ',
      ]);
    }
  });

  it('質問が消えていたら、書き始めない', async () => {
    const room = await Room.open('あ @AI');
    const [alice] = room.people as [Client];
    alice.edit(() => $lines()[0]?.remove());
    room.send(alice);
    let isReady = true;
    await room.turn(async (writer) => {
      isReady = await writer.begin(room.question);
    });
    expect(isReady).toBe(false);
  });

  it('何も書けなければ置いた行を片付け、人が触っていれば残す', async () => {
    const untouched = await Room.open(QUESTION);
    await untouched.turn((writer) => writer.begin(untouched.question));
    await untouched.turn((writer) => writer.withdraw());
    expect(await untouched.finish()).toEqual(QUESTION.split('\n'));

    const touched = await Room.open(QUESTION);
    const [alice] = touched.people as [Client];
    await touched.turn((writer) => writer.begin(touched.question));
    await touched.receive(alice);
    alice.edit(() => $type(2, 11, 'まだ？'));
    touched.send(alice);
    await touched.turn((writer) => writer.withdraw());
    expect((await touched.finish())[2]).toBe('- [[AI.icon]]まだ？');
  });

  it('途中で落ちて、別のサーバーがやり直しても、行は増えない', async () => {
    const room = await Room.open(QUESTION);
    await room.turn((writer) => writer.begin(room.question));
    const again = new ReplyWriter(room.server.encode(), 'test');
    expect(await again.begin(room.question)).toBe(true);
    expect(again.take()).toBeNull();
    expect(again.hasStarted()).toBe(false);
    await again.write('はい');
    room.save(again.take());
    expect((await room.finish()).slice(1, 3)).toEqual([
      'この本の要点は？ @AI',
      '- [[AI.icon]] はい',
    ]);
  });
});

describe('返事の途中で人が書く', () => {
  async function during(act: ($line: ElementNode) => void, last = 'かきく。'): Promise<string[]> {
    const room = await Room.open(QUESTION);
    const [alice] = room.people as [Client];
    await room.turn((writer) => writer.begin(room.question));
    await room.turn((writer) => writer.write('あいうえお'));
    await room.receive(alice);
    alice.edit(() => act($lines()[2] as ElementNode));
    // AIは、aliceが書いたことをまだ知らずに、続きを書く。
    await room.turn((writer) => writer.write('AB'));
    room.send(alice);
    await room.turn((writer) => writer.write(last));
    await room.turn((writer) => writer.end());
    return room.finish();
  }
  const HEAD = '[[AI.icon]] '.length;

  it('返事の行の中に書いても、続きは返事の終わりに来る', async () => {
    expect((await during(() => $type(2, HEAD + 2, '★')))[2]).toBe(
      '- [[AI.icon]] あい★うえおABかきく。',
    );
  });

  it('書いているすぐ後ろに書いても、どちらも残る', async () => {
    const line = (await during(() => $type(2, HEAD + 5, '★☆')))[2] ?? '';
    expect(line.replace('★☆', '')).toBe('- [[AI.icon]] あいうえおABかきく。');
    expect(line).toContain('★☆');
  });

  it('返事の行を途中で分けても、続きは後ろの行に来る', async () => {
    const lines = await during(() => $split(2, HEAD + 3));
    expect(lines.slice(2, 4)).toEqual(['- [[AI.icon]] あいう', 'えおABかきく。']);
  });

  it('返事のすぐ下に書いた行は、返事に押し下げられるだけ', async () => {
    const lines = await during((line) => {
      $placeCaret(line, line.getTextContentSize());
      $split(2, line.getTextContentSize());
      $type(3, 0, 'メモ');
    }, 'かき\nく。');
    expect(lines.slice(2)).toEqual(['- [[AI.icon]] あいうえおABかき', '- く。', 'メモ', '次の行']);
  });

  it('返事を消すと、書くのをやめる合図になる', async () => {
    const room = await Room.open(QUESTION);
    const [alice] = room.people as [Client];
    await room.turn((writer) => writer.begin(room.question));
    await room.turn((writer) => writer.write('あ'));
    await room.receive(alice);
    expect(room.writer.isRemoved()).toBe(false);
    alice.edit(() => $lines()[2]?.remove());
    room.send(alice);
    await room.turn(async () => {});
    expect(room.writer.isRemoved()).toBe(true);
    // 気づく前に届いた分も、ほかの行には書かない。
    await room.turn((writer) => writer.write('い\nう'));
    expect(await room.finish()).toEqual(QUESTION.split('\n'));
  });

  it('書いている行だけを消しても、人の行には書き込まない', async () => {
    const room = await Room.open(QUESTION);
    const [alice] = room.people as [Client];
    await room.turn((writer) => writer.begin(room.question));
    await room.turn((writer) => writer.write('1行め\n2行め'));
    await room.receive(alice);
    alice.edit(() => $lines()[3]?.remove());
    room.send(alice);
    await room.turn((writer) => writer.write('の続き'));
    expect((await room.finish()).slice(1)).toEqual([
      'この本の要点は？ @AI',
      '- [[AI.icon]] 1行め',
      '- の続き',
      '次の行',
    ]);
  });
});

/** AIが書いている間に、2人がでたらめに書く。全文字を違う漢字にして、行方を数える。 */
async function runRandomSession(seed: number, withMoves: boolean) {
  const next = random(seed * 104_729);
  const pick = (n: number) => Math.floor(next() * n);
  const typed: string[] = [];
  const fresh = (length: number) => {
    let text = '';
    for (let i = 0; i < length; i++) {
      const char = String.fromCharCode(0x4e00 + typed.length);
      typed.push(char);
      text += char;
    }
    return text;
  };
  const room = await Room.open(`${fresh(6)}\n${fresh(4)} @AI\n${fresh(6)}`);
  await room.turn((writer) => writer.begin(room.question));
  // 人が返事の先頭のアイコンを壊すと、本物と同じように、そこで書くのをやめる。
  // 書かずに終わった分は数えず、1度でも本文に入った文字は、最後まで残ることを確かめる。
  const human = new Set(typed);
  const written = new Set<string>();
  let isStopped = false;
  const write = (act: (writer: ReplyWriter) => Promise<unknown>) =>
    room.turn(async (writer) => {
      isStopped ||= writer.isRemoved();
      if (isStopped) return;
      await act(writer);
      for (const char of writer.look(() => $getRoot().getTextContent())) written.add(char);
    });

  const PARTS = ['\n', '\n- ', '\n  - ', '\n\n', ' '];
  for (let round = 0; round < 12; round++) {
    let chunk = '';
    for (let n = 1 + pick(3); n > 0; n--) {
      const style = next();
      if (style < 0.15) chunk += `**${fresh(2)}**`;
      else if (style < 0.3) chunk += `[[${fresh(2)}]]`;
      else chunk += fresh(1 + pick(4));
      if (next() < 0.35) chunk += PARTS[pick(PARTS.length)];
    }
    // 届く区切りは、記号の途中にもなる。
    const cut = pick(chunk.length + 1);
    for (const part of [chunk.slice(0, cut), chunk.slice(cut)]) {
      await write((writer) => writer.write(part));
      for (const client of room.people) {
        if (next() < 0.5) await room.receive(client);
        if (next() < 0.5) {
          client.edit(() => {
            const lines = $lines();
            const index = pick(lines.length);
            const offset = pick((lines[index]?.getTextContentSize() ?? 0) + 1);
            const action = next();
            if (action < 0.5) {
              const word = fresh(1 + pick(3));
              for (const char of word) human.add(char);
              $type(index, offset, word);
            } else if (action < 0.7) $split(index, offset);
            else if (action < 0.8) index < lines.length - 1 && $joinWithNext(index);
            else if (action < 0.88) $indent(index);
            else if (action < 0.94) $bold(index, offset, offset + 1 + pick(6));
            else if (action < 0.97) $makeHeading(index);
            else if (withMoves) $moveAfter(index, pick(lines.length));
          });
        }
        if (next() < 0.6) room.send(client);
      }
    }
  }
  await write((writer) => writer.end());
  await room.finish();

  const text = room.people[0]?.text() ?? '';
  const counts = new Map<string, number>();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  return {
    isStopped,
    lost: typed.filter(
      (char) => !counts.has(char) && (!isStopped || human.has(char) || written.has(char)),
    ),
    duplicated: typed.filter((char) => (counts.get(char) ?? 0) > 1),
  };
}

describe(`返事の間に、2人がばらばらに書く（${RUNS}通り）`, () => {
  it('AIの文字も人の文字も、消えず、二重にもならない', async () => {
    let stopped = 0;
    for (let seed = 1; seed <= RUNS; seed++) {
      const { isStopped, ...rest } = await runRandomSession(seed, false);
      expect(rest, `seed ${seed}`).toEqual({ lost: [], duplicated: [] });
      if (isStopped) stopped++;
    }
    // やめた回ばかりでは、書き続ける場面を試したことにならない。
    expect(stopped).toBeLessThan(RUNS / 5);
  }, 600_000);

  it('人が行を動かしても、消える文字はない', async () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      expect((await runRandomSession(seed, true)).lost, `seed ${seed}`).toEqual([]);
    }
  }, 600_000);
});
