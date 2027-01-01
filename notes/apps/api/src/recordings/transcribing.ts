import { setTimeout as sleep } from 'node:timers/promises';
import { GoogleAuth } from 'google-auth-library';
import { z } from 'zod';
import { ModelError } from '../ai/model.ts';
import type { Transcriber } from './listening.ts';
import type { Word } from './voices.ts';

/**
 * Google Cloudの、文字起こしのモデル。このやりとりは、このファイルの中だけに書く。
 * https://ai.google.dev/gemini-api/docs/transcription
 */

/** 100万トークンあたりのドル。つまり、1トークンあたりの、100万分の1ドル。 */
const PRICE = { input: 2, output: 12 };
/** 使った量が届かなかったときの、1秒あたりの多めの見積もり。 */
const COST_PER_SECOND = 90;
/** 混んでいるときに、もう一度頼むまで待つ時間。 */
const RETRY_MS = [3_000, 15_000];

const offset = z
  .string()
  .regex(/^\d+(?:\.\d+)?s$/)
  .transform((value) => Number.parseFloat(value));
const responseSchema = z.object({
  candidates: z
    .array(
      z.object({
        finishReason: z.string().optional(),
        content: z
          .object({
            parts: z
              .array(
                z.object({
                  audioTranscription: z
                    .object({
                      speakerLabel: z.string().default(''),
                      words: z
                        .array(
                          z.object({ word: z.string(), startOffset: offset, endOffset: offset }),
                        )
                        .default([]),
                    })
                    .optional(),
                }),
              )
              .default([]),
          })
          .optional(),
      }),
    )
    .default([]),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().default(0),
      candidatesTokenCount: z.number().default(0),
    })
    .optional(),
});

interface TranscriberOptions {
  model: string;
  location: string;
  /** 空なら、動いている場所のプロジェクトを使う。 */
  projectId: string;
  /** 試験で差し替える。 */
  auth?: Pick<GoogleAuth, 'request' | 'getProjectId'>;
  retryMs?: readonly number[];
}

export function createTranscriber({
  model,
  location,
  projectId,
  auth = new GoogleAuth({ scopes: 'https://www.googleapis.com/auth/cloud-platform' }),
  retryMs = RETRY_MS,
}: TranscriberOptions): Transcriber {
  const host =
    location === 'global' ? 'aiplatform.googleapis.com' : `${location}-aiplatform.googleapis.com`;
  return {
    async transcribe(audio, { seconds, signal }) {
      const project = projectId || (await auth.getProjectId());
      const url = `https://${host}/v1/projects/${project}/locations/${location}/publishers/google/models/${model}:generateContent`;
      const data = {
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: { mimeType: 'audio/ogg', data: Buffer.from(audio).toString('base64') },
              },
            ],
          },
        ],
        // 言語は決めない。会議では、日本語に英語が混ざる。
        generationConfig: { audioTranscriptionConfig: { diarization: true, wordTimestamp: true } },
      };
      const answer = await ask(auth, url, data, retryMs, signal);
      const { candidates, usageMetadata: usage } = responseSchema.parse(answer);
      const [candidate] = candidates;
      if (candidate?.finishReason && candidate.finishReason !== 'STOP') {
        throw new ModelError('too_long', new Error(candidate.finishReason));
      }
      const words = (candidate?.content?.parts ?? []).flatMap(({ audioTranscription: heard }) =>
        (heard?.words ?? []).map(
          ({ word, startOffset, endOffset }): Word => ({
            from: startOffset,
            to: Math.max(startOffset, endOffset),
            speaker: heard?.speakerLabel ?? '',
            text: word,
          }),
        ),
      );
      const cost = usage
        ? usage.promptTokenCount * PRICE.input + usage.candidatesTokenCount * PRICE.output
        : seconds * COST_PER_SECOND;
      return { words: words.toSorted((a, b) => a.from - b.from), cost: Math.ceil(cost) };
    },
  };
}

async function ask(
  auth: Pick<GoogleAuth, 'request'>,
  url: string,
  data: object,
  retryMs: readonly number[],
  signal: AbortSignal,
): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await auth.request({ url, method: 'POST', data, signal, retry: false });
      return response.data;
    } catch (error) {
      if (signal.aborted) throw error;
      const status = statusOf(error);
      const isBusy = status === 429 || status === 503;
      const wait = retryMs[attempt];
      if (!isBusy || wait === undefined) {
        // 応答には、送った音声が入っていることがある。ログに残すのは、番号だけにする。
        const cause = new Error(`文字起こしの応答：${status ?? 'なし'}`);
        throw new ModelError(isBusy ? 'busy' : 'unavailable', cause);
      }
      await sleep(wait, undefined, { signal });
    }
  }
}

function statusOf(error: unknown): number | null {
  const { response, status } = error as { response?: { status?: unknown }; status?: unknown };
  const found = response?.status ?? status;
  return typeof found === 'number' ? found : null;
}
