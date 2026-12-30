import { describe, expect, it } from 'vitest';
import {
  $addColumn,
  $addRow,
  $alignColumn,
  $insertDivider,
  $insertTable,
  $moveLines,
  $onBackspace,
  $onEnter,
  $onTab,
  $setLineStyle,
} from '../src/index.ts';
import { $isTableCellNode, $isTaskLineNode } from '../src/nodes.ts';
import { $lines, $placeCaret, $textLines } from '../src/positions.ts';
import {
  $bold,
  $indent,
  $joinWithNext,
  $line,
  $makeCode,
  $makeHeading,
  $makeQuote,
  $moveAfter,
  $split,
  $type,
  Client,
  connect,
  syncAll,
} from './client.ts';
import { random } from './random.ts';

/**
 * 「書いた文章が消えない」ことを守るテスト。
 *
 * @lexical/y と @y/y は実験版なので、版を上げるときは必ず
 * CONVERGENCE_RUNS=1000 で通す。1文字でも消えたら上げない。
 */
const RUNS = Number(process.env.CONVERGENCE_RUNS ?? 100);
const CLIENTS = 3;
const ROUNDS = 4;

const LINES = ['あいうえおかきくけこ', '二行目のテキスト', '三行目のテキスト'];

async function concurrently(a: () => void, b: () => void): Promise<[Client, Client]> {
  const [first, second] = (await connect(2, LINES)) as [Client, Client];
  first.edit(a);
  second.edit(b);
  await syncAll([first, second]);
  expect(first.errors.concat(second.errors)).toEqual([]);
  expect(first.snapshot()).toEqual(second.snapshot());
  return [first, second];
}

describe('2人が同じ行を同時に触る', () => {
  it('分割された後半への入力が、後半に残る', async () => {
    const [client] = await concurrently(
      () => $split(0, 5),
      () => $type(0, 8, '★'),
    );
    expect(client.markdown().slice(0, 2)).toEqual(['あいうえお', 'かきく★けこ']);
  });

  it('上の行に結合された行への入力が残る', async () => {
    const [client] = await concurrently(
      () => $joinWithNext(0),
      () => $type(1, 4, '★'),
    );
    expect(client.markdown()[0]).toBe('あいうえおかきくけこ二行目の★テキスト');
  });

  it('Tabで字下げされた行への入力が残る', async () => {
    const [client] = await concurrently(
      () => $indent(1),
      () => $type(1, 4, '★'),
    );
    expect(client.markdown()[1]).toBe('- 二行目の★テキスト');
  });

  it('見出しに変わった行への入力が残る', async () => {
    const [client] = await concurrently(
      () => $makeHeading(0),
      () => $type(0, 8, '★'),
    );
    expect(client.markdown()[0]).toBe('## あいうえおかきく★けこ');
  });

  it('別々の位置で分割しても、元の文字が増減しない', async () => {
    const [client] = await concurrently(
      () => $split(0, 3),
      () => $split(0, 7),
    );
    expect(client.markdown().slice(0, 3)).toEqual(['あいう', 'えおかき', 'くけこ']);
  });

  it('リンクになった文字への入力が、リンクの中に残る', async () => {
    const [client] = await concurrently(
      () => {
        $type(0, 8, ']]');
        $type(0, 2, '[[');
      },
      () => $type(0, 5, '★'),
    );
    expect(client.markdown()[0]).toBe('あい[[うえお★かきく]]けこ');
  });

  it('2人が同時に同じ文字をリンクにしても、文字は二重にならない', async () => {
    const link = () => {
      $type(0, 10, ']]');
      $type(0, 0, '[[');
    };
    const [client] = await concurrently(link, link);
    expect(client.text().replace(/[[\]]/g, '')).toBe(LINES.join(''));
  });
});

