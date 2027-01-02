import {
  type CreatedInvite,
  dayTitle,
  type NoteSummary,
  noteKey,
  type Task,
  type TaskList,
} from '@brainoid/notes-contract';
import type { NotesMessage } from '@brainoid/notes-core';
import { appendUpdate, findUnsearchable, indexNote, rewriteOldLinks } from '@brainoid/notes-core';
import { parseMarkdown } from '@brainoid/notes-document';
import { $setLines } from '@brainoid/notes-document/server';
import type { Me } from '@brainoid/shared-contract';
import { subscribe } from '@brainoid/shared-server';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  alice,
  bob,
  call,
  createBlankProject,
  database,
  documentOf,
  expectError,
  ok,
  type Person,
  useApi,
} from '../../../app/test/setup.ts';
import { editNote } from '../../core/src/notes/edit.ts';
import { findTasks } from '../../core/src/notes/task-lines.ts';

useApi();

let root: string;
let me: Me;
beforeEach(async () => {
  me = await ok(call<Me>(alice, 'POST', '/session'));
  root = `/projects/${(await createBlankProject(alice, 'Notes')).slug}`;
});

/** 古い順に入れる。 */
async function add(notes: Record<string, string>): Promise<void> {
  const entries = Object.entries(notes).map(([title, markdown], n) => ({
    title,
    markdown,
    updatedAt: new Date(Date.UTC(2020, 0, 1, 0, n)).toISOString(),
  }));
  await ok(call(alice, 'POST', `${root}/import`, { notes: entries }));
}
const find = (title: string) =>
  ok(call<NoteSummary>(alice, 'GET', `${root}/note-by-title?${new URLSearchParams({ title })}`));
const rewrite = async (title: string, markdown: string) =>
  editNote(database.db, (await find(title)).id, me.id, () => $setLines(parseMarkdown(markdown)));
/** いちばん新しい版の本文。 */
async function read(title: string): Promise<string | undefined> {
  const { rows } = await database.pool.query<{ markdown: string }>(
    `select s.markdown from note_snapshots s join notes n on n.id = s.note_id
     where n.title = $1 order by s.seq desc limit 1`,
    [title],
  );
  return rows[0]?.markdown;
}

const list = (query: Record<string, string> = {}, who: Person = alice) =>
  ok(call<TaskList>(who, 'GET', `${root}/tasks?${new URLSearchParams(query)}`));
const texts = async (query: Record<string, string> = {}, who: Person = alice) =>
  (await list(query, who)).tasks.map(({ text }) => text);
const tick = ({ noteId, mark }: Task, isDone = true, who: Person = alice) =>
  call(who, 'POST', `${root}/tasks/tick`, { noteId, mark, isDone });

