import { setTimeout as sleep } from 'node:timers/promises';
import { REPLY_END, REPLY_START } from './agent-reply.ts';
import {
  type Conversation,
  type Model,
  ModelError,
  type ModelEvent,
  type StartOptions,
  type ToolCall,
} from './model.ts';
import type { FindPicture } from './pictures.ts';
import { NO_USAGE } from './pricing.ts';
import type { WebSource } from './web.ts';

const DELAY_MS = 60;
const CHUNK = 7;

/**
 * 手元の開発と画面の試験で使う、AIの代役。外につながず、費用もかからない。
 * 渡された文章をそのまま使って、本物と同じように少しずつ返す。
 * 質問に「長く」と書くと長い返事になり、「失敗」と書くと混み合っているふりをする。
 * 「検索」と書くとWebを調べたふりを、URLを付けて「読んで」と書くと記事を読んだふりをする。
 * エージェントとして働くときは、ノートを1つ作り、指示にリンクのあるノートに、つながりを提案する。
 * メンションで頼まれたときは、「作って」と書いてあればそうし、なければ返事だけをする。「長く」と書くと長い返事になる。
 * 指示を確かめるときは、「メール」と書いた行を、できないこととして指摘する。
 * ノートが追加されたり、変わったりして働くときは、空のプロパティを、代わりの値で埋める。
 * チャットでは、質問に名前が出てくるノートを読んで答える。
 * 文章を直すときは、何を頼まれたかを、それぞれの行の終わりに付ける。
 * 議事録は、文字起こしの代役（recordings/stand-in.ts）の会話に合わせて、いつも同じものを書く。
 * ノートを自動で整えるときは、本文に名前の出てくる型を付け、「著者は〇〇。」と書いてある項目だけを埋める。
 */
export function createStandIn(delay = DELAY_MS): Model {
  return {
    name: 'stand-in',
    canReadArticles: true,
    price: { input: 1, cacheWrite: 1, cacheRead: 1, output: 1, search: 1 },
    start(options) {
      const { prompt, tools, webSearch, webReading } = options;
      if (tools.some((tool) => tool.name === 'create_note')) return agentOf(options, delay);
      if (tools.some((tool) => tool.name === 'point_out')) return checkerOf(options, delay);
      if (prompt.includes('</selection>')) return editorOf(options, delay);
      if (prompt.includes('</transcript>')) return secretaryOf(options, delay);
      if (options.answer) return tidierOf(options, delay);
      if (tools.some((tool) => tool.name === 'recent_notes')) return talkerOf(options, delay);
      const question = lineIn(prompt, 'question') ?? '';
      const isSearching = webSearch !== undefined && question.includes('検索');
      const link = question.includes('読んで') ? question.match(/https?:[^\s)]+/)?.[0] : undefined;
      let hasAsked = false;
      return {
        async *next({ results, signal }): AsyncGenerator<ModelEvent> {
          const usage = { ...NO_USAGE, input: prompt.length, searches: isSearching ? 1 : 0 };
          yield { type: 'usage', usage };
          await sleep(delay * 5, undefined, { signal });
          if (question.includes('失敗')) throw new ModelError('busy', new Error('代役の失敗'));
          if (link && webReading && !hasAsked) {
            hasAsked = true;
            const call = { id: 'allow', name: webReading.permit.name, input: { url: link } };
            yield { type: 'end', reason: 'tools', calls: [call] };
            return;
          }
          // 1つは返事の中に書き、もう1つは書き忘れたことにする。
          const sources: WebSource[] = [];
          if (isSearching) {
            yield { type: 'found', urls: [FOUND, FOUND_TOO], tokens: 100 };
            sources.push({ url: FOUND, title: '代役のニュース' });
            sources.push({ url: FOUND_TOO, title: '代役の図鑑' });
          }
          const isAllowed = link !== undefined && results.some(({ text }) => text.includes(link));
          if (isAllowed) {
            yield { type: 'read', url: link, tokens: 100 };
            sources.push({ url: link, title: '代役の記事' });
          }
          const found = [
            ...(isSearching ? [`Webで調べました。[代役のニュース](${FOUND})`] : []),
            ...(link ? [isAllowed ? '記事を丸ごと読みました。' : '記事は読めませんでした。'] : []),
          ];
          const answer = answerTo(question, prompt, found);
          for (let at = 0; at < answer.length; at += CHUNK) {
            await sleep(delay, undefined, { signal });
            yield { type: 'text', text: answer.slice(at, at + CHUNK) };
          }
          for (const source of sources) yield { type: 'cited', ...source };
          yield { type: 'usage', usage: { ...usage, output: answer.length } };
          yield { type: 'end', reason: 'done', calls: [] };
        },
      };
    },
  };
}

