import { expect, type Page, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  invite,
  lines,
  openAs,
  openNote,
  resetDatabase,
  type Sync,
  start,
  startSync,
  stored,
} from '../../../app/test/browser/tools.ts';

let sync: Sync | null = null;
test.beforeEach(async () => {
  await resetDatabase();
  sync = await startSync();
});
test.afterEach(async () => {
  await sync?.stop();
  sync = null;
});

const menu = (page: Page) => page.getByRole('listbox', { name: '挿入するもの' });
const cells = (page: Page) => page.locator('.text .table-cell');
const table = (page: Page) =>
  page
    .locator('.text .table-row')
    .evaluateAll((rows) => rows.map((row) => [...row.children].map((cell) => cell.textContent)));

async function paste(page: Page, text: string): Promise<void> {
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await page.keyboard.press('Control+v');
}
const copied = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

/** 日本語入力で打つ。 */
async function compose(page: Page, steps: string[], result: string): Promise<void> {
  const session = await page.context().newCDPSession(page);
  for (const text of steps) {
    await session.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  }
  await session.send('Input.insertText', { text: result });
  await session.detach();
}

test('記号とEnterで表を作り、キーボードだけで書ける。読み直しても残る', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '買い物');
  await body(page).click();
  await page.keyboard.type('| 品 | 値段 |');
  await page.keyboard.press('Enter');
  await compose(page, ['r', 'り', 'りん', 'りんご'], 'りんご');
  await page.keyboard.press('Tab');
  await page.keyboard.type('100');
  await page.keyboard.press('Tab');
  await page.keyboard.type('みかん');
  await page.keyboard.press('Tab');
  await page.keyboard.type('80');
  const written = [
    ['品', '値段'],
    ['りんご', '100'],
    ['みかん', '80'],
  ];
  await expect.poll(() => table(page)).toEqual(written);

  // 上下のキーは、同じ列の上下へ動く。
  await page.keyboard.press('ArrowUp');
  await page.keyboard.type('円');
  await expect(cells(page).nth(3)).toHaveText('10円0');
  await page.keyboard.press('Backspace');
  // セルの端で消しても、隣のセルとつながらない。
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Control+Backspace');
  await expect.poll(() => table(page)).toEqual(written);

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('合計は180円');
  await expect.poll(() => stored('買い物')).toContain('合計は180円');
  expect(await stored('買い物')).toBe(
    '| 品 | 値段 |\n| --- | --- |\n| りんご | 100 |\n| みかん | 80 |\n\n合計は180円',
  );
  await page.reload();
  await expect.poll(() => table(page)).toEqual(written);
  expect(problems).toEqual([]);
});

test('「/」とボタンで、表の行と列を足したり消したりできる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '表');
  await body(page).click();
  await page.keyboard.type('/ひょう');
  await expect(menu(page).getByRole('option')).toHaveText([/^表/]);
  await page.keyboard.press('Enter');
  await expect(cells(page)).toHaveCount(9);
  await page.keyboard.type('名前');
  await expect(cells(page).first()).toHaveText('名前');

  const button = page.getByRole('button', { name: '行と列の操作' });
  await button.click();
  await expectAccessible(page);
  await page.getByRole('menuitem', { name: '右に列を追加' }).click();
  await expect(cells(page)).toHaveCount(12);
  await page.keyboard.type('値段');
  await expect(cells(page).nth(1)).toHaveText('値段');
  await button.click();
  await page.getByRole('menuitem', { name: '列を右揃えにする' }).click();
  await expect(cells(page).nth(5)).toHaveCSS('text-align', 'end');

  // 表の中の「/」には、行の形の代わりに、表の操作が出る。
  await page.keyboard.press('Tab');
  await page.keyboard.type('/けす');
  await expect(menu(page).getByRole('option')).toHaveText(['行を削除', '列を削除', '表を削除']);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(cells(page)).toHaveCount(9);
  await page.keyboard.press('Control+z');
  await expect(cells(page)).toHaveCount(12);
  await button.click();
  await page.getByRole('menuitem', { name: '表を削除' }).click();
  await expect(cells(page)).toHaveCount(0);
  await expect(button).toHaveCount(0);
  await page.keyboard.type('表の跡');
  await expect(lines(page).first()).toHaveText('表の跡');
  expect(problems).toEqual([]);
});

