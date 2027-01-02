import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  invite,
  lines,
  openNote,
  query,
  resetDatabase,
  type Sync,
  start,
  startSync,
  stored,
  type Visitor,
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

/** 日本語入力の、変換中と確定。 */
async function openIme({ context, page }: Visitor) {
  const session = await context.newCDPSession(page);
  return {
    compose: (text: string) =>
      session.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      }),
    commit: (text: string) => session.send('Input.insertText', { text }),
  };
}

test('タイトルを書いて開き、すぐに本文を書ける', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await page.getByRole('button', { name: '＋ 新しいノート' }).click();
  await expect(page.getByLabel('タイトル')).toBeFocused();
  await expectAccessible(page);
  // タイトルがないうちは、本文のところを押してもタイトルに戻る。
  await page
    .getByRole('button', { name: 'タイトルを入力すると、本文を書けるようになります' })
    .click();
  await expect(page.getByLabel('タイトル')).toBeFocused();
  // リンクできなくなるタイトルは、作る前に、理由を添えて断る。
  await page.keyboard.type('/etc/hosts');
  await page.keyboard.press('Enter');
  await expect(page.getByText('タイトルを「/」で始めることはできません')).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel('タイトル').fill('こころ');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`/projects/notes/notes/${encodeURIComponent('こころ')}`);
  await expect(body(page)).toBeFocused();
  // 開いただけでは、ノートは増えない。
  expect(await query('select 1 from notes')).toHaveLength(0);

  await page.keyboard.type('すごくよかった。Kの話');
  await page.keyboard.press('Home');
  for (let n = 0; n < 3; n++) await page.keyboard.press('Shift+ArrowRight');
  await page.getByRole('button', { name: '太字' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[[夏目漱石]]の本');
  await page.keyboard.press('Enter');
  await page.keyboard.type('- 上');
  await page.keyboard.press('Enter');
  await page.keyboard.type(' 鎌倉の海');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[青空文庫](https://www.aozora.gr.jp/)で読める');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+i');
  await page.keyboard.type('また読む');

  await expect(page.locator('.text .bold')).toHaveText('すごく');
  await expect(page.locator('.ref-icon .avatar')).toHaveText('A');
  await expect(page.locator('.ref-note')).toHaveClass(/missing/);
  await expect(page.locator('.ref-note .syntax').first()).toHaveCSS('font-size', '0px');
  await expectAccessible(page);
  await expect
    .poll(() => stored('こころ'))
    .toBe(
      [
        '**すごく**よかった。Kの話',
        '[[夏目漱石]]の本',
        '- 上',
        '  - 鎌倉の海',
        '[青空文庫](https://www.aozora.gr.jp/)で読める',
        '[[alice.icon]] また読む',
      ].join('\n'),
    );

  // 一覧では、書いたノートが先頭に見える。
  await page.getByRole('link', { name: 'Notes', exact: true }).click();
  await expect(page.getByRole('listitem').first()).toContainText('こころ');
  await expect(page.getByRole('listitem').first()).toContainText('すごくよかった。Kの話');
  expect(problems).toEqual([]);
});

test('リンクを押して新しいノートを書き、改名してもつながったまま', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, 'もと');
  await body(page).click();
  await page.keyboard.type('見て [[100%/A?B#C]] を');
  // カーソルが中にある間だけ、記号が見える。
  for (let n = 0; n < 4; n++) await page.keyboard.press('ArrowLeft');
  await expect(page.locator('.ref-note')).toHaveClass(/editing/);
  await page.keyboard.press('End');
  await expect(page.locator('.ref-note')).not.toHaveClass(/editing/);
  await expect(page.locator('.ref-note')).toHaveClass(/missing/);

  await page.locator('.ref-note').click();
  await expect(page.getByLabel('タイトル')).toHaveValue('100%/A?B#C');
  await expect(body(page)).toBeFocused();
  await page.keyboard.type('行き先の本文');
  await expect.poll(() => stored('100%/A?B#C')).toBe('行き先の本文');

  // 書いている途中で改名しても、編集画面は作り直されない。
  await body(page).evaluate((element) => {
    element.dataset.mark = 'same';
  });
  await page.getByLabel('タイトル').fill('行き先');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`/projects/notes/notes/${encodeURIComponent('行き先')}`);
  await expect(body(page)).toBeFocused();
  await expect(body(page)).toHaveAttribute('data-mark', 'same');

  await page.goBack();
  await expect(page.locator('.ref-note')).toHaveText('[[行き先]]');
  await expect(page.locator('.ref-note')).not.toHaveClass(/missing/);
  // 古い名前のURLでも、今のノートに着く。
  await openNote(page, '100%/A?B#C');
  await expect(page).toHaveURL(`/projects/notes/notes/${encodeURIComponent('行き先')}`);
  await expect(body(page)).toHaveText('行き先の本文');

  // 空いた名前を書いて開けば、新しいノートになる。
  await page.getByRole('link', { name: 'Notes', exact: true }).click();
  await page.getByRole('button', { name: '＋ 新しいノート' }).click();
  await page.getByLabel('タイトル').fill('100%/A?B#C');
  await page.keyboard.press('Enter');
  await expect(body(page)).toBeFocused();
  await page.keyboard.type('別の本文');
  await expect.poll(() => stored('100%/A?B#C')).toBe('別の本文');

  await page.reload();
  await expect(body(page)).toHaveText('別の本文');
  await page.getByLabel('タイトル').fill('もと');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('alert')).toContainText('「もと」というノートがすでにあります');
  expect(problems).toEqual([]);
});