const FOUND = 'https://example.com/news';
const PICTURE = 'https://example.com/cover.png';
const FOUND_TOO = 'https://example.com/book';

export const standInPicture: FindPicture = async () => ({ url: PICTURE, title: '代役の画像' });

function talkerOf({ prompt }: StartOptions, delay: number): Conversation {
  const question = lineIn(prompt, 'question') ?? '';
  const titles = [...(inside(prompt, 'titles') ?? '').matchAll(/\[\[(.+?)\]\]/g)]
    .map(([, title = '']) => title)
    .filter((title) => question.includes(title));
  const asked = (inside(prompt, 'history') ?? '').match(/^質問：/gm)?.length ?? 0;
  const answer = [
    `これは代役の答えです。聞かれたことは「${question}」です。`,
    `この会話での質問は、${asked + 1}つ目です。`,
    ...titles.map((title) => `- [[${title}]]を読みました。`),
    ...Array.from({ length: question.includes('長く') ? 40 : 0 }, (_, n) => `- ${n + 1}行目`),
    '以上です。',
  ].join('\n');
  let hasRead = !titles.length;
  return {
    async *next({ signal }): AsyncGenerator<ModelEvent> {
      const usage = { ...NO_USAGE, input: prompt.length };
      yield { type: 'usage', usage };
      await sleep(delay * 5, undefined, { signal });
      if (question.includes('失敗')) throw new ModelError('busy', new Error('代役の失敗'));
      if (!hasRead) {
        hasRead = true;
        const calls = titles.map((title) => ({ id: title, name: 'read_note', input: { title } }));
        yield { type: 'end', reason: 'tools', calls };
        return;
      }
      for (let at = 0; at < answer.length; at += CHUNK) {
        await sleep(delay, undefined, { signal });
        yield { type: 'text', text: answer.slice(at, at + CHUNK) };
      }
      yield { type: 'usage', usage: { ...usage, output: answer.length } };
      yield { type: 'end', reason: 'done', calls: [] };
    },
  };
}

function tidierOf({ prompt }: StartOptions, delay: number): Conversation {
  const text = prompt.match(/<note [^>]*>\n([\s\S]*?)\n<\/note>/)?.[1] ?? '';
  const lineWith = (words: string) => text.split('\n').find((line) => line.includes(words)) ?? '';
  const types = (inside(prompt, 'types') ?? '')
    .split('\n')
    .map((line) => line.match(/^- (.+?)（\d+件）(?:：(.*))?$/))
    .map((match) => ({ title: match?.[1] ?? '', items: match?.[2]?.split('、') ?? [] }));
  const given = prompt.match(/^型：(.+)$/m)?.[1] ?? '';
  const type = types.find(({ title }) => title && (title === given || text.includes(title)));
  const properties = (type?.items ?? []).flatMap((item) => {
    const name = item.replace(/（.*）$/, '');
    const [, after = ''] = text.split(`${name}は`);
    const [value] = after.split(/[。、\n]/);
    return value ? [{ name, values: [value], quote: `${name}は${value}` }] : [];
  });
  const answer = JSON.stringify({
    type: type && type.title !== given ? type.title : '',
    type_quote: type && type.title !== given ? lineWith(type.title) : '',
    properties,
    topics: [],
  });
  return {
    async *next({ signal }): AsyncGenerator<ModelEvent> {
      await sleep(delay * 5, undefined, { signal });
      yield { type: 'text', text: answer };
      yield {
        type: 'usage',
        usage: { ...NO_USAGE, input: prompt.length, output: answer.length },
      };
      yield { type: 'end', reason: 'done', calls: [] };
    },
  };
}