describe('2人が同じ表を同時に触る', () => {
  const place = (index: number, $change: () => unknown) => () => {
    $placeCaret($line(index), 0);
    $change();
  };
  const TABLE = ['', ' あ', ' い', ' う', ' え', '終わり'];
  async function withTable(a: () => void, b: () => void): Promise<string[]> {
    const [first, second] = (await connect(2, ['', '終わり'])) as [Client, Client];
    first.edit(() => {
      $placeCaret($line(0), 0);
      $insertTable();
      for (const [index, text] of TABLE.slice(1, 5).entries()) $type(index, 0, text.trim());
    });
    await syncAll([first, second]);
    first.edit(a);
    second.edit(b);
    await syncAll([first, second]);
    expect(first.errors.concat(second.errors)).toEqual([]);
    expect(first.snapshot()).toEqual(second.snapshot());
    return first.markdown();
  }

  it('同じセルと、隣のセルへの入力が、どちらも残る', async () => {
    const table = await withTable(
      () => $type(0, 1, '★'),
      () => {
        $type(0, 0, '☆');
        $type(1, 1, '●');
      },
    );
    expect(table[0]).toBe('| ☆あ★ | い● | う |');
  });

  it('列や行を足している間の入力が残り、同時に足した列は、どちらも残る', async () => {
    const table = await withTable(
      place(1, () => $addColumn('left')),
      () => {
        $type(1, 1, '★');
        place(1, () => $addColumn('right'))();
        place(4, () => $addRow('above'))();
      },
    );
    expect(table[0]).toBe('| あ | | い★ | | う |');
    // 同時に足した行には、もう1人の足した列がない。書き出すときに、空のセルでそろえる。
    expect(table.filter((row) => row.startsWith('|')).map((row) => row.split('|').length)).toEqual([
      7, 7, 7, 7, 7,
    ]);
  });
});

it('行は行として、リンクは文字の上の印として保存される', () => {
  // ここが変わると、同時編集での強さも、保存済みの本文の読み方も変わる。
  expect(new Client().storage()).toMatchObject({
    paragraph: 'line',
    heading: 'line',
    'code-line': 'line',
    'task-line': 'line',
    'number-line': 'line',
    'table-cell': 'line',
    'table-row': 'group',
    reference: 'format',
  });
});

interface Outcome {
  lost: string[];
  duplicated: number;
}

/** 全文字を1つずつ違う漢字にして打ち込み、行方を1文字単位で数える。 */
async function runRandomSession(seed: number, withMoves: boolean): Promise<Outcome> {
  const next = random(seed * 7919);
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

  const clients = await connect(CLIENTS, [fresh(8), fresh(8), fresh(8), fresh(8)]);
  for (let round = 0; round < ROUNDS; round++) {
    for (const client of clients) {
      for (let step = 1 + pick(4); step > 0; step--) {
        client.edit(() => {
          const lines = $lines();
          const index = pick(lines.length);
          const offset = pick((lines[index]?.getTextContentSize() ?? 0) + 1);
          const action = next();
          if (action < 0.4) $type(index, offset, fresh(1 + pick(3)));
          else if (action < 0.45) $type(index, offset, `[[${fresh(1 + pick(3))}]]`);
          // かっこだけを打つ。ほかの人の文字やかっこと、後から組み合わさる。
          else if (action < 0.52) $type(index, offset, next() < 0.5 ? '[[' : ']]');
          else if (action < 0.66) $split(index, offset);
          else if (action < 0.76) index < lines.length - 1 && $joinWithNext(index);
          else if (action < 0.82) $indent(index);
          else if (action < 0.87) $bold(index, offset, offset + 1 + pick(6));
          else if (action < 0.9) $makeHeading(index);
          else if (action < 0.92) $makeCode(index);
          else if (action < 0.94) $makeQuote(index);
          else if (withMoves) $moveAfter(index, pick(lines.length));
        });
      }
    }
    await syncAll(clients);
  }

  const [first, ...others] = clients as [Client, ...Client[]];
  expect(clients.flatMap((client) => client.errors)).toEqual([]);
  for (const other of others) expect(other.snapshot()).toEqual(first.snapshot());

  return countCharacters(first, typed);
}

function countCharacters(client: Client, typed: readonly string[]): Outcome {
  const counts = new Map<string, number>();
  for (const char of client.text().replace(/[[\]]/g, '')) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  return {
    lost: typed.filter((char) => !counts.has(char)),
    duplicated: [...counts.values()].reduce((sum, count) => sum + count - 1, 0),
  };
}

