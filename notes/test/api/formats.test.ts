import { once } from 'node:events';
import {
  CLOSE,
  DOCUMENT_FORMAT,
  type NoteSummary,
  type NoteVersionContent,
  type NoteVersions,
  type ProjectSummary,
  type SearchPage,
} from '@brainoid/notes-contract';
import { appendUpdate, exportNote, indexNote, loadDocument } from '@brainoid/notes-core';
import type { Me } from '@brainoid/shared-contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type WebSocket as Socket, WebSocketServer } from 'ws';
import {
  alice,
  call,
  createBlankProject,
  database,
  documentOf,
  ok,
  signToken,
  useApi,
} from '../../../app/test/setup.ts';
import { Line, MemoryStore, until, Writer } from '../../../app/test/sync-tools.ts';
import { NewerFormatError } from '../../core/src/notes/content.ts';
import { $type } from '../../document/test/client.ts';
import { OLD_BODY } from '../../document/test/old-body.ts';

useApi();

const OLD = DOCUMENT_FORMAT - 1;
const NEWER = DOCUMENT_FORMAT + 1;
const query = async <T>(sql: string, values: unknown[] = []) =>
  (await database.pool.query(sql, values)).rows as T[];

let project: ProjectSummary;
let root: string;
let note: NoteSummary;
let me: Me;
let line: Line;
let writers: Writer[] = [];

beforeEach(async () => {
  me = await ok(call<Me>(alice, 'POST', '/session'));
  project = await createBlankProject(alice, 'Notes');
  root = `/projects/${project.slug}`;
  note = await ok(call<NoteSummary>(alice, 'POST', `${root}/notes`, { title: 'ノート' }));
  line = new Line();
});
afterEach(async () => {
  for (const writer of writers) writer.connection.leave();
  await line.close();
  writers = [];
});

/** 前の版のサーバーが保存したノートにする。 */
async function makeOld(): Promise<void> {
  await query('delete from note_snapshots');
  await query('delete from note_updates');
  await query('insert into note_updates (note_id, seq, update, format) values ($1, 1, $2, $3)', [
    note.id,
    Buffer.from(OLD_BODY.state),
    OLD,
  ]);
  await query('update notes set format = $1, last_seq = 1, indexed_seq = 0', [OLD]);
}
/** 新しい版のサーバーが、このノートを移した。 */
async function makeNewer(): Promise<void> {
  const [row] = await query<{ last_seq: string }>(
    'update notes set format = $1, last_seq = last_seq + 1 returning last_seq',
    [NEWER],
  );
  await query('insert into note_updates (note_id, seq, update, format) values ($1, $2, $3, $4)', [
    note.id,
    row?.last_seq,
    Buffer.from([1, 2, 3]),
    NEWER,
  ]);
  await query("select pg_notify('brainoid', $1)", [
    JSON.stringify({ type: 'updates', noteId: note.id, seq: Number(row?.last_seq) }),
  ]);
}

function open(store?: MemoryStore, url?: string): Writer {
  const on = url ? ({ url } as Line) : line;
  const writer = new Writer(on, { id: note.id }, alice, store);
  writers.push(writer);
  return writer;
}
const typeAtStart = (writer: Writer, text: string) => writer.edit(() => $type(0, 0, text));
const formats = () =>
  query('select n.format, n.last_seq::int as seq from notes n where n.id = $1', [note.id]);