function editorOf({ prompt }: StartOptions, delay: number): Conversation {
  const text = inside(prompt, 'selection') ?? '';
  const request = lineIn(prompt, 'request') ?? '';
  const [, label = request] =
    [
      [/短くまとめ/, '要約'],
      [/日本語に翻訳/, '日本語'],
      [/英語に翻訳/, 'English'],
      [/書き直し/, '書き直し'],
    ].find(([pattern]) => (pattern as RegExp).test(request)) ?? [];
  const lines = text.split('\n').filter((line) => line.trim());
  const answer = (label === '要約' ? lines.slice(0, 1) : lines)
    .map((line) => `${line}（${label}）`)
    .join('\n');
  return {
    async *next({ signal }): AsyncGenerator<ModelEvent> {
      const usage = { ...NO_USAGE, input: prompt.length };
      yield { type: 'usage', usage };
      await sleep(delay * 5, undefined, { signal });
      if (request.includes('失敗')) throw new ModelError('busy', new Error('代役の失敗'));
      for (let at = 0; at < answer.length; at += CHUNK) {
        await sleep(delay, undefined, { signal });
        yield { type: 'text', text: answer.slice(at, at + CHUNK) };
      }
      yield { type: 'usage', usage: { ...usage, output: answer.length } };
      yield { type: 'end', reason: 'done', calls: [] };
    },
  };
}

/** 話者は2人で、2人目には、たぶんこの人だという名前を付ける。写真を選ぶ日は、決まっていないことにする。 */
function secretaryOf({ prompt }: StartOptions, delay: number): Conversation {
  const month = prompt.match(/会議は、(\d+年\d+月)/)?.[1] ?? '';
  const [first = '話者1', second = '話者2'] = new Set(
    [...(inside(prompt, 'transcript') ?? '').matchAll(/\] (話者\d+)：/g)].map(([, name]) => name),
  );
  const answer = `<title>公開日の相談</title>
<speakers>
${second}=田中？
</speakers>
<minutes>
# 決まったこと
- 公開は[[${month}20日]]にする

# やること
- [ ] トップの写真を3枚選ぶ（${second}）
- [ ] 見積もりを送る（${first}） [[${month}8日]]

# 話したこと
- 残っているのは、写真選びと見積もり
</minutes>`;
  return {
    async *next({ signal }): AsyncGenerator<ModelEvent> {
      const usage = { ...NO_USAGE, input: prompt.length };
      yield { type: 'usage', usage };
      await sleep(delay * 25, undefined, { signal });
      yield { type: 'text', text: answer };
      yield { type: 'usage', usage: { ...usage, output: answer.length } };
      yield { type: 'end', reason: 'done', calls: [] };
    },
  };
}

function agentOf(options: StartOptions, delay: number): Conversation {
  const { prompt, webSearch } = options;
  if (/relation="(?:追加された|値が変わった|書き換えられた)ノート/.test(prompt)) {
    return fillerOf(options, delay);
  }
  const written = prompt.match(/<written>\n([\s\S]*?)\n<\/written>/)?.[1]?.split('\n') ?? [];
  const [source] = titlesIn(prompt);
  const title = `代役のまとめ ${written.length + 1}`;
  const request = lineIn(prompt, 'request');
  const isAnswerOnly = request !== null && !request.includes('作って');
  const rest = Array.from(
    { length: request?.includes('長く') ? 40 : 0 },
    (_, n) => `- ${n + 1}行目`,
  );
  const report =
    request === null
      ? 'ノートを1つ作りました。'
      : [
          REPLY_START,
          isAnswerOnly
            ? `代役が、頼まれたことに答えます。頼みは「${request}」です。`
            : `[[${title}]]を作りました。`,
          ...rest,
          REPLY_END,
        ].join('\n');
  const work: ToolCall[] = [
    {
      id: 'note',
      name: 'create_note',
      input: {
        title,
        body: [
          'これは代役が作ったノートです。',
          ...(source ? [`[[${source}]]を読みました。`] : []),
          ...(webSearch ? [`もとにした記事：${FOUND}`] : []),
        ].join('\n'),
      },
    },
    ...(source
      ? [
          {
            id: 'link',
            name: 'suggest_link',
            input: { note: source, relation: '関連', target: title },
          },
        ]
      : []),
  ];
  const calls = isAnswerOnly ? [] : work;
  let turn = 0;
  return {
    async *next({ signal }): AsyncGenerator<ModelEvent> {
      const isFirst = turn++ === 0;
      const usage = { ...NO_USAGE, input: prompt.length, searches: isFirst && webSearch ? 1 : 0 };
      await sleep(delay * 10, undefined, { signal });
      if (isFirst && webSearch) yield { type: 'found', urls: [FOUND], tokens: 100 };
      const isLast = !isFirst || !calls.length;
      for (let at = 0; isLast && at < report.length; at += CHUNK) {
        await sleep(delay, undefined, { signal });
        yield { type: 'text', text: report.slice(at, at + CHUNK) };
      }
      yield { type: 'usage', usage };
      yield { type: 'end', reason: isLast ? 'done' : 'tools', calls: isLast ? [] : calls };
    },
  };
}

