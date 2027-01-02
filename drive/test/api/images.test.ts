import type {
  FileHome,
  StartedImage,
  StorageUse,
  StoredFileDetail,
  StoredFileList,
} from '@brainoid/drive-contract';
import type {
  CreatedInvite,
  ImageView,
  NoteList,
  NoteSummary,
  PublicNote,
  PublicNoteList,
} from '@brainoid/notes-contract';
import { appendUpdate, indexNote } from '@brainoid/notes-core';
import type { Me, PublicConfig } from '@brainoid/shared-contract';
import { strFromU8, unzipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { purgeExpired } from '../../../app/src/parts/purging.ts';
import {
  alice,
  bob,
  call,
  carol,
  createBlankProject,
  database,
  documentOf,
  expectError,
  files,
  ok,
  type Person,
  rawRequest,
  signToken,
  startApi,
  useApi,
} from '../../../app/test/setup.ts';

/** ノートに入れた画像。だれが見られるか、いつ消えるか、どれだけ入るか。 */

useApi();

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const PHOTO = '元の写真';
const SMALL = '縮小版';
const idOf = (n: number) => `0198c0de-0000-7000-8000-${String(n).padStart(12, '0')}`;
const inputOf = (n: number, input: object = {}) => ({
  id: idOf(n),
  name: `写真${n}.jpg`,
  type: 'image/jpeg',
  size: Buffer.byteLength(PHOTO),
  small: { type: 'image/webp', size: Buffer.byteLength(SMALL) },
  ...input,
});

let root: string;
let slug: string;
beforeEach(async () => {
  await ok(call(alice, 'POST', '/session'));
  ({ slug } = await createBlankProject(alice, 'Notes'));
  root = `/projects/${slug}`;
  await invite(bob, root);
  // キャロルは、別のプロジェクトの参加者。
  await invite(carol, `/projects/${(await createBlankProject(alice, 'Elsewhere')).slug}`);
});
async function invite(who: Person, to: string) {
  const { token } = await ok(call<CreatedInvite>(alice, 'POST', `${to}/invites`));
  await ok(call(who, 'POST', '/invites/accept', { token }));
}

const start = (who: Person, n: number, input: object = {}, at = root) =>
  call<StartedImage>(who, 'POST', `${at}/images`, inputOf(n, input));
const put = ({ url, headers }: StartedImage['upload'], body: string) =>
  rawRequest(url, { method: 'PUT', headers, body });
const finish = (who: Person, n: number, at = root) =>
  call(who, 'POST', `${at}/images/${idOf(n)}/finish`);
/** 画像を1つ、入れ終える。 */
async function add(who: Person, n: number, at = root): Promise<string> {
  const { upload, small } = await ok(start(who, n, {}, at));
  expect((await put(upload, PHOTO)).status).toBe(200);
  if (small) expect((await put(small, SMALL)).status).toBe(200);
  await ok(finish(who, n, at));
  return `/files/${idOf(n)}`;
}
const view = (who: Person, ...ns: number[]) =>
  call<ImageView[]>(who, 'POST', `${root}/images/view`, { ids: ns.map(idOf) });
const stateOf = async (n: number, who = alice) => (await ok(view(who, n)))[0]?.state;
const readUrl = async (url: string) => (await rawRequest(url)).text();
const own = (who: Person, where = '') =>
  ok(call<StoredFileList>(who, 'GET', `/files${where && `?in=${where}`}`));
const use = (who: Person) => ok(call<StorageUse>(who, 'GET', '/files/use'));
const detail = (who: Person, n: number) => call<StoredFileDetail>(who, 'GET', `/files/${idOf(n)}`);
const trash = (who: Person, ...ns: number[]) =>
  call(who, 'POST', '/files/trash', { ids: ns.map(idOf) });
const restore = (who: Person, ...ns: number[]) =>
  call(who, 'POST', '/files/restore', { ids: ns.map(idOf) });
const userIdOf = async (who: Person) => (await ok(call<Me>(who, 'POST', '/session'))).id;
/** Driveから、ノートを開くときのアドレス。 */
const linkTo = (title: string) => ({
  title,
  path: `/projects/${slug}/notes/${encodeURIComponent(title)}`,
});
const contents = async () =>
  (await database.pool.query('select id from drive.files order by id')).rows.map(({ id }) => id);

async function write(title: string, markdown: string): Promise<NoteSummary> {
  const note = await ok(call<NoteSummary>(alice, 'POST', `${root}/notes`, { title }));
  await appendUpdate(database.db, note.id, documentOf(markdown), await userIdOf(alice));
  await indexNote(database.db, note.id);
  return note;
}

describe('画像を入れる', () => {
  it('送り終えるまでは、送っている途中だと伝え、終わると縮小版を見せる', async () => {
    const { upload, small } = await ok(start(alice, 1));
    expect(await stateOf(1, bob)).toBe('uploading');
    await put(upload, PHOTO);
    await expectError(finish(alice, 1), 400, 'bad_request');
    await put(small as StartedImage['upload'], SMALL);
    // 送った人の代わりに、終わったことにはできない。
    await expectError(finish(bob, 1), 404, 'not_found');
    await ok(finish(alice, 1));
    await ok(finish(alice, 1));

    const [shown] = await ok(view(bob, 1));
    if (shown?.state !== 'ready') throw new Error('見られません');
    expect(await readUrl(shown.url)).toBe(SMALL);
    expect((await rawRequest(shown.url)).headers.get('Content-Type')).toBe('image/webp');

    const file = await ok(detail(bob, 1));
    expect(file).toMatchObject({ name: '写真1.jpg', kind: 'image', links: [], mayTrash: false });
    expect(await readUrl(file.url)).toBe(PHOTO);
    const saved = await rawRequest(file.downloadUrl);
    expect(saved.headers.get('Content-Disposition')).toContain('attachment; filename*=UTF-8');
  });

  it('参加していない人と、ほかのプロジェクトからは見えない', async () => {
    await add(alice, 1);
    await expectError(view(carol, 1), 404, 'not_found');
    await expectError(detail(carol, 1), 404, 'not_found');
    await expectError(start(carol, 2), 404, 'not_found');
    const other = await createBlankProject(alice, 'Other');
    const seen = await ok(
      call<ImageView[]>(alice, 'POST', `/projects/${other.slug}/images/view`, { ids: [idOf(1)] }),
    );
    expect(seen).toEqual([{ id: idOf(1), state: 'missing' }]);
  });

  it.each([
    ['SVG', { type: 'image/svg+xml' }],
    ['録音', { type: 'audio/mp4' }],
    ['大きすぎる画像', { size: 201 * MB }],
    ['縮小版のない写真', { small: null }],
    ['大きな縮小版', { small: { type: 'image/png', size: 6 * MB } }],
    ['縮小版のない、大きなGIF', { type: 'image/gif', size: 6 * MB, small: null }],
    ['番号ではないもの', { id: '../../secret' }],
  ])('%sは断る', async (_, input) => {
    await expectError(start(alice, 1, input), 400, 'bad_request');
  });

  it('動くGIFは、縮小版を作らずに、そのまま見せる', async () => {
    const { upload, small } = await ok(start(alice, 1, { type: 'image/gif', small: null }));
    expect(small).toBeNull();
    await put(upload, PHOTO);
    await ok(finish(alice, 1));
    const [shown] = await ok(view(alice, 1));
    expect(shown?.state === 'ready' && (await readUrl(shown.url))).toBe(PHOTO);
  });

  it('使われている番号では、入れられない', async () => {
    await add(alice, 1);
    await expectError(start(bob, 1), 400, 'bad_request');
    const other = await createBlankProject(carol, 'Other');
    await expectError(start(carol, 1, {}, `/projects/${other.slug}`), 400, 'bad_request');
    expect((await ok(detail(bob, 1))).name).toBe('写真1.jpg');
  });

  it('返事が届かずに入れ始め直しても、2つには数えず、続きから送れる', async () => {
    await ok(start(alice, 1));
    const { upload, small } = await ok(start(alice, 1));
    expect((await use(alice)).used).toBe(Buffer.byteLength(PHOTO + SMALL));
    await put(upload, PHOTO);
    await put(small as StartedImage['upload'], SMALL);
    await ok(finish(alice, 1));
    // 違う画像なら、同じ番号では送れない。
    await ok(start(alice, 2));
    await expectError(start(alice, 2, { size: 9 }), 400, 'bad_request');
    await expectError(start(bob, 2), 400, 'bad_request');
  });

  it('置き場がなければ、入れられないと画面に伝える', async () => {
    expect((await ok(call<PublicConfig>(null, 'GET', '/config'))).images).toBe(true);
    const bare = startApi({});
    const config = await ok(call<PublicConfig>(null, 'GET', '/config', undefined, bare));
    expect(config.images).toBe(false);
    await expectError(call(alice, 'POST', `${root}/images`, inputOf(1), bare), 404, 'not_found');
  });
});

describe('ノートに入れた画像', () => {
  it('カバー画像になり、番号は、検索と書き出しの文に出ない', async () => {
    const url = await add(alice, 1);
    await write('旅', `![海](${url})\n海に行った`);
    const { notes } = await ok(call<NoteList>(bob, 'GET', `${root}/notes`));
    expect(notes[0]).toMatchObject({ cover: url, excerpt: '海に行った' });
    const search = (q: string) =>
      call(alice, 'GET', `${root}/search?${new URLSearchParams({ q })}`);
    expect(JSON.stringify(await search(idOf(1).slice(-12)))).not.toContain('旅');
    expect(JSON.stringify(await search('海'))).toContain('旅');
  });

  it('使っているノートがわかる。ノートから外しても、画像は残る', async () => {
    const url = await add(alice, 1);
    const note = await write('旅', `表紙:: ![](${url})`);
    await write('計画', `[写真](${url})`);
    expect((await ok(detail(bob, 1))).links).toEqual([linkTo('旅'), linkTo('計画')]);
    await ok(call(alice, 'DELETE', `${root}/notes/${note.id}`));
    expect((await ok(detail(bob, 1))).links).toEqual([linkTo('計画')]);
    expect(await stateOf(1)).toBe('ready');
  });

  it('ほかのプロジェクトのノートに番号を書いても、そのタイトルは見えない', async () => {
    const other = await createBlankProject(carol, 'Other');
    await add(carol, 1, `/projects/${other.slug}`);
    await write('秘密', `![](/files/${idOf(1)})`);
    expect((await ok(detail(carol, 1))).links).toEqual([]);
  });
});

describe('一般公開したノートの画像', () => {
  const open = (n: number, at = slug) => rawRequest(`/api/public/projects/${at}/images/${idOf(n)}`);

  it('見せている画像の縮小版だけが、だれにでも見える', async () => {
    const [shown, linked, hidden, cover] = [
      await add(alice, 1),
      await add(alice, 2),
      await add(alice, 3),
      await add(alice, 4),
    ];
    const note = await write(
      '旅',
      `表紙:: ![](${cover})\n\n![海](${shown})\n[元の写真](${linked})\n\`![](${hidden})\``,
    );
    expect((await open(1)).status).toBe(404);
    await ok(call(alice, 'PUT', `${root}/notes/${note.id}/publication`));

    const response = await open(1);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/webp');
    expect(response.headers.get('Content-Length')).toBe(String(Buffer.byteLength(SMALL)));
    expect(await response.text()).toBe(SMALL);
    expect((await open(4)).status).toBe(200);
    for (const n of [2, 3, 5]) expect((await open(n)).status).toBe(404);
    expect((await open(1, 'other')).status).toBe(404);

    const read = await ok(
      call<PublicNote>(null, 'GET', `/public/projects/${slug}/note-by-title?title=旅`),
    );
    expect(read.markdown).toContain(`![海](${shown})`);
    const list = await ok(call<PublicNoteList>(null, 'GET', `/public/projects/${slug}/notes`));
    expect(list.notes[0]?.cover).toBe(cover);

    await ok(trash(alice, 4));
    expect((await open(4)).status).toBe(404);
    await ok(call(alice, 'DELETE', `${root}/notes/${note.id}/publication`));
    expect((await open(1)).status).toBe(404);
  });

  it('ほかのプロジェクトの画像は、番号を書いて公開しても見えない', async () => {
    const other = await createBlankProject(carol, 'Other');
    await add(carol, 1, `/projects/${other.slug}`);
    const note = await write('まね', `![](/files/${idOf(1)})`);
    await ok(call(alice, 'PUT', `${root}/notes/${note.id}/publication`));
    expect((await open(1)).status).toBe(404);
  });
});

describe('容量の枠', () => {
  /** 送っていないので、中身は要らない。 */
  const big = (who: Person, n: number, mb: number) => start(who, n, { size: mb * MB });

  it('1人1GBまで。同時に入れ始めても超えず、ほかの人の枠は減らない', async () => {
    const sent = await Promise.all([1, 2, 3, 4, 5, 6, 7].map((n) => big(alice, n, 190)));
    expect(sent.filter(({ status }) => status === 201)).toHaveLength(5);
    await expectError(big(alice, 8, 100), 413, 'storage_full');
    await ok(big(alice, 9, 50));
    await ok(big(bob, 10, 190));
    const { used, limit } = await use(alice);
    expect(limit).toBe(1024 * MB);
    // 縮小版も数える。
    expect(used).toBe(1000 * MB + 6 * Buffer.byteLength(SMALL));
  });

  it('枠の大きさは、サーバーの設定で変えられる', async () => {
    const api = startApi({}, { FILES_DIR: '/tmp/unused', STORAGE_GB_PER_PERSON: 0.1 });
    await expectError(
      call(alice, 'POST', `${root}/images`, inputOf(1, { size: 103 * MB }), api),
      413,
      'storage_full',
    );
  });

  it('ごみ箱に入れると見えなくなり、元に戻せる。空にすると、容量が空く', async () => {
    const url = await add(alice, 1);
    await add(alice, 2);
    await write('旅', `![](${url})`);
    const size = Buffer.byteLength(PHOTO + SMALL);
    expect(await use(alice)).toMatchObject({ used: 2 * size, trashed: 0 });
    expect((await own(alice)).files.map(({ name }) => name)).toEqual(['写真2.jpg', '写真1.jpg']);

    await ok(trash(alice, 1));
    expect(await stateOf(1, bob)).toBe('trashed');
    expect((await own(alice)).files.map(({ name }) => name)).toEqual(['写真2.jpg']);
    const [trashed] = (await own(alice, 'trash')).files;
    expect(trashed).toMatchObject({ name: '写真1.jpg', links: [linkTo('旅')] });
    const days = (Date.parse(trashed?.purgeAt ?? '') - Date.now()) / DAY;
    expect(Math.round(days)).toBe(30);
    expect(await use(alice)).toMatchObject({ used: 2 * size, trashed: size });

    await ok(restore(alice, 1));
    expect(await stateOf(1, bob)).toBe('ready');
    await ok(trash(alice, 1));
    await ok(call(alice, 'DELETE', '/files/trash'));
    expect(await stateOf(1)).toBe('missing');
    expect(await use(alice)).toMatchObject({ used: size, trashed: 0 });
    expect(await contents()).toEqual([idOf(2)]);
  });

  it('片付けられるのは、入れた人と、プロジェクトの所有者だけ', async () => {
    await add(alice, 1);
    await add(bob, 2);
    await expectError(trash(bob, 1), 403, 'forbidden');
    await expectError(trash(carol, 1), 404, 'not_found');
    // 1つでもできなければ、どれも動かさない。
    await expectError(trash(bob, 2, 1), 403, 'forbidden');
    expect((await own(bob, 'trash')).files).toEqual([]);
    await ok(trash(alice, 2));
    expect((await own(bob, 'trash')).files).toHaveLength(1);
    // ほかの人のごみ箱までは、空にしない。
    await ok(call(alice, 'DELETE', '/files/trash'));
    await ok(restore(bob, 2));
  });

  it('一覧は、続きから読める', async () => {
    const userId = await userIdOf(alice);
    await database.pool.query(
      `insert into drive.files (id, project_id, user_id, shelf, name, type, size, key, created_at, uploaded_at)
       select ('0198c0de-0000-7000-8000-' || lpad(n::text, 12, '0'))::uuid,
         (select id from projects where slug = $2), $1, 'images', n::text, 'image/png', 1, n::text,
         date_trunc('second', now()), now()
       from generate_series(1, 130) n`,
      [userId, slug],
    );
    const names: string[] = [];
    let after: string | null = '';
    while (after !== null) {
      const page: StoredFileList = await ok(
        call<StoredFileList>(alice, 'GET', `/files?${new URLSearchParams({ after })}`),
      );
      names.push(...page.files.map(({ name }) => name));
      after = page.next;
    }
    expect(names).toEqual(Array.from({ length: 130 }, (_, n) => String(130 - n)));
    await expectError(call(alice, 'GET', '/files?after=x'), 400, 'bad_request');
  });
});

describe('Driveの一覧', () => {
  const names = ({ files }: StoredFileList) => files.map(({ name }) => name);
  const list = async (who: Person, query: Record<string, string> = {}) =>
    names(await ok(call(who, 'GET', `/files?${new URLSearchParams(query)}`)));
  const months = (who: Person, query: Record<string, string> = {}) =>
    ok(call<string[]>(who, 'GET', `/files/months?${new URLSearchParams(query)}`));
  const setTime = (n: number, time: string) =>
    database.pool.query('update drive.files set created_at = $2 where id = $1', [idOf(n), time]);

  it('参加しているプロジェクトのファイルが、だれが入れたものでも並ぶ', async () => {
    await add(alice, 1);
    await add(bob, 2);
    await ok(start(alice, 3));
    const other = await createBlankProject(carol, 'Other');
    await add(carol, 4, `/projects/${other.slug}`);
    expect(await list(alice)).toEqual(['写真2.jpg', '写真1.jpg']);
    expect(await list(bob)).toEqual(['写真2.jpg', '写真1.jpg']);
    expect(await list(carol)).toEqual(['写真4.jpg']);
    const { files } = await own(bob);
    expect(files.map(({ mayTrash }) => mayTrash)).toEqual([true, false]);
    expect(files[0]?.project).toEqual({ slug, name: 'Notes' });
  });

  it('ごみ箱には、自分が元に戻せるものだけが並ぶ', async () => {
    await add(alice, 1);
    await add(bob, 2);
    await ok(trash(alice, 1, 2));
    expect(await list(alice, { in: 'trash' })).toEqual(['写真2.jpg', '写真1.jpg']);
    expect(await list(bob, { in: 'trash' })).toEqual(['写真2.jpg']);
    expect(await list(bob)).toEqual([]);
    await ok(restore(alice, 1, 2));
    expect(await list(bob)).toEqual(['写真2.jpg', '写真1.jpg']);
  });

  it('1つのプロジェクトに絞れる。参加していないプロジェクトでは、絞れない', async () => {
    const trip = await createBlankProject(alice, 'Trip');
    const other = await createBlankProject(carol, 'Other');
    await add(alice, 1);
    await add(bob, 2);
    await add(alice, 3, `/projects/${trip.slug}`);
    await setTime(3, '2026-11-15T00:00:00Z');
    expect(await list(alice)).toEqual(['写真2.jpg', '写真1.jpg', '写真3.jpg']);
    expect(await list(alice, { project: slug })).toEqual(['写真2.jpg', '写真1.jpg']);
    expect(await list(alice, { project: trip.slug })).toEqual(['写真3.jpg']);
    expect(await list(alice, { project: trip.slug, in: 'unlinked' })).toEqual(['写真3.jpg']);
    expect(await list(alice, { project: trip.slug, kind: 'recording' })).toEqual([]);
    expect(await months(alice, { project: trip.slug })).toEqual(['2026-11']);
    expect(await months(alice, { project: slug })).not.toContain('2026-11');

    // 絞っても、ごみ箱に出るのは、自分が元に戻せるものだけ。
    await ok(trash(alice, 1, 2, 3));
    expect(await list(alice, { project: slug, in: 'trash' })).toEqual(['写真2.jpg', '写真1.jpg']);
    expect(await list(bob, { project: slug, in: 'trash' })).toEqual(['写真2.jpg']);
    expect(await list(alice, { project: trip.slug, in: 'trash' })).toEqual(['写真3.jpg']);

    for (const path of ['/files', '/files/months']) {
      for (const project of [trip.slug, other.slug, 'none']) {
        await expectError(call(bob, 'GET', `${path}?project=${project}`), 404, 'not_found');
      }
      await expectError(call(bob, 'GET', `${path}?project=`), 400, 'bad_request');
    }
  });

  it('種類と、見ている人の時間帯での月で絞れる', async () => {
    await add(alice, 1);
    await add(alice, 2);
    await setTime(1, '2026-11-30T14:59:00Z');
    await setTime(2, '2026-11-30T15:00:00Z');
    const timeZone = 'Asia/Tokyo';
    expect(await months(alice, { timeZone })).toEqual(['2026-12', '2026-11']);
    expect(await months(alice)).toEqual(['2026-11']);
    expect(await months(alice, { timeZone, kind: 'recording' })).toEqual([]);
    expect(await months(alice, { timeZone, in: 'trash' })).toEqual([]);
    expect(await list(alice, { timeZone, month: '2026-12' })).toEqual(['写真2.jpg']);
    expect(await list(alice, { timeZone, month: '2026-11', kind: 'image' })).toEqual(['写真1.jpg']);
    expect(await list(alice, { kind: 'recording' })).toEqual([]);
    for (const wrong of [
      { month: '2026-13' },
      { kind: 'pdf' },
      { in: 'everywhere' },
      { timeZone: '+09:00', month: '2026-12' },
      { timeZone: "x'; drop", month: '2026-12' },
    ]) {
      const query = new URLSearchParams(wrong as unknown as Record<string, string>);
      await expectError(call(alice, 'GET', `/files?${query}`), 400, 'bad_request');
    }
  });

  it('どのノートにもつながっていないものだけを、続きまで探せる', async () => {
    const shown = await add(alice, 1);
    await add(alice, 2);
    const note = await write('旅', `![](${shown})`);
    expect(await list(alice, { in: 'unlinked' })).toEqual(['写真2.jpg']);
    await ok(call(alice, 'DELETE', `${root}/notes/${note.id}`));
    expect(await list(alice, { in: 'unlinked' })).toEqual(['写真2.jpg', '写真1.jpg']);

    // つながっているものが、どれだけ間に挟まっていても、その先まで読める。
    const userId = await userIdOf(alice);
    const many = await write('たくさん', '');
    await database.pool.query(
      `with added as (
         insert into drive.files (id, project_id, user_id, shelf, name, type, size, key, created_at, uploaded_at)
         select ('0198c0de-0000-7000-9000-' || lpad(n::text, 12, '0'))::uuid,
           (select id from projects where slug = $2), $1, 'images', n::text, 'image/png', 1, n::text,
           now() + make_interval(secs => n), now()
         from generate_series(1, 1300) n returning id, name
       )
       insert into note_files (note_id, file_id, is_shown) select $3, id, true from added where name::int % 650 <> 0`,
      [userId, slug, many.id],
    );
    const found: string[] = [];
    let after: string | null = '';
    while (after !== null) {
      const page: StoredFileList = await ok(
        call(alice, 'GET', `/files?${new URLSearchParams({ in: 'unlinked', after })}`),
      );
      found.push(...names(page));
      after = page.next;
    }
    expect(found).toEqual(['1300', '650', '写真2.jpg', '写真1.jpg']);
  });

  it('一覧用の見本を送ってあれば、それを見せる。なければ、縮小版を見せる', async () => {
    const SAMPLE = '見本';
    const { upload, small, thumb } = await ok(
      start(alice, 1, { thumbSize: Buffer.byteLength(SAMPLE) }),
    );
    if (!small || !thumb) throw new Error('送り先がありません');
    await put(upload, PHOTO);
    await put(small, SMALL);
    await expectError(finish(alice, 1), 400, 'bad_request');
    await put(thumb, SAMPLE);
    await ok(finish(alice, 1));
    await add(alice, 2);
    const [second, first] = (await own(alice)).files;
    expect(await readUrl(first?.thumbUrl ?? '')).toBe(SAMPLE);
    expect(await readUrl(second?.thumbUrl ?? '')).toBe(SMALL);
    expect(first?.size).toBe(Buffer.byteLength(PHOTO + SMALL + SAMPLE));
    expect((await use(alice)).used).toBe((first?.size ?? 0) + (second?.size ?? 0));
    await ok(trash(alice, 1));
    await ok(call(alice, 'DELETE', '/files/trash'));
    expect((await rawRequest(first?.thumbUrl ?? '')).status).toBe(404);
  });

  it('選んだプロジェクトに、直接入れられる', async () => {
    const other = await createBlankProject(carol, 'Other');
    expect(await ok(call<FileHome[]>(bob, 'GET', '/files/homes'))).toEqual([
      { slug, name: 'Notes', memberCount: 2 },
    ]);
    const put1 = (who: Person, project: string) =>
      call<StartedImage>(who, 'POST', '/files', { ...inputOf(1), project });
    await expectError(put1(bob, other.slug), 404, 'not_found');
    const { upload, small } = await ok(put1(bob, slug));
    await put(upload, PHOTO);
    await put(small as StartedImage['upload'], SMALL);
    await expectError(call(alice, 'POST', `/files/${idOf(1)}/finish`), 404, 'not_found');
    await ok(call(bob, 'POST', `/files/${idOf(1)}/finish`));
    expect(await list(alice, { in: 'unlinked' })).toEqual(['写真1.jpg']);
    expect(await ok(detail(alice, 1))).toMatchObject({ links: [], owner: { isMe: false } });
    expect(await ok(detail(bob, 1))).toMatchObject({ owner: { isMe: true } });
  });
});

describe('人やプロジェクトがいなくなる', () => {
  it('抜けた人の画像は残り、所有者の枠に移る', async () => {
    await add(bob, 1);
    const size = (await use(bob)).used;
    await ok(call(bob, 'DELETE', `${root}/members/${await userIdOf(bob)}`));
    expect(await stateOf(1)).toBe('ready');
    expect((await use(bob)).used).toBe(0);
    expect((await use(alice)).used).toBe(size);
    await expectError(detail(bob, 1), 404, 'not_found');
  });

  it('退会すると、自分だけのプロジェクトの画像は消え、みんなのプロジェクトの画像は残る', async () => {
    await add(bob, 1);
    const alone = await createBlankProject(bob, 'Alone');
    await add(bob, 2, `/projects/${alone.slug}`);
    await ok(call(bob, 'DELETE', '/account'));
    await files.drive.sweep(database.db, () => {});
    expect(await contents()).toEqual([idOf(1)]);
    expect((await own(alice)).files).toHaveLength(1);
  });

  it('プロジェクトを削除しても、完全に消えるまでは数え、先に片付けることもできる', async () => {
    await add(alice, 1);
    await add(alice, 2);
    await add(bob, 3);
    await write('旅', `![](/files/${idOf(1)})`);
    await ok(call(alice, 'DELETE', root));
    const left = (await own(alice)).files;
    expect(left.map(({ project, links }) => ({ project, links }))).toEqual([
      { project: null, links: [] },
      { project: null, links: [] },
    ]);
    await expectError(detail(bob, 1), 404, 'not_found');
    await ok(trash(alice, 1));
    await ok(call(alice, 'DELETE', '/files/trash'));
    expect(await contents()).toEqual([idOf(2), idOf(3)]);
    await purgeExpired(database.db, new Date(Date.now() + 31 * DAY));
    await files.drive.sweep(database.db, () => {});
    expect(await contents()).toEqual([]);
  });

  it('ごみ箱の30日と、送り終えなかった1日が過ぎると、片付く', async () => {
    await add(alice, 1);
    await add(alice, 2);
    await ok(start(alice, 3));
    await ok(trash(alice, 1));
    expect(await purgeExpired(database.db)).toMatchObject({ trashed: 0 });
    const later = new Date(Date.now() + 2 * DAY);
    await purgeExpired(database.db, later);
    await files.drive.sweep(database.db, () => {}, later);
    expect(await contents()).toEqual([idOf(1), idOf(2)]);
    expect(await purgeExpired(database.db, new Date(Date.now() + 31 * DAY))).toMatchObject({
      trashed: 1,
    });
    await files.drive.sweep(database.db, () => {});
    expect(await contents()).toEqual([idOf(2)]);
  });
});

describe('書き出し', () => {
  it('画像もzipに入り、ノートからは、そのファイルを指す', async () => {
    const url = await add(alice, 1);
    await ok(start(alice, 2, { name: '送っている途中.jpg' }));
    const { upload, small } = await ok(start(bob, 3, { name: '写真1.png', type: 'image/png' }));
    await put(upload, PHOTO);
    await put(small as StartedImage['upload'], SMALL);
    await ok(finish(bob, 3));
    await add(alice, 4);
    await ok(trash(alice, 4));
    await write('旅', `表紙:: ![](${url})\n\n![海](${url}) ![](/files/${idOf(4)})`);

    const response = await rawRequest(`/api${root}/export`, {
      headers: { Authorization: `Bearer ${await signToken(alice)}` },
    });
    const zip = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(zip).toSorted()).toEqual([
      'files/写真1.jpg',
      'files/写真1.png',
      'index.md',
      '旅.md',
    ]);
    expect(strFromU8(zip['files/写真1.jpg'] as Uint8Array)).toBe(PHOTO);
    const note = strFromU8(zip['旅.md'] as Uint8Array);
    expect(note).toContain('表紙: "![](files/写真1.jpg)"');
    expect(note).toContain(`![海](files/写真1.jpg) ![](/files/${idOf(4)})`);
  });
});
