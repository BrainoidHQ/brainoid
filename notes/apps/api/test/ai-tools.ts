import { setTimeout as sleep } from 'node:timers/promises';
import { $isReferenceNode, $lines } from '@brainoid/document';
import {
  type Model,
  ModelError,
  type ModelEvent,
  type StartOptions,
  type Turn,
} from '../src/ai/model.ts';
import { NoteParticipant } from '../src/ai/participant.ts';
import { NO_USAGE } from '../src/ai/pricing.ts';
import { database } from './setup.ts';

/** 1回分の台本。文字は届く文章、数字は待つミリ秒、関数はその場ですること。 */
type Step =
  | string
  | number
  | (() => unknown)
  | { tool: string; input: Record<string, unknown> }
  /** Webを検索して、このURLが見つかったことにする。 */
  | { found: string[] }
  /** 記事を丸ごと読んだことにする。nullなら、読めなかったことにする。 */
  | { read: string | null; tokens?: number }
  /** ここまでの文章のもとにしたノート。 */
  | { cited: string; title?: string }
  | { end: 'refused' | 'too_long' | 'paused' }
  | { fail: 'busy' | 'unavailable' };

export interface ScriptedModel extends Model {
  readonly prompts: string[];
  readonly turns: Turn[];
  readonly started: StartOptions[];
}

/** 台本どおりに答えるAI。回ごとに、1つの配列を渡す。 */
export function scripted(...script: Step[][]): ScriptedModel {
  const prompts: string[] = [];
  const turns: Turn[] = [];
  const started: StartOptions[] = [];
  let index = 0;
  return {
    name: 'scripted',
    price: { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10, search: 10_000 },
    prompts,
    turns,
    started,
    canReadArticles: true,
    start(options) {
      started.push(options);
      prompts.push(options.prompt);
      return {
        async *next(turn): AsyncGenerator<ModelEvent> {
          turns.push(turn);
          const steps = script[index++] ?? [];
          const usage = { ...NO_USAGE, input: 1_000 };
          const calls: { id: string; name: string; input: Record<string, unknown> }[] = [];
          let reason: Extract<ModelEvent, { type: 'end' }>['reason'] = 'done';
          let searches = 0;
          yield { type: 'usage', usage };
          for (const step of steps) {
            turn.signal.throwIfAborted();
            if (typeof step === 'string') yield { type: 'text', text: step };
            else if (typeof step === 'number')
              await sleep(step, undefined, { signal: turn.signal });
            else if (typeof step === 'function') await step();
            else if ('tool' in step) {
              calls.push({ id: `call-${calls.length}`, name: step.tool, input: step.input });
              reason = 'tools';
            } else if ('found' in step) {
              searches++;
              yield { type: 'found', urls: step.found, tokens: 1_000 };
            } else if ('read' in step) {
              yield { type: 'read', url: step.read, tokens: step.tokens ?? 1_000 };
            } else if ('cited' in step) {
              yield { type: 'cited', url: step.cited, title: step.title ?? null };
            } else if ('end' in step) reason = step.end;
            else throw new ModelError(step.fail, new Error('台本の失敗'));
          }
          yield { type: 'usage', usage: { ...usage, output: 200, searches } };
          yield { type: 'end', reason, calls };
        },
      };
    },
  };
}

/** 本文の中の、すべての参照と、その印。 */
export async function marksIn(note: { id: string }): Promise<{ id: string; text: string }[]> {
  const run = { id: crypto.randomUUID(), noteId: note.id, agent: null };
  const { writer } = await NoteParticipant.join(database.db, run);
  const marks = writer.look(() =>
    $lines()
      .flatMap((line) => line.getChildren().filter($isReferenceNode))
      .map((node) => ({ id: node.getRefId(), text: node.getTextContent() })),
  );
  writer.dispose();
  return marks;
}
