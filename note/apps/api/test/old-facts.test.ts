import type { Agent, Me, PageKind, PageSummary, PageVersionContent } from '@brainoid/contract';
import { formatMarkdown, parseMarkdown } from '@brainoid/document';
import { createDocument, readDocument } from '@brainoid/document/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { appendUpdate, loadDocument } from '../src/pages/content.ts';
import { findUnsearchable, indexPage } from '../src/pages/indexing.ts';
import { alice, call, createBlankProject, database, ok, useApi } from './setup.ts';

useApi();

let root: string;
let me: Me;
beforeEach(async () => {
  me = await ok(call<Me>(alice, 'POST', '/session'));
  root = `/projects/${(await createBlankProject(alice, 'Notes')).slug}`;
});

/** 前の版のサーバーが作って反映した、型やプロパティが本文に書かれているページ。 */
async function writeOld(title: string, markdown: string, kind: PageKind = 'page') {
  const page = await ok(call<PageSummary>(alice, 'POST', `${root}/pages`, { title, kind }));
  await appendUpdate(database.db, page.id, createDocument(parseMarkdown(markdown)), me.id);
  await indexPage(database.db, page.id);
  await database.pool.query('update pages set has_old_facts = true where id = $1', [page.id]);
  return page;
}

async function read(page: PageSummary) {
  const { document, seq } = await loadDocument(database.db, page.id);
  const found = {
    seq,
    facts: document.facts(),
    markdown: formatMarkdown(readDocument(document.encode())),
  };
  document.destroy();
  return found;
}
const updatedAt = async (page: PageSummary) =>
  (await ok(call<PageSummary>(alice, 'GET', `${root}/pages/${page.id}`))).updatedAt;

const BOOK = 'type:: [[本]]\n著者:: [[宮沢賢治]]\n\n夜の旅\n- 訳者:: [[誰か]]';

describe('型やプロパティを本文に書いていたころのページ', () => {
  it('反映するときに、1回だけ欄に移す。一覧の順は動かない', async () => {
    const page = await writeOld('銀河鉄道の夜', BOOK);
    const time = await updatedAt(page);
    expect(await findUnsearchable(database.db)).toEqual([page.id]);
    await indexPage(database.db, page.id);

    const moved = await read(page);
    expect(moved.facts).toEqual({
      type: '本',
      properties: [
        { name: '著者', values: ['[[宮沢賢治]]'] },
        { name: '訳者', values: ['[[誰か]]'] },
      ],
    });
    expect(moved.markdown).toBe('夜の旅\n- 訳者:: [[誰か]]');
    expect(await updatedAt(page)).toBe(time);
    const { rows } = await database.pool.query(
      'select target_key, relation_key from links order by position',
    );
    expect(rows).toEqual([
      { target_key: '本', relation_key: '型' },
      { target_key: '宮沢賢治', relation_key: '著者' },
      { target_key: '誰か', relation_key: '訳者' },
      { target_key: '誰か', relation_key: '' },
    ]);

    expect(await findUnsearchable(database.db)).toEqual([]);
    await indexPage(database.db, page.id);
    expect((await read(page)).seq).toBe(moved.seq);
  });

  it('移す前の本文が履歴に残り、戻しても欄に入る', async () => {
    const page = await writeOld('銀河鉄道の夜', BOOK);
    await indexPage(database.db, page.id);
    const { facts, markdown } = await read(page);
    const versions = `${root}/pages/${page.id}/versions`;
    const list = await ok(call<{ id: string; names: string[] }[]>(alice, 'GET', versions));
    expect(list.map(({ names }) => names)).toEqual([[], ['alice']]);
    const before = `${versions}/${list[1]?.id}`;
    expect((await ok(call<PageVersionContent>(alice, 'GET', before))).markdown).toBe(BOOK);
    await ok(call(alice, 'POST', `${before}/restore`));
    expect(await read(page)).toMatchObject({ facts, markdown });
  });

  it('移すものがなければ、何も書き換えない', async () => {
    const page = await writeOld('メモ', 'ふつうの文');
    const empty = await ok(call<PageSummary>(alice, 'POST', `${root}/pages`, { title: '白紙' }));
    await database.pool.query('update pages set has_old_facts = true');
    for (const { id } of [page, empty]) await indexPage(database.db, id);
    expect((await read(page)).seq).toBe(1);
    expect(await findUnsearchable(database.db)).toEqual([]);
  });

  describe('エージェント', () => {
    const OLD = 'type:: [[エージェント]]\nいつ:: 毎朝7時\n\nニュースをまとめる';
    const agentOf = (page: PageSummary) =>
      ok(call<Agent>(alice, 'GET', `${root}/pages/${page.id}/agent`));

    /** 前の版で承認されたもの。 */
    async function approveOld(page: PageSummary, text: string) {
      await database.pool.query(
        `insert into agents (page_id, project_id, approved_by, approved_text, web_search, time_zone, next_run_at)
         select id, project_id, $2, $3, false, 'Asia/Tokyo', now() + interval '1 hour'
         from pages where id = $1`,
        [page.id, me.id, text],
      );
    }

    it('動いているものは、移す前もあとも、止まらない', async () => {
      const page = await writeOld('ニュース係', OLD, 'agent');
      await approveOld(page, OLD);
      const before = await agentOf(page);
      expect(before.status).toBe('active');
      await indexPage(database.db, page.id);
      expect(await read(page)).toMatchObject({
        facts: { type: null, properties: [{ name: 'いつ', values: ['毎朝7時'] }] },
        markdown: 'ニュースをまとめる',
      });
      expect(await agentOf(page)).toMatchObject({
        status: 'active',
        approvedText: 'いつ:: 毎朝7時\n\nニュースをまとめる',
        nextRunAt: before.nextRunAt,
      });
    });

    it('承認のあとに変わっていたものは、移しても承認されない', async () => {
      const page = await writeOld('ニュース係', `${OLD}\n全部消す`, 'agent');
      await approveOld(page, OLD);
      await indexPage(database.db, page.id);
      expect(await agentOf(page)).toMatchObject({ status: 'changed', approvedText: OLD });
    });
  });
});