test('表計算から写した表は、表として貼れる。選んで写すと、Markdownの表になる', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await openNote(page, '写す');
  await body(page).click();
  await page.evaluate(async () => {
    const html = `<meta charset="utf-8"><style>td{color:red}</style><table><tr><td>品</td><td>値段|税込</td></tr>
      <tr><td>りんご\n と梨</td><td>100</td></tr></table>`;
    const item = (type: string, text: string) => ({ [type]: new Blob([text], { type }) });
    await navigator.clipboard.write([
      new ClipboardItem({ ...item('text/html', html), ...item('text/plain', '品\t値段|税込') }),
    ]);
  });
  await page.keyboard.press('Control+v');
  await expect
    .poll(() => table(page))
    .toEqual([
      ['品', '値段|税込'],
      ['りんご と梨', '100'],
    ]);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  expect(await copied(page)).toContain(
    '| 品 | 値段\\|税込 |\n| --- | --- |\n| りんご と梨 | 100 |',
  );
  // すべて選んで打つと、表も消える。
  await page.keyboard.type('新しく');
  await expect(lines(page)).toHaveText(['新しく']);
  await page.keyboard.press('Control+z');
  await expect(cells(page)).toHaveCount(4);
  expect(problems).toEqual([]);
});

test('2人が同じ表の別のセルに書いても、行を足しても、どちらも残る', async ({ browser }) => {
  const host = await start(browser);
  await openNote(host.page, '分担');
  await body(host.page).click();
  await paste(host.page, '| 係 | 人 |\n| --- | --- |\n| 受付 | |\n| 会計 | |');
  await expect.poll(() => stored('分担')).toContain('会計');
  const guest = await invite(browser, host.page);
  await openNote(host.page, '分担');
  await openNote(guest.page, '分担');
  await cells(host.page).nth(3).click();
  await cells(guest.page).nth(5).click();
  await Promise.all([
    host.page.keyboard.type('アリス', { delay: 20 }),
    guest.page.keyboard.type('ボブ', { delay: 20 }),
  ]);
  await Promise.all([
    host.page.keyboard.press('Enter'),
    guest.page.keyboard.press('Tab').then(() => guest.page.keyboard.type('片付け')),
  ]);
  const both = [
    ['係', '人'],
    ['受付', 'アリス'],
    ['会計', 'ボブ'],
    ['片付け', ''],
  ];
  await expect.poll(() => table(host.page)).toEqual(both);
  await expect.poll(() => table(guest.page)).toEqual(both);
  // 相手のカーソルが、そのセルの中に出る。文字とは別に届くので、少し遅れることがある。
  await expect
    .poll(async () => {
      const caret = await host.page.locator('.caret').boundingBox();
      const cell = await cells(host.page).nth(6).boundingBox();
      return caret && cell && caret.y >= cell.y && caret.y < cell.y + cell.height;
    })
    .toBe(true);
  expect([...host.problems, ...guest.problems]).toEqual([]);
});

test('番号は並びから付き、チェックは押して付けられる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '手順');
  await body(page).click();
  await page.keyboard.type('1. 一つ目');
  await page.keyboard.press('Enter');
  await page.keyboard.type('二つ目');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.type('間');
  const numbers = () =>
    page
      .locator('.text .number-line')
      .evaluateAll((all) =>
        all.map((line) => `${line.getAttribute('data-number')} ${line.textContent}`),
      );
  await expect.poll(numbers).toEqual(['1 一つ目', '2 間', '3 二つ目']);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');

  await page.keyboard.type('[] 牛乳');
  await page.keyboard.press('Enter');
  await page.keyboard.type('卵');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('---');
  await page.keyboard.press('Enter');
  await page.keyboard.type('終わり');
  const milk = page.getByRole('checkbox', { name: '牛乳' });
  const eggs = page.getByRole('checkbox', { name: '卵' });
  const box = await milk.boundingBox();
  if (!box) throw new Error('行が見えません');
  await page.mouse.click(box.x + 10, box.y + box.height / 2);
  await expect(milk).toBeChecked();
  await expect(eggs).not.toBeChecked();
  // 押しても、カーソルは動かない。
  await page.keyboard.type('です');
  await expect(lines(page).last()).toHaveText('終わりです');
  await eggs.click();
  await page.keyboard.press('Control+Enter');
  await expect(eggs).toBeChecked();
  await expectAccessible(page);
  await expect
    .poll(() => stored('手順'))
    .toBe('1. 一つ目\n2. 間\n3. 二つ目\n- [x] 牛乳\n- [x] 卵\n***\n終わりです');
  expect(problems).toEqual([]);
});

