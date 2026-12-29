import { setTimeout as sleep } from 'node:timers/promises';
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

const DELAY_MS = 60;
const CHUNK = 7;

/**
 * 手元の開発と画面の試験で使う、AIの代役。外につながず、費用もかからない。
 * 渡された文章をそのまま使って、本物と同じように少しずつ返す。
 * 質問に「長く」と書くと長い返事になり、「失敗」と書くと混み合っているふりをする。
 * 「検索」と書くと、Webを調べたふりをする。
 * エージェントとして働くときは、ページを1つ作り、指示にリンクのあるページに、つながりを提案する。
 * メンションで頼まれたときは、「作って」と書いてあればそうし、なければ返事だけをする。
 * 指示を確かめるときは、「メール」と書いた行を、できないこととして指摘する。
 * ページが追加されて働くときは、空のプロパティを、代わりの値で埋める。
 */
export function createStandIn(delay = DELAY_MS): Model {
  return {
    name: 'stand-in',
    price: { input: 1, cacheWrite: 1, cacheRead: 1, output: 1, search: 1 },
    start(options) {
      const { prompt, tools, webSearch } = options;
      if (tools.some((tool) => tool.name === 'create_page')) return agentOf(options, delay);
      if (tools.some((tool) => tool.name === 'point_out')) return checkerOf(options, delay);
      const question = lineIn(prompt, 'question') ?? '';
      const isSearching = webSearch !== undefined && question.includes('検索');
      return {
        async *next({ signal }): AsyncGenerator<ModelEvent> {
          const usage = { ...NO_USAGE, input: prompt.length, searches: isSearching ? 1 : 0 };
          yield { type: 'usage', usage };
          await sleep(delay * 5, undefined, { signal });
          if (question.includes('失敗')) throw new ModelError('busy', new Error('代役の失敗'));
          if (isSearching) yield { type: 'found', urls: [FOUND, FOUND_TOO], tokens: 100 };
          const answer = answerTo(question, prompt, isSearching);
          for (let at = 0; at < answer.length; at += CHUNK) {
            await sleep(delay, undefined, { signal });
            yield { type: 'text', text: answer.slice(at, at + CHUNK) };
          }
          // 1つは返事の中に書き、もう1つは書き忘れたことにする。
          if (isSearching) {
            yield { type: 'cited', url: FOUND, title: '代役のニュース' };
            yield { type: 'cited', url: FOUND_TOO, title: '代役の図鑑' };
          }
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

function agentOf(options: StartOptions, delay: number): Conversation {
  const { prompt, webSearch } = options;
  if (prompt.includes('relation="追加されたページ')) return fillerOf(options, delay);
  const written = prompt.match(/<written>\n([\s\S]*?)\n<\/written>/)?.[1]?.split('\n') ?? [];
  const [source] = titlesIn(prompt);
  const title = `代役のまとめ ${written.length + 1}`;
  const request = lineIn(prompt, 'request');
  const isAnswerOnly = request !== null && !request.includes('作って');
  const report = isAnswerOnly
    ? `代役が、頼まれたことに答えます。頼みは「${request}」です。`
    : request === null
      ? 'ページを1つ作りました。'
      : `[[${title}]]を作りました。`;
  const work: ToolCall[] = [
    {
      id: 'page',
      name: 'create_page',
      input: {
        title,
        body: [
          'これは代役が作ったページです。',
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
            input: { page: source, relation: '関連', target: title },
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
      if (isLast) yield { type: 'text', text: report };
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
          'メールは送れません。代わりに、送りたい内容を新しいページに書くことはできます（代役の指摘です）。',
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
  [...prompt.matchAll(/<page title="([^"]*)"/g)].map((match) => match[1] ?? '');

/** 頼まれた行の、メンションを除いた文字。 */
const lineIn = (prompt: string, tag: 'question' | 'request') =>
  prompt
    .match(new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`))?.[1]
    ?.replace(/\s*@(?:AI|\[\[.*?\]\])\s*/g, '') ?? null;

function answerTo(question: string, prompt: string, isSearching: boolean): string {
  const titles = titlesIn(prompt);
  const more = question.includes('長く') ? 24 : 0;
  return [
    `これは代役の返事です。聞かれたことは「${question}」です。`,
    `読んだページは**${titles.length}つ**です。`,
    ...titles.slice(1).map((title) => `- [[${title}]]`),
    ...(isSearching ? [`Webで調べました。[代役のニュース](${FOUND})`] : []),
    ...Array.from({ length: more }, (_, n) => `- ${n + 1}行目の、長い返事の続き`),
    '以上です。',
  ].join('\n');
}