/** 表、チェックリスト、番号、区切り線のある本文で、画面から呼ぶ操作をでたらめに重ねる。 */
async function runTableSession(seed: number, withMoves: boolean): Promise<Outcome> {
  const next = random(seed * 104_729);
  const pick = (n: number) => Math.floor(next() * n);
  const typed: string[] = [];
  const fresh = (length: number) =>
    Array.from({ length }, () => {
      typed.push(String.fromCharCode(0x4e00 + typed.length));
      return typed.at(-1);
    }).join('');

  const clients = await connect(CLIENTS, [fresh(6), '', fresh(6), fresh(6)]);
  clients[0]?.edit(() => {
    $placeCaret($line(1), 0);
    $insertTable();
    for (let cell = 1; cell <= 6; cell++) $type(cell, 0, fresh(3));
  });
  await syncAll(clients);
  for (let round = 0; round < ROUNDS; round++) {
    for (const client of clients) {
      for (let step = 1 + pick(4); step > 0; step--) {
        client.edit(() => {
          const index = pick($textLines().length);
          const line = $line(index);
          const offset = pick(line.getTextContentSize() + 1);
          $placeCaret(line, offset);
          const action = next();
          if (action < 0.4) $type(index, offset, fresh(1 + pick(3)));
          else if (action < 0.44) $type(index, offset, `[[${fresh(1 + pick(2))}]]`);
          else if (action < 0.56) $onEnter();
          else if (action < 0.62) $onTab(next() < 0.4);
          else if (action < 0.67) $addRow(next() < 0.5 ? 'above' : 'below');
          else if (action < 0.72) $addColumn(next() < 0.5 ? 'left' : 'right');
          else if (action < 0.75) $alignColumn(next() < 0.5 ? 'center' : 'right');
          else if (action < 0.79) $setLineStyle(next() < 0.5 ? 'number' : 'task');
          else if (action < 0.81) $setLineStyle(next() < 0.5 ? 'text' : 'quote');
          else if (action < 0.84) $isTaskLineNode(line) && line.setDone(!line.isDone());
          else if (action < 0.87) $insertDivider();
          else if (action < 0.89) $insertTable();
          else if (action < 0.93) {
            // 行の先頭で消す。文字は消えず、行の形だけが変わる。
            $placeCaret(line, 0);
            $onBackspace();
          } else if (withMoves) $moveLines(next() < 0.5 ? 'up' : 'down');
        });
      }
    }
    await syncAll(clients);
  }
  const [first, ...others] = clients as [Client, ...Client[]];
  expect(clients.flatMap((client) => client.errors)).toEqual([]);
  for (const other of others) expect(other.snapshot()).toEqual(first.snapshot());
  let isBroken = true;
  first.edit(() => {
    isBroken = $lines().some($isTableCellNode);
  });
  expect(isBroken, '表の行の外に、セルがある').toBe(false);
  return countCharacters(first, typed);
}

describe(`3人がばらばらに書いてから同期する（${RUNS}通り）`, () => {
  it('行を動かさなければ、消える文字も二重になる文字もない', async () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      expect(await runRandomSession(seed, false), `seed ${seed}`).toEqual({
        lost: [],
        duplicated: 0,
      });
    }
  }, 600_000);

  it('行を動かしても、消える文字はない', async () => {
    // 同じ行を2人が同時に動かすと二重になることがある（CRDTの既知の制約）。
    // 消えるよりよいので許し、画面で「重複しています」と知らせる。
    for (let seed = 1; seed <= RUNS; seed++) {
      const { lost } = await runRandomSession(seed, true);
      expect(lost, `seed ${seed}`).toEqual([]);
    }
  }, 600_000);

  it('表、チェックリスト、番号、区切り線があっても、消える文字も二重になる文字もない', async () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      expect(await runTableSession(seed, false), `seed ${seed}`).toEqual({
        lost: [],
        duplicated: 0,
      });
    }
  }, 600_000);

  it('表を動かしても、消える文字はない', async () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      const { lost } = await runTableSession(seed, true);
      expect(lost, `seed ${seed}`).toEqual([]);
    }
  }, 600_000);
});