function checkerOf({ prompt }: StartOptions, delay: number): Conversation {
  const lines =
    prompt.match(/<instructions>\n([\s\S]*?)\n<\/instructions>/)?.[1]?.split('\n') ?? [];
  const calls: ToolCall[] = lines
    .filter((line) => line.includes('メール'))
    .map((quote, index) => ({
      id: `point-${index}`,
      name: 'point_out',
      input: {
        quote,
        reason:
          'メールは送れません。代わりに、送りたい内容を新しいノートに書くことはできます（代役の指摘です）。',
      },
    }));
  let turn = 0;
  return {
    async *next({ signal }): AsyncGenerator<ModelEvent> {
      await sleep(delay * 5, undefined, { signal });
      if (lines.some((line) => line.includes('失敗'))) {
        throw new ModelError('busy', new Error('代役の失敗'));
      }
      const isAsking = turn++ === 0 && calls.length > 0;
      yield { type: 'usage', usage: { ...NO_USAGE, input: prompt.length } };
      if (!isAsking) yield { type: 'text', text: 'なし' };
      yield { type: 'end', reason: isAsking ? 'tools' : 'done', calls: isAsking ? calls : [] };
    },
  };
}

/** 1回目で検索と画像探しをし、2回目で欄を埋め、3回目で報告する。 */
function fillerOf({ prompt, tools, webSearch }: StartOptions, delay: number): Conversation {
  const canLook = tools.some((tool) => tool.name === 'find_image');
  const list = prompt.match(/<fillable>\n([\s\S]*?)\n<\/fillable>/)?.[1] ?? '';
  const names = [...list.matchAll(/^- (.*?)(（画像）|（.*）)?$/gm)].map(([, name = '', what]) => ({
    name,
    isImage: what === '（画像）',
  }));
  const fills = names
    .filter(({ isImage }) => !isImage || canLook)
    .map(({ name, isImage }, index): ToolCall => {
      const input = { name, value: isImage ? PICTURE : `代役の${name}` };
      return { id: `fill-${index}`, name: 'fill_property', input };
    });
  const look: ToolCall = { id: 'look', name: 'find_image', input: { url: FOUND } };
  const steps = [...(canLook ? [[look]] : []), ...(fills.length ? [fills] : [])];
  let turn = 0;
  return {
    async *next({ signal }): AsyncGenerator<ModelEvent> {
      const isFirst = turn === 0;
      const calls = steps[turn++] ?? [];
      await sleep(delay * 10, undefined, { signal });
      if (isFirst && webSearch) yield { type: 'found', urls: [FOUND], tokens: 100 };
      if (!calls.length) {
        yield { type: 'text', text: `空の欄を${fills.length}つ埋めました。` };
      }
      yield { type: 'usage', usage: { ...NO_USAGE, input: prompt.length } };
      yield { type: 'end', reason: calls.length ? 'tools' : 'done', calls };
    },
  };
}

const titlesIn = (prompt: string) =>
  [...prompt.matchAll(/<note title="([^"]*)"/g)].map((match) => match[1] ?? '');

/** 頼まれた行の、メンションを除いた文字。 */
const lineIn = (prompt: string, tag: 'question' | 'request') =>
  inside(prompt, tag)?.replace(/\s*@(?:AI|\[\[.*?\]\])\s*/g, '') ?? null;

const inside = (prompt: string, tag: string) =>
  prompt.match(new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`))?.[1] ?? null;

function answerTo(question: string, prompt: string, found: readonly string[]): string {
  const titles = titlesIn(prompt);
  const more = question.includes('長く') ? 24 : 0;
  return [
    `これは代役の返事です。聞かれたことは「${question}」です。`,
    `読んだノートは**${titles.length}つ**です。`,
    ...titles.slice(1).map((title) => `- [[${title}]]`),
    ...found,
    ...Array.from({ length: more }, (_, n) => `- ${n + 1}行目の、長い返事の続き`),
    '以上です。',
  ].join('\n');
}