test('改名の返事が届く前に戻っても、連れ戻されない', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, 'もと');
  await body(page).click();
  await page.keyboard.type('見て [[前の名前]] を');
  await expect.poll(() => stored('もと')).toBe('見て [[前の名前]] を');
  await page.locator('.ref-note').click();
  await expect(page.getByLabel('タイトル')).toHaveValue('前の名前');
  await expect(body(page)).toBeFocused();
  await page.keyboard.type('改名する本文');
  await expect.poll(() => stored('前の名前')).toBe('改名する本文');

  // 改名は済んでいて、画面にも知らせが届いているのに、返事だけが遅れている。
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/api/projects/*/notes/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await page.getByLabel('タイトル').fill('今の名前');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`/projects/notes/notes/${encodeURIComponent('今の名前')}`);
  await page.goBack();
  await expect(body(page)).toContainText('見て');

  const answered = page.waitForResponse((response) => response.request().method() === 'PATCH');
  answer();
  await (await answered).finished();
  // 返事を受け取った画面が動く間を置いてから、確かめる。
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(`/projects/notes/notes/${encodeURIComponent('もと')}`);
  await expect(body(page)).toContainText('見て');
  expect(problems).toEqual([]);
});

test('候補からリンクを選ぶ', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '夏目漱石');
  await body(page).click();
  await page.keyboard.type('作家');
  await expect.poll(() => stored('夏目漱石')).toBe('作家');
  await openNote(page, 'こころ');
  await body(page).click();
  await page.keyboard.type('著者は[[夏');
  await expect(page.getByRole('listbox').getByRole('option').first()).toHaveText('夏目漱石');
  await expectAccessible(page);
  await page.keyboard.press('Enter');
  await page.keyboard.type('です');
  await expect(body(page)).toHaveText('著者は[[夏目漱石]]です');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await page.keyboard.type('[[al');
  await page.getByRole('option', { name: /alice/ }).click();
  await expect(page.locator('.ref-icon')).toHaveCount(1);
  expect(problems).toEqual([]);
});

test('Markdownを貼り、Markdownとして写す。元に戻せる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '貼り付け');
  await body(page).click();
  const source = '# 見出し\n- **太字**と[[リンク]]\n  - 深い行\n\n```ts\nconst a = 1;\n```\nおわり';
  await page.evaluate((text) => navigator.clipboard.writeText(text), source);
  await page.keyboard.press('Control+v');
  await expect(lines(page)).toHaveCount(6);
  await expect(page.locator('.text h1')).toHaveText('見出し');
  await expect(page.locator('.text .code-line')).toHaveText('const a = 1;');

  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(source);
  await page.keyboard.press('Control+x');
  await expect(body(page)).toHaveText('');
  await page.keyboard.press('Control+z');
  await expect(lines(page)).toHaveCount(6);

  // 打った記号は、文字のまま残る。
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('**太**まま');
  await expect(lines(page).last()).toHaveText('**太**まま');
  // 行を入れ替える。
  await page.keyboard.press('Alt+ArrowUp');
  await expect(lines(page).last()).toHaveText('おわり');
  expect(problems).toEqual([]);
});

test('2人で同時に書き、途中で同期サーバーが入れ替わっても、1文字も消えない', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const alice = await start(browser);
  const bob = await invite(browser, alice.page);
  await openNote(alice.page, '会議');
  await body(alice.page).click();
  await alice.page.keyboard.type('議事録');
  await expect.poll(() => stored('会議')).toBe('議事録');
  await openNote(bob.page, '会議');
  await expect(body(bob.page)).toHaveText('議事録');
  await expect(alice.page.getByRole('list', { name: '閲覧中の人' })).toContainText('bob');

  // 2人とも同じ行の終わりから書き始める。
  await body(bob.page).click();
  await bob.page.keyboard.press('Control+End');
  await expect(alice.page.locator('.caret')).toHaveText('bob');
  const write = async (page: Page, name: string) => {
    for (let n = 0; n < 60; n++) {
      await page.keyboard.type(`<${name}${n}>`, { delay: 8 });
      if (n % 9 === 8) await page.keyboard.press('Enter');
    }
  };
  const writing = Promise.all([write(alice.page, 'a'), write(bob.page, 'b')]);
  for (let round = 0; round < 3; round++) {
    await alice.page.waitForTimeout(700);
    await sync?.stop();
    await alice.page.waitForTimeout(300);
    sync = await startSync();
  }
  await writing;

  const texts = () =>
    Promise.all(
      [alice.page, bob.page].map(async (page) => (await lines(page).allTextContents()).join('\n')),
    );
  await expect
    .poll(
      async () => {
        const [first, second] = await texts();
        return first === second && first?.includes('<a59>') && first.includes('<b59>');
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  const text = ((await texts())[0] ?? '').replace(/\n/g, '');
  // 相手が語の途中に改行や文字を挟むことはあるので、文字の数で確かめる。
  const count = (value: string) => [...value].sort().join('');
  const expected = ['a', 'b'].flatMap((name) =>
    Array.from({ length: 60 }, (_, n) => `<${name}${n}>`),
  );
  expect(count(text)).toBe(count(`議事録${expected.join('')}`));
  await expect
    .poll(async () => count((await stored('会議')).replace(/[\n\\]/g, '')), { timeout: 20_000 })
    .toBe(count(text));
  expect([...alice.problems, ...bob.problems]).toEqual([]);
});

test('まだないノートを2人で開いて、1人が書き始めると、もう1人にも見える', async ({ browser }) => {
  const alice = await start(browser);
  const bob = await invite(browser, alice.page);
  await openNote(alice.page, '新しい話');
  await openNote(bob.page, '新しい話');
  await body(alice.page).click();
  await alice.page.keyboard.type('書き出し');
  await expect(body(bob.page)).toHaveText('書き出し', { timeout: 10_000 });
  await body(bob.page).click();
  await bob.page.keyboard.press('Control+End');
  await bob.page.keyboard.type('の続き');
  await expect(body(alice.page)).toHaveText('書き出しの続き');
  await expect(body(alice.page)).toBeFocused();
  expect([...alice.problems, ...bob.problems]).toEqual([]);
});

test('日本語の変換中に相手が書いても、変換は途切れず、どちらも残る', async ({ browser }) => {
  const alice = await start(browser);
  const bob = await invite(browser, alice.page);
  await openNote(alice.page, '変換');
  await body(alice.page).click();
  await alice.page.keyboard.type('はじめ');
  await expect.poll(() => stored('変換')).toBe('はじめ');
  await openNote(bob.page, '変換');
  await body(bob.page).click();
  await bob.page.keyboard.press('Control+Home');

  const { compose, commit } = await openIme(alice);
  for (const text of ['に', 'にほ', 'にほん', 'にほんご']) {
    await compose(text);
    // 同じ行の先頭に、相手が書き続ける。
    await bob.page.keyboard.type(`${text.length}`);
    await alice.page.waitForTimeout(150);
  }
  await compose('日本語');
  await bob.page.keyboard.press('Enter');
  await alice.page.waitForTimeout(300);
  await expect(body(alice.page)).toContainText('はじめ日本語');
  await commit('日本語');
  await alice.page.keyboard.type('です');

  for (const { page } of [alice, bob]) {
    await expect(lines(page)).toHaveText(['1234', 'はじめ日本語です']);
  }
  await expect.poll(() => stored('変換')).toBe('1234\nはじめ日本語です');
  expect([...alice.problems, ...bob.problems]).toEqual([]);
});

test('変換中に、相手が行を分けても、消しても、サーバーが入れ替わっても、確定した文字は残る', async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const alice = await start(browser);
  const bob = await invite(browser, alice.page);
  await openNote(alice.page, '乱れ');
  await body(alice.page).click();
  await alice.page.keyboard.type('いろは');
  await expect.poll(() => stored('乱れ')).toBe('いろは');
  await openNote(bob.page, '乱れ');
  await body(bob.page).click();
  const { keyboard } = bob.page;
  const { compose, commit } = await openIme(alice);

  const disturb = {
    行を分ける: async () => {
      await keyboard.press('Control+Home');
      await keyboard.press('ArrowRight');
      await keyboard.press('Enter');
    },
    サーバーを入れ替える: async () => {
      await sync?.stop();
      sync = await startSync();
    },
    行を削除: async () => {
      await keyboard.press('Control+End');
      await keyboard.press('Shift+Home');
      await keyboard.press('Delete');
    },
  };
  let expected = '';
  for (const [name, act] of Object.entries(disturb)) {
    await compose('か');
    // 相手が操作している途中に届くと、選んだ範囲が変わってしまう。見えてから始める。
    for (const { page } of [alice, bob]) await expect(body(page)).toContainText('か');
    await act();
    await alice.page.waitForTimeout(300);
    await compose('かんじ');
    await commit(name);
    await alice.page.keyboard.type('。');
    expected = name === '行を削除' ? `${name}。` : `${expected}${name}。`;
    for (const { page } of [alice, bob]) await expect(body(page)).toContainText(expected);
  }
  await expect(lines(alice.page)).toHaveText(['い', '行を削除。']);
  await expect(lines(bob.page)).toHaveText(['い', '行を削除。']);
  expect([...alice.problems, ...bob.problems]).toEqual([]);
});

test('変換中の文字を相手が消しても、次に書いた文字は残り、相手の文字も見える', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const alice = await start(browser);
  const bob = await invite(browser, alice.page);
  const { compose, commit } = await openIme(alice);
  const { keyboard } = bob.page;
  const cases = {
    行ごと消す: { erase: ['Shift+Home', 'Delete'], left: ['い', ''] },
    前の文字と一緒に消す: { erase: ['Backspace', 'Backspace'], left: ['い', 'ろ'] },
    上の行につなげる: { erase: Array(4).fill('Backspace'), left: ['い'] },
  };
  for (const [name, { erase, left }] of Object.entries(cases)) {
    for (const next of ['変換する', 'そのまま打つ']) {
      const title = `${name}と${next}`;
      await openNote(alice.page, title);
      await body(alice.page).click();
      await alice.page.keyboard.type('い');
      await alice.page.keyboard.press('Enter');
      await alice.page.keyboard.type('ろは');
      await expect.poll(() => stored(title)).toBe('い\nろは');
      await openNote(bob.page, title);
      await compose('か');
      // 変換中の文字も、相手には見えている。見えてから消すと、変換の足場がなくなる。
      await expect(lines(bob.page).nth(1)).toHaveText('ろはか');
      await body(bob.page).click();
      for (const key of ['Control+End', ...erase]) await keyboard.press(key);
      await keyboard.type('相手');
      const last = left.at(-1) ?? '';
      await expect(lines(alice.page).last()).toHaveText(`${last}相手`);
      if (next === '変換する') {
        await compose('かんじ');
        await commit('漢字');
      } else await alice.page.keyboard.type('漢字');
      await alice.page.keyboard.type('です');
      // カーソルが相手の文字の前、後ろ、途中のどこに来るかは、届いた順で変わる。
      // どこに入っても、2人の文字はすべて残る。
      const ends = new RegExp(`^${last}(漢字です相手|相漢字です手|相手漢字です)$`);
      for (const { page } of [alice, bob]) {
        await expect(lines(page), title).toHaveText([...left.slice(0, -1), ends]);
      }
    }
  }
  expect([...alice.problems, ...bob.problems]).toEqual([]);
});

test('切れている間に書いて閉じても、次に開いたときに保存される', async ({ browser }) => {
  const { context, page, problems } = await start(browser);
  await openNote(page, '電車');
  await body(page).click();
  await page.keyboard.type('駅で書いた。');
  await expect.poll(() => stored('電車')).toBe('駅で書いた。');
  await sync?.stop();
  sync = null;
  await page.keyboard.type('トンネルで書いた。');
  await expect(page.getByText('オフラインです。変更はこの端末に保存され、')).toBeVisible();
  await expectAccessible(page);
  await page.close();
  expect(await stored('電車')).toBe('駅で書いた。');

  // 同じノートを開かなくても、画面を開くだけで送られる。
  sync = await startSync();
  const again = await context.newPage();
  await again.goto('/');
  await expect
    .poll(() => stored('電車'), { timeout: 15_000 })
    .toBe('駅で書いた。トンネルで書いた。');
  expect(problems).toEqual([]);
});

test('書いた直後にページを移っても、最後の文字まで保存される', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '電車');
  await body(page).click();
  await page.keyboard.type('駅で書いた。');
  await expect.poll(() => stored('電車')).toBe('駅で書いた。');
  await sync?.stop();
  sync = null;
  await expect(page.getByText('オフラインです')).toBeVisible();
  // 遅い端末の代わり。ブラウザの中への控えが、ページを移るまでに終わらない。
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value) {
      const spin = () => {
        this.get(0).onsuccess = spin;
      };
      spin();
      return add.call(this, value);
    };
  });
  await page.keyboard.type('降りる前に書いた。');
  await page.goto('/projects/notes');
  sync = await startSync();
  await expect
    .poll(() => stored('電車'), { timeout: 15_000 })
    .toBe('駅で書いた。降りる前に書いた。');
  expect(await page.evaluate(() => Object.keys(localStorage).join())).not.toContain('unsent');
  expect(problems).toEqual([]);
});

test('本文の形式が変わる前の画面には、開き直すように伝え、書いた分は開き直すと保存される', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  // 前の画面は、前の番号を名乗る。
  let isOld = false;
  await page.routeWebSocket(/\/sync$/, (screen) => {
    const server = screen.connectToServer();
    screen.onMessage((message) => {
      const isHello = isOld && typeof message === 'string';
      server.send(isHello ? message.replace(/"format":\d+/, '"format":0') : message);
    });
  });
  await openNote(page, '電車');
  await body(page).click();
  await page.keyboard.type('前の画面で書いた。');
  await expect.poll(() => stored('電車')).toBe('前の画面で書いた。');
  await sync?.stop();
  sync = null;
  await page.keyboard.type('入れ替わる間に書いた。');
  isOld = true;
  sync = await startSync();
  // 画面がまだ入れ替わっていなければ、開き直しても古いままなので、案内しない。
  await expect(page.getByText('オフラインです。変更はこの端末に保存され、')).toBeVisible();
  await page.route(
    (url) => url.pathname === '/',
    async (route) => {
      if (route.request().isNavigationRequest()) return route.continue();
      return route.fulfill({ body: '<script type="module" src="/assets/new.js"></script>' });
    },
  );
  await expect(page.getByRole('alert')).toContainText('Brainoid Notesが更新されました');
  await expect(body(page)).toHaveAttribute('contenteditable', 'false');
  await expectAccessible(page);
  expect(await stored('電車')).toBe('前の画面で書いた。');
  isOld = false;
  await page.getByRole('button', { name: '再読み込み' }).click();
  await expect.poll(() => stored('電車')).toBe('前の画面で書いた。入れ替わる間に書いた。');
  await expect(lines(page)).toHaveText(['前の画面で書いた。入れ替わる間に書いた。']);
  expect(problems).toEqual([]);
});

test('参加者から外れた人の画面は、その場で止まる', async ({ browser }) => {
  const alice = await start(browser);
  const bob = await invite(browser, alice.page);
  await openNote(bob.page, '共有');
  await body(bob.page).click();
  await bob.page.keyboard.type('bobの文');
  await expect.poll(() => stored('共有')).toBe('bobの文');
  await alice.page.goto('/projects/notes/settings');
  await alice.page.getByRole('button', { name: 'bobさんを外す' }).click();
  await alice.page.getByRole('dialog').getByRole('button', { name: '外す' }).click();
  await expect(bob.page.getByRole('alert')).toContainText('開けなくなりました');
  await expect(body(bob.page)).toHaveAttribute('contenteditable', 'false');
  expect([...alice.problems, ...bob.problems]).toEqual([]);
});

test('履歴から戻し、削除して、元に戻す', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '履歴');
  await body(page).click();
  await page.keyboard.type('最初の内容');
  await expect.poll(() => stored('履歴')).toBe('最初の内容');
  await query("update note_snapshots set started_at = now() - interval '1 hour'");
  await page.keyboard.press('Control+a');
  await page.keyboard.type('書き直した内容');
  await expect.poll(() => stored('履歴')).toBe('書き直した内容');

  const menu = page.getByLabel('ノートの操作');
  await menu.click();
  await page.getByRole('button', { name: '履歴' }).click();
  await expect(page.getByText(/^\d+年\d+月\d+日に、aliceが作成しました$/)).toBeVisible();
  await expect(page.locator('pre')).toHaveText('書き直した内容');
  await page.getByRole('button', { name: /alice/ }).nth(1).click();
  await expect(page.locator('pre')).toHaveText('最初の内容');
  await expect(page.getByText('以前の版の保存期間は30日です。')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Brainoid Plusなら1年' })).toHaveAttribute(
    'href',
    '/account#plus',
  );
  await expectAccessible(page);
  await page.getByRole('button', { name: 'この版に戻す' }).click();
  await expect(body(page)).toHaveText('最初の内容');

  await menu.click();
  await page.getByRole('button', { name: '削除' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '削除' }).click();
  await expect(page).toHaveURL(/\/projects\/notes$/);
  await expect(page.getByRole('listitem')).toHaveCount(0);
  await page.getByRole('link', { name: '設定' }).click();
  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect(body(page)).toHaveText('最初の内容');
  expect(problems).toEqual([]);
});

test('Cosenseから取り込み、Markdownで書き出す', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await page.getByRole('link', { name: '設定' }).click();
  const cosense = {
    name: 'mine',
    pages: [
      {
        title: '読書[メモ]',
        created: 1577934245,
        updated: 1577934245,
        lines: ['読書[メモ]', '[** 大事]な本', ' [夏目漱石]の[こころ]', '#文学'],
      },
      { title: '夏目漱石', lines: ['夏目漱石', '作家'] },
      { title: '/etc/hosts', lines: ['/etc/hosts', '書き方'] },
      { title: 'ロゴ.icon', lines: ['ロゴ.icon', '使い方'] },
    ],
  };
  await page.getByLabel('ファイルを選択して取り込む').setInputFiles([
    {
      name: 'mine.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(cosense)),
    },
    { name: 'メモ.md', mimeType: 'text/markdown', buffer: Buffer.from('本文だけ') },
    {
      name: 'こころ.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(
        '---\ntype: 本\n著者:\n  - "[[夏目漱石]]"\n---\n\n# こころ\n\n先生の話\n',
      ),
    },
    { name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{') },
  ]);
  await expect(page.getByText('読み取れないファイルがありました：broken.json')).toBeVisible();
  await page.getByRole('button', { name: '6件のノートを取り込む' }).click();
  await expect(page.getByText('6件のノートを取り込みました。')).toBeVisible();
  await expectAccessible(page);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'すべてのノートをMarkdownで書き出す' }).click();
  expect((await download).suggestedFilename()).toBe('notes.zip');

  await openNote(page, '読書［メモ］');
  await expect(lines(page)).toHaveText([/大事な本/, /\[\[夏目漱石\]\]の\[\[こころ\]\]/, /文学/]);
  await expect(page.locator('.ref-note', { hasText: '文学' })).toHaveClass(/missing/);
  await expect(page.locator('.ref-note', { hasText: '夏目漱石' })).not.toHaveClass(/missing/);

  // ほかのプロジェクトや人のアイコンと見分けられないタイトルは、似た文字に替わり、リンクできる。
  await openNote(page, '入口');
  await body(page).click();
  await page.keyboard.type('[[／etc/hosts]]と[[ロゴ．icon]]を見る ');
  await expect(page.locator('.ref-note:not(.missing)')).toHaveText([/etc/, /ロゴ/]);

  // 先頭の「---」の間に書かれたものは、欄に入り、書き出すとOKFの形になる。
  await openNote(page, 'こころ');
  await expect(lines(page)).toHaveText(['先生の話']);
  await expect(page.locator('.facts')).toContainText('型本');
  await expect(page.locator('.facts')).toContainText('著者夏目漱石');
  await page.getByLabel('ノートの操作').click();
  const saved = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Markdownで保存' }).click();
  const file = await readFile(await (await saved).path(), 'utf8');
  expect(file.replace(/, at: ".*"/, '')).toBe(
    '---\ntype: 本\ntitle: こころ\nx-brainoid-kind: note\n著者: "[[夏目漱石]]"\n' +
      'generated: { by: "process:brainoid-notes-import" }\n---\n\n' +
      '先生の話\n\n# プロパティ\n\n- 著者: [夏目漱石](夏目漱石.md)\n',
  );

  // 書き出したファイルを取り込むと、元に戻る。一覧のファイルは、ノートにならない。
  await page.goto('/projects/notes/settings');
  const markdown = (name: string, text: string) => ({
    name,
    mimeType: 'text/markdown',
    buffer: Buffer.from(text),
  });
  await page
    .getByLabel('ファイルを選択して取り込む')
    .setInputFiles([
      markdown('index.md', '---\nokf_version: "0.3"\n---\n\n# 本\n\n- [こころ](こころ.md)\n'),
      markdown('名前.md', file.replace('title: こころ', 'title: 写し')),
    ]);
  await page.getByRole('button', { name: '1件のノートを取り込む' }).click();
  await expect(page.getByText('1件のノートを取り込みました。')).toBeVisible();
  await openNote(page, '写し');
  await expect(lines(page)).toHaveText(['先生の話']);
  await expect(page.locator('.facts')).toContainText('著者夏目漱石');
  expect(problems).toEqual([]);
});

test('ユーザー名は重ならず、変えても、前に書いたアイコンはそのまま', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, 'サイン');
  await body(page).click();
  await page.keyboard.press('Control+i');
  await expect.poll(() => stored('サイン')).toContain('[[alice.icon]]');
  await page.getByRole('link', { name: 'アカウント' }).click();
  // Accountのアドレスに移る。画面が出るまで待つ。
  await expect(page.getByLabel('ユーザー名')).toBeVisible();
  await expectAccessible(page);
  await query(`with mei as (
      insert into users (id, auth_uid, email, display_name)
      values (gen_random_uuid(), 'mei', 'mei@example.com', 'mei') returning id
    )
    insert into usernames (name_key, name, user_id) select 'mei', 'mei', id from mei`);
  await page.getByLabel('ユーザー名').fill('Mei');
  await page.getByRole('button', { name: '変更を保存' }).click();
  await expect(page.getByRole('alert')).toContainText(
    '「Mei」は、すでに使われています。別の名前を入力してください',
  );
  await expectAccessible(page);
  await page.getByLabel('ユーザー名').fill('ありす');
  await page.getByRole('button', { name: '変更を保存' }).click();
  await expect(page.getByText('保存しました')).toBeVisible();
  await openNote(page, 'サイン');
  await body(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Control+i');
  await expect(page.locator('.ref-icon')).toHaveCount(2);
  await expect(page.locator('.ref-icon').last()).toHaveText(/ありす\.icon/);
  expect(problems).toEqual([]);
});