async function invite(who: Person, to = root): Promise<Me> {
  const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${to}/invites`));
  await ok(call(who, 'POST', '/invites/accept', { token }));
  return ok(call<Me>(who, 'POST', '/session'));
}

describe('集める行', () => {
  it('終わっていないチェックリストの行だけを、日付の近い順、最近書いたノートの順に並べる', async () => {
    await add({
      旅行: '- [ ] 切符を買う\n- [x] 宿を取る\n- [ ] \n- ふつうの行\n  - [ ] 地図を見る',
      会議: '- [ ] 見積もり [[2027年1月5日]]\n- [ ] 議事録 [[2026年12月31日]]\n- [ ] 片付け',
    });
    expect(await texts()).toEqual([
      '議事録 [[2026年12月31日]]',
      '見積もり [[2027年1月5日]]',
      '片付け',
      '切符を買う',
      '地図を見る',
    ]);
    const { tasks, total, others } = await list();
    expect(tasks[0]).toMatchObject({ noteTitle: '会議', day: '2026-12-31' });
    expect(tasks[2]?.day).toBeNull();
    expect([total, others]).toEqual([5, 0]);
  });

  it('日付は、リンクで書いたものだけ。いくつかあれば、早いほう', () => {
    const dayOf = (text: string) => findTasks(parseMarkdown(`- [ ] ${text}`))[0]?.day;
    expect(dayOf('[[2027年1月7日]]から[[2027年1月5日]]に早まった')).toBe('2027-01-05');
    expect(dayOf('2027年1月5日までに')).toBeNull();
    expect(dayOf('`[[2027年1月5日]]` と書く')).toBeNull();
    expect(dayOf('[[来週]]やる')).toBeNull();
    expect(dayOf('[[2027年2月30日]]')).toBeNull();
  });

  it('日付で絞り込む', async () => {
    await add({
      メモ: '- [ ] 昨日 [[2026年12月31日]]\n- [ ] 今日 [[2027年1月1日]]\n- [ ] 明日 [[2027年1月2日]]\n- [ ] いつか',
    });
    const from = (at: string) => at.replace(/ .+/, '');
    expect((await texts({ until: '2027-01-01' })).map(from)).toEqual(['昨日', '今日']);
    expect((await texts({ on: '2027-01-02' })).map(from)).toEqual(['明日']);
    await expectError(call(alice, 'GET', `${root}/tasks?on=2027-02-30`), 400, 'bad_request');
    await expectError(call(alice, 'GET', `${root}/tasks?until=`), 400, 'bad_request');
  });

  it('一覧を出しているノートに見えている行は、重ねて出さない', async () => {
    await add({
      やること: '- [ ] 直に書いた\n- [ ] 日付つき [[2027年1月1日]]',
      '2027年1月1日': '- [ ] 今日の本文 [[2027年1月1日]]',
    });
    const here = { from: (await find('やること')).id };
    // 日付のあるものは、ほかのノートの分と合わせて、日付順に見たい。
    expect((await texts(here)).sort()).toEqual([
      '今日の本文 [[2027年1月1日]]',
      '日付つき [[2027年1月1日]]',
    ]);
    const today = { until: '2027-01-01', from: (await find('2027年1月1日')).id };
    expect(await texts(today)).toEqual(['日付つき [[2027年1月1日]]']);
  });

  it('仮のノート、エージェントとクラスのノート、消したノートからは集めない', async () => {
    await add({
      仮: '- [ ] 仮',
      係: '- [ ] 係',
      型: '- [ ] 型',
      消す: '- [ ] 消す',
      残る: '- [ ] 残る',
    });
    await database.pool.query(`update notes set is_provisional = true where title = '仮'`);
    await ok(call(alice, 'PATCH', `${root}/notes/${(await find('係')).id}`, { kind: 'agent' }));
    await ok(call(alice, 'PATCH', `${root}/notes/${(await find('型')).id}`, { kind: 'class' }));
    await ok(call(alice, 'DELETE', `${root}/notes/${(await find('消す')).id}`));
    expect(await texts()).toEqual(['残る']);
  });

  it('ほかのプロジェクトの行は混ざらず、参加していない人には見えない', async () => {
    await add({ 秘密: '- [ ] 秘密の用事' });
    const { slug } = await createBlankProject(alice, 'Other');
    expect(await ok(call(alice, 'GET', `/projects/${slug}/tasks`))).toMatchObject({ total: 0 });
    await invite(bob, `/projects/${slug}`);
    await expectError(call(bob, 'GET', `${root}/tasks`), 404, 'not_found');
  });

  it('日付のノートを改名しても、行の日付は変わらない', async () => {
    await add({ 旅行: '- [ ] 切符 [[2027年1月1日]]', '2027年1月1日': '晴れ' });
    const { id } = await find('2027年1月1日');
    await ok(call(alice, 'PATCH', `${root}/notes/${id}`, { title: '帰省の初日' }));
    expect(await read('旅行')).toBe('- [ ] 切符 [[2027年1月1日]]');
    expect(await rewriteOldLinks(database.db, 50)).toBe(0);
    expect(await texts({ on: '2027-01-01' })).toHaveLength(1);
  });

  it('長すぎる行は、途中まで見せる', () => {
    const [task] = findTasks(parseMarkdown(`- [ ] ${'長'.repeat(600)}`));
    expect(task?.text).toBe(`${'長'.repeat(500)}…`);
  });
});

describe('頼んだ人', () => {
  it('ほかの人にだけ頼んだ行は、数だけを伝え、求められたら出す', async () => {
    const other = await invite(bob);
    await add({
      分担: [
        `- [ ] 自分 @${me.username}`,
        `- [ ] ほかの人 @${other.username}`,
        `- [ ] 2人で @${other.username} @${me.username}`,
        '- [ ] 知らない名前 @nobody',
        '- [ ] だれでも',
      ].join('\n'),
    });
    const first = (text: string) => text.split(' ')[0];
    expect((await texts()).map(first)).toEqual(['自分', '2人で', '知らない名前', 'だれでも']);
    expect(await list()).toMatchObject({ total: 4, others: 1 });
    expect((await texts({ all: '1' })).map(first)).toContain('ほかの人');
    expect(await list({ all: '1' })).toMatchObject({ total: 5, others: 0 });
    expect((await texts({}, bob)).map(first)).toEqual([
      'ほかの人',
      '2人で',
      '知らない名前',
      'だれでも',
    ]);
    // 名前を変えても、前の名前で頼んだ行は、自分の分のまま。
    await ok(call(bob, 'PATCH', '/account', { username: 'bobby' }));
    expect((await texts({}, bob)).map(first)).toContain('ほかの人');
    // 抜けた人の分は、だれかが引き取れるように出す。
    await ok(call(alice, 'DELETE', `${root}/members/${other.id}`));
    expect(await list()).toMatchObject({ total: 5, others: 0 });
  });
});

describe('印を付ける', () => {
  it('元の行に、押した人の編集として付き、外すと戻る', async () => {
    await add({ 旅行: '- [ ] 切符\n- [ ] 宿' });
    const [ticket] = (await list()).tasks as [Task];
    await ok(tick(ticket));
    expect(await read('旅行')).toBe('- [x] 切符\n- [ ] 宿');
    expect(await texts()).toEqual(['宿']);
    const { rows } = await database.pool.query(
      'select user_id, run_id from note_updates order by seq desc limit 1',
    );
    expect(rows).toEqual([{ user_id: me.id, run_id: null }]);
    await ok(tick(ticket, false));
    expect(await texts()).toEqual(['切符', '宿']);
    // 2回押しても、同じ結果になる。
    await ok(tick(ticket, false));
    expect(await read('旅行')).toBe('- [ ] 切符\n- [ ] 宿');
  });

  it('見てから押すまでに行が増えても、同じ行に付く', async () => {
    await add({ 旅行: '- [ ] 切符\n- [ ] 宿' });
    const [, room] = (await list()).tasks as [Task, Task];
    await rewrite('旅行', '# 準備\n- [ ] 地図\n- [ ] 切符\n- [ ] 宿');
    await ok(tick(room));
    expect(await read('旅行')).toBe('# 準備\n- [ ] 地図\n- [ ] 切符\n- [x] 宿');
  });

  it('同じ文字の行は、何番目かで見分ける', async () => {
    await add({ 習慣: '- [ ] 走る\n- [ ] 休む\n- [ ] 走る\n- [ ] 走る' });
    const runs = (await list()).tasks.filter(({ text }) => text === '走る');
    await ok(tick(runs[1] as Task));
    // 上の行に印が付いても、次の番号はずれない。
    await ok(tick(runs[2] as Task));
    expect(await read('習慣')).toBe('- [ ] 走る\n- [ ] 休む\n- [x] 走る\n- [x] 走る');
  });

  it('書き換えられた行には付けず、そのことを伝える', async () => {
    await add({ 旅行: '- [ ] 切符' });
    const [ticket] = (await list()).tasks as [Task];
    await rewrite('旅行', '- [ ] 切符を2枚');
    await expectError(tick(ticket), 404, 'not_found');
    expect(await read('旅行')).toBe('- [ ] 切符を2枚');
  });

  it('見えないノートや、何も書いていないノートには、何も起きない', async () => {
    await add({ 旅行: '- [ ] 切符' });
    const [ticket] = (await list()).tasks as [Task];
    const empty = await ok(
      call<NoteSummary>(alice, 'POST', `${root}/notes`, { title: '空', kind: 'note' }),
    );
    await expectError(tick({ ...ticket, noteId: empty.id }), 404, 'not_found');
    const { rows } = await database.pool.query('select last_seq from notes where id = $1', [
      empty.id,
    ]);
    expect(rows).toEqual([{ last_seq: '0' }]);
    const { slug } = await createBlankProject(alice, 'Other');
    const { noteId, mark } = ticket;
    await expectError(
      call(alice, 'POST', `/projects/${slug}/tasks/tick`, { noteId, mark, isDone: true }),
      404,
      'not_found',
    );
    await ok(call(alice, 'DELETE', `${root}/notes/${noteId}`));
    await expectError(tick(ticket), 404, 'not_found');
  });
});

describe('写し', () => {
  it('前からあるノートの行は、一度だけ読み直して集める', async () => {
    await add({ 旅行: '- [ ] 切符', 日記: '晴れ' });
    // 表を足す前に書いて、反映も済んでいたノート。
    await database.pool.query('delete from note_tasks');
    await database.pool.query('update note_search set tasks_seq = -1');
    expect(await texts()).toEqual([]);
    const ids = await findUnsearchable(database.db);
    expect(ids).toHaveLength(2);
    for (const id of ids) await indexNote(database.db, id);
    expect(await texts()).toEqual(['切符']);
    expect(await findUnsearchable(database.db)).toEqual([]);
  });

  it('書いた直後でも、自分の書いた行が入っている', async () => {
    await add({ 旅行: '晴れ' });
    const { id } = await find('旅行');
    await appendUpdate(database.db, id, documentOf('- [ ] 切符'), me.id);
    expect(await texts()).toEqual(['切符']);
  });

  it('行が増えたか減ったところを、開いている人に知らせる', async () => {
    const keys = new Set<string>();
    const subscription = await subscribe<NotesMessage>(database.openClient, {
      onMessage: (message) => {
        if (message.type === 'links') for (const key of message.keys) keys.add(key);
      },
      onConnect() {},
      onDisconnect() {},
    });
    const heard = async (...titles: string[]) => {
      await expect.poll(() => [...keys]).toEqual(expect.arrayContaining(titles.map(noteKey)));
      keys.clear();
    };
    try {
      const today = new Date().toISOString().slice(0, 10);
      await add({ 旅行: '- [ ] 切符 [[2020年1月5日]]\n- [ ] 宿' });
      await heard('やること', '2020年1月5日', dayTitle(today));
      const [ticket] = (await list()).tasks as [Task];
      // 印を付けてもリンクは変わらないが、並んでいた行が減る。
      await ok(tick(ticket));
      await heard('やること', '2020年1月5日', dayTitle(today));
      await ok(call(alice, 'DELETE', `${root}/notes/${ticket.noteId}`));
      await heard('やること');
    } finally {
      await subscription.close();
    }
  });
});