describe('前の形式で保存したノート', () => {
  it('開くと今の形式に移り、そのまま続きを書ける', async () => {
    await makeOld();
    await line.start();
    const [a, b] = [open(), open()] as const;
    await Promise.all([a.opened(), b.opened()]);
    expect(a.markdown().join('\n')).toBe(OLD_BODY.markdown);
    typeAtStart(a, '新しい');
    await a.saved();
    await until(() => b.text().startsWith('新しい題'), '相手に届く');
    // 同時に開いても、移すのは1回だけ。元の更新は、そのまま残す。
    expect(await query('select seq::int, format from note_updates order by seq')).toEqual([
      { seq: 1, format: OLD },
      { seq: 2, format: DOCUMENT_FORMAT },
      { seq: 3, format: DOCUMENT_FORMAT },
    ]);
    expect(a.errors).toEqual([]);
  });

  it('書き出すときや、一覧に反映するときにも移る', async () => {
    await makeOld();
    const file = await exportNote(database.db, project, me.id, note.id);
    expect(file).toContain('著者: "[[宮沢賢治]]"');
    const found = await ok(call<SearchPage>(alice, 'GET', `${root}/search?q=引用した行`));
    expect(found.results).toHaveLength(1);
    expect(await formats()).toEqual([{ format: DOCUMENT_FORMAT, seq: 2 }]);
  });

  it('移しただけでは、履歴も「新しく書いた順」も変わらない', async () => {
    const import_ = { notes: [{ title: '取り込み', markdown: '本文' }] };
    await ok(call(alice, 'POST', `${root}/import`, import_));
    await query('delete from notes where id = $1', [note.id]);
    const before = await query<{ saved_at: Date }>('select * from note_snapshots');
    const [{ updated_at: updatedAt, id } = {}] = await query<{ updated_at: Date; id: string }>(
      'select * from notes',
    );
    // 中身を変えずに、前の番号だけを付ける。
    await query('update notes set format = $1', [OLD]);
    await indexNote(database.db, id ?? '');
    expect(await query('select format, updated_at from notes')).toEqual([
      { format: DOCUMENT_FORMAT, updated_at: updatedAt },
    ]);
    expect(await query('select * from note_snapshots')).toEqual(before);

    // 本文を移す更新が増えても、版は増えない。
    await query('update note_snapshots set state = $1, markdown = $2, facts = $3', [
      Buffer.from(OLD_BODY.state),
      OLD_BODY.markdown,
      JSON.stringify(OLD_BODY.facts),
    ]);
    await query('update notes set format = $1', [OLD]);
    await indexNote(database.db, id ?? '');
    const after = await query<{ id: string; seq: string; saved_at: Date }>(
      'select * from note_snapshots',
    );
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ seq: '2', saved_at: before[0]?.saved_at });
    expect(await query('select updated_at from notes')).toEqual([{ updated_at: updatedAt }]);
  });

  it('ゴミ箱のノートも、失わずに移す', async () => {
    await makeOld();
    await ok(call(alice, 'DELETE', `${root}/notes/${note.id}`));
    await indexNote(database.db, note.id);
    const { document } = await loadDocument(database.db, note.id);
    expect(document.facts()).toEqual(OLD_BODY.facts);
    expect(await formats()).toEqual([{ format: DOCUMENT_FORMAT, seq: 2 }]);
  });

  it('履歴の前の版は、保存した本文の形式によらず読める', async () => {
    const markdown = '前の版\n著者:: [[宮沢賢治]]';
    await ok(call(alice, 'POST', `${root}/import`, { notes: [{ title: '本', markdown }] }));
    const [{ id } = {}] = await query<{ id: string }>(`select id from notes where title = '本'`);
    await query('update note_snapshots set state = $1 where note_id = $2', [Buffer.from([9]), id]);
    const { versions } = await ok(call<NoteVersions>(alice, 'GET', `${root}/notes/${id}/versions`));
    const version = await ok(
      call<NoteVersionContent>(alice, 'GET', `${root}/notes/${id}/versions/${versions[0]?.id}`),
    );
    expect(version).toMatchObject({
      markdown: '前の版',
      facts: { type: null, properties: [{ name: '著者', values: ['[[宮沢賢治]]'] }] },
    });
  });
});

describe('新しい版に入れ替わる途中', () => {
  it('古いサーバーは、移し終えたノートを読まず、書き込まない', async () => {
    await makeNewer();
    const { db } = database;
    await expect(loadDocument(db, note.id)).rejects.toThrow(NewerFormatError);
    await expect(appendUpdate(db, note.id, documentOf('x'), null)).rejects.toThrow(
      NewerFormatError,
    );
    await expect(indexNote(db, note.id)).rejects.toThrow(NewerFormatError);
    expect(await formats()).toEqual([{ format: NEWER, seq: 1 }]);
  });

  it('開いている間に移されたら、画面を切り、書いた分は手元に残す', async () => {
    await line.start();
    const writer = open();
    await writer.opened();
    typeAtStart(writer, '保存した');
    await writer.saved();
    await makeNewer();
    await writer.reaches('offline');
    typeAtStart(writer, '残る');
    await until(() => writer.store.items.size === 1, '控える');
    expect(writer.text()).toBe('残る保存した');
    expect(await formats()).toEqual([{ format: NEWER, seq: 2 }]);
  });

  it('古い画面には開き直すように伝え、新しい画面には少し待ってもらう', async () => {
    await line.start();
    const codeFor = async (format: number) => {
      const token = await signToken(alice);
      const socket = new WebSocket(line.url);
      return new Promise<number>((resolve) => {
        socket.onopen = () =>
          socket.send(
            JSON.stringify({ type: 'open', token, noteId: note.id, format, since: null }),
          );
        socket.onclose = ({ code }) => resolve(code);
      });
    };
    expect(await codeFor(OLD)).toBe(CLOSE.outdated);
    expect(await codeFor(NEWER)).toBe(CLOSE.tryAgain);
  });

  it('古い画面は、新しい画面が出てから、開き直すように案内する。書いた分は手元に残す', async () => {
    const store = new MemoryStore();
    await store.add(documentOf('オフラインで書いた'));
    let visits = 0;
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    server.on('connection', (socket: Socket) => {
      visits++;
      socket.once('message', () => socket.close(CLOSE.outdated));
    });
    await once(server, 'listening');
    const { port } = server.address() as { port: number };
    const writer = open(store, `ws://127.0.0.1:${port}`);
    writer.isReplaced = false;
    await until(() => visits === 2, 'つなぎ直す');
    expect(writer.status.state).toBe('offline');
    writer.isReplaced = true;
    await writer.reaches('outdated');
    await writer.connection.done;
    expect(store.items.size).toBe(1);
    server.close();
  });
});