/** 色の付いた文字を、種類ごとに集める。 */
const colored = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...CSS.highlights]
        .filter(([name, ranges]) => name.startsWith('code-') && ranges.size > 0)
        .map(([name, ranges]) => [name.slice(5), [...ranges].map(String).sort()]),
    ),
  );

test('コードは言語に合わせて色が付き、言語を選び直せて、写せる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, 'コード');
  await body(page).click();
  await page.keyboard.type('```ts');
  await page.keyboard.press('Enter');
  await page.keyboard.type('const a = 1;');
  await page.keyboard.press('Enter');
  await page.keyboard.type('// メモ');
  await expect
    .poll(() => colored(page))
    .toEqual({ keyword: ['const'], number: ['1'], comment: ['// メモ'] });
  // 途中を書き換えても、色がずれない。
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Home');
  await page.keyboard.type('export ');
  await expect
    .poll(() => colored(page))
    .toEqual({ keyword: ['const', 'export'], number: ['1'], comment: ['// メモ'] });

  const language = page.getByRole('combobox', { name: 'コードの言語' });
  await expect(language).toHaveValue('ts');
  await expectAccessible(page);
  await language.selectOption({ label: 'Python' });
  await expect(page.locator('.text .code-line').last()).toHaveAttribute('data-language', 'python');
  await expect.poll(async () => (await colored(page)).comment).toBeUndefined();
  await page.locator('.text .code-line').first().hover();
  await page.getByRole('button', { name: 'コピー' }).click();
  await expect(page.getByRole('button', { name: 'コピーしました' })).toBeVisible();
  expect(await copied(page)).toBe('export const a = 1;\n// メモ');
  await expect.poll(() => stored('コード')).toBe('```python\nexport const a = 1;\n// メモ\n```');
  expect(problems).toEqual([]);
});

test('狭い画面では、広い表だけが横に動き、数字は途中で折り返さない', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await page.setViewportSize({ width: 375, height: 800 });
  await openNote(page, '広い表');
  await body(page).click();
  await paste(
    page,
    [
      '# 売上',
      '| 1月 | 2月 | 3月 | 4月 | 5月 | 6月 |',
      '| - | - | - | - | - | - |',
      '| 100,000 | 200,000 | 300,000 | 400,000 | 500,000 | 600,000 |',
    ].join('\n'),
  );
  await expect(cells(page)).toHaveCount(12);

  const heading = page.locator('.text > *').first();
  const before = await heading.boundingBox();
  const first = await cells(page).first().boundingBox();
  await expect(body(page)).toHaveAttribute('data-wide');
  await body(page).evaluate((root) => {
    root.scrollLeft = root.scrollWidth;
  });
  await expect
    .poll(async () => (await cells(page).first().boundingBox())?.x)
    .toBeLessThan((first?.x ?? 0) - 50);
  expect((await heading.boundingBox())?.x).toBeCloseTo(before?.x ?? 0, 0);

  const heights = await page
    .locator('.text .table-row')
    .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)));
  expect(heights[1]).toBe(heights[0]);
  // ページそのものは、横に動かない。
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
  expect(problems).toEqual([]);
});

test('一般公開したノートでも、表、番号、チェック、コードの色が見える', async ({ browser }) => {
  const { page } = await start(browser);
  await openNote(page, '公開');
  await body(page).click();
  await paste(
    page,
    '1. 一\n- [x] 済み\n\n| 名前 | 値段 |\n| --- | ---: |\n| **りんご** | 100 |\n\n***\n```js\nlet a = "b";\n```',
  );
  await expect.poll(() => stored('公開')).toContain('let a');
  await page.getByLabel('ノートの操作').click();
  await page.getByRole('button', { name: '一般公開', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '公開する' }).click();
  const url = await dialog.getByLabel('公開のURL').inputValue();

  const visitor = await openAs(browser);
  await visitor.page.goto(url);
  const view = visitor.page.locator('.markdown');
  await expect(view.getByRole('columnheader')).toHaveText(['名前', '値段']);
  await expect(view.getByRole('cell')).toHaveText(['りんご', '100']);
  await expect(view.locator('.number-line')).toHaveAttribute('data-number', '1');
  await expect(view.locator('.task-line')).toContainText('済み');
  await expect(view.locator('.code-keyword')).toHaveText('let');
  await expect(view.locator('.code-string')).toHaveText('"b"');
  await expectAccessible(visitor.page);
  await view.getByRole('button', { name: 'コピー' }).click();
  expect(await copied(visitor.page)).toBe('let a = "b";');
  expect(visitor.problems).toEqual([]);
});
