import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createListener, type Transcriber } from '@brainoid/notes-core';
import { createTranscriber } from '@brainoid/notes-worker';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inputOf, splitSeconds } from '../../core/src/recordings/listening.ts';

describe('録音を分ける', () => {
  it('29分までなら、分けない', () => {
    expect(splitSeconds(29 * 60)).toEqual([{ from: 0, to: 29 * 60 }]);
  });

  it.each([30 * 60, 90 * 60, 4 * 3600])('%d秒を、90秒ずつ重ねて、すきまなく分ける', (total) => {
    const parts = splitSeconds(total);
    expect(parts[0]?.from).toBe(0);
    expect(parts.at(-1)?.to).toBeCloseTo(total);
    for (const [index, { from, to }] of parts.entries()) {
      expect(to - from).toBeLessThanOrEqual(29 * 60 + 0.001);
      const next = parts[index + 1];
      if (next) expect(to - next.from).toBeCloseTo(90);
    }
  });
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
// CIには入っている。手元になければ、この部分だけを飛ばす。
describe.skipIf(!hasFfmpeg && !process.env.CI)('録音を読む', () => {
  let folder: string;
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'listening-'));
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  const sound = (name: string, seconds: number, ...args: string[]) => {
    const path = join(folder, name);
    const source = `sine=frequency=300:duration=${seconds}`;
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', source, ...args, path]);
    return { path, headers: {} };
  };
  const calls: { size: number; seconds: number }[] = [];
  const transcriber: Transcriber = {
    async transcribe(audio, { seconds }) {
      calls.push({ size: audio.length, seconds });
      // Oggの始まりの文字。切り出しても、1つのファイルとして読める。
      expect(Buffer.from(audio.subarray(0, 4)).toString()).toBe('OggS');
      // 始まりと終わりの近くで、1回ずつ話す。
      const at = [1, seconds - 2];
      return {
        words: at.map((from) => ({ from, to: from + 1, speaker: 'a', text: 'はい' })),
        cost: 7,
      };
    },
  };
  // 長い音声を作ると時間がかかるので、本番より短く分ける。
  const listener = createListener(transcriber, 150);
  const listen = async (source: { path: string; headers: object }, seconds: number) => {
    calls.length = 0;
    let spent = 0;
    const heard = await listener.listen(source as never, {
      seconds,
      signal: new AbortController().signal,
      onSpent: (cost) => {
        spent += cost;
      },
    });
    return { ...heard, spent };
  };

  it('会議アプリが残す形（動画の入れ物）から、声だけを読む', async () => {
    const video = ['-f', 'lavfi', '-i', 'color=size=64x64:rate=5:duration=3', '-shortest'];
    const heard = await listen(sound('meeting.mp4', 3, ...video), 3);
    expect(heard.seconds).toBeCloseTo(3, 0);
    expect(heard.words[0]).toEqual({ from: 1, to: 2, speaker: '1', text: 'はい' });
    expect(heard.spent).toBe(7);
  });

  // ffmpegが200秒分の音を直す。ほかのテストと並んで動くと、ふだんの5秒では足りないことがある。
  it('長ければ分けて読み、時刻を録音の始まりから数える', { timeout: 30_000 }, async () => {
    const heard = await listen(sound('long.mp3', 200), 200);
    expect(calls.map(({ seconds }) => Math.round(seconds))).toEqual([145, 145]);
    expect(heard.spent).toBe(14);
    // 重なりの中の言葉は、切れ目から遠いほうだけを使う。
    expect(heard.words.map(({ from }) => Math.round(from))).toEqual([1, 198]);
    // 29分でも、文字に直して送ったときに、1回で送れる20MBに収まる。
    const perSecond = Math.max(...calls.map(({ size, seconds }) => size / seconds));
    expect(perSecond * 29 * 60).toBeLessThan(14 * 1024 * 1024);
  });

  it('伝えられた長さより長ければ、測った長さを添えて断る', async () => {
    await expect(listen(sound('longer.wav', 60), 20)).rejects.toMatchObject({
      problem: 'longer',
      seconds: expect.closeTo(60, 0),
    });
    expect(calls).toEqual([]);
  });

  it('音声でないものと、ほかのファイルを読ませようとするものは、読まない', async () => {
    const { path } = sound('secret.wav', 1);
    const write = (name: string, text: string) => {
      writeFileSync(join(folder, name), text);
      return { path: join(folder, name), headers: {} };
    };
    for (const source of [
      write('text.mp3', 'これは音声ではありません'),
      write('list.m3u8', `#EXTM3U\n#EXTINF:1,\nfile://${path}\n#EXT-X-ENDLIST\n`),
      write('list.txt', `ffconcat version 1.0\nfile '${path}'\n`),
    ]) {
      await expect(listen(source, 10)).rejects.toMatchObject({ problem: 'unreadable' });
    }
  });
});

describe('置き場から読む', () => {
  it('相手の証明書を確かめてから、置き場を読む鍵を送る', () => {
    const args = inputOf({
      path: 'https://storage.googleapis.com/bucket/key',
      headers: { Authorization: 'Bearer token' },
    });
    const value = (name: string) => args[args.indexOf(name) + 1];
    expect(value('-tls_verify')).toBe('1');
    expect(value('-ca_file')).toMatch(/^\//);
    expect(value('-protocol_whitelist')).toBe('https,tls,tcp');
    expect(value('-headers')).toBe('Authorization: Bearer token\r\n');
    expect(args.at(-1)).toBe('https://storage.googleapis.com/bucket/key');
  });
});

describe('文字起こしのモデルに頼む', () => {
  const answer = {
    candidates: [
      {
        finishReason: 'STOP',
        content: {
          parts: [
            {
              audioTranscription: {
                speakerLabel: 'spk_1',
                words: [
                  { word: 'では', startOffset: '0.100s', endOffset: '0.400s' },
                  { word: '始めます', startOffset: '1s', endOffset: '1.500s' },
                ],
              },
            },
          ],
        },
      },
    ],
    usageMetadata: { promptTokenCount: 1_000, candidatesTokenCount: 50 },
  };
  const requests: { url: string; data: Record<string, unknown> }[] = [];
  const transcriber = (...answers: (object | number)[]) => {
    requests.length = 0;
    return createTranscriber({
      model: 'gemini-3.5-transcribe',
      location: 'global',
      projectId: '',
      retryMs: [0, 0],
      auth: {
        getProjectId: async () => 'my-project',
        request: async (request: never) => {
          requests.push(request);
          const next = answers.shift() ?? 500;
          if (typeof next !== 'number') return { data: next } as never;
          throw Object.assign(new Error('断られた'), { response: { status: next } });
        },
      } as never,
    });
  };
  const options = { seconds: 10, signal: new AbortController().signal };

  it('話者と時刻の付いた言葉を読み、使った量から費用を出す', async () => {
    const heard = await transcriber(answer).transcribe(new Uint8Array([1, 2]), options);
    expect(heard).toEqual({
      cost: 2_600,
      words: [
        { from: 0.1, to: 0.4, speaker: 'spk_1', text: 'では' },
        { from: 1, to: 1.5, speaker: 'spk_1', text: '始めます' },
      ],
    });
    expect(requests[0]?.url).toBe(
      'https://aiplatform.googleapis.com/v1/projects/my-project/locations/global/publishers/google/models/gemini-3.5-transcribe:generateContent',
    );
    expect(requests[0]?.data).toMatchObject({
      contents: [{ parts: [{ inlineData: { mimeType: 'audio/ogg', data: 'AQI=' } }] }],
      generationConfig: { audioTranscriptionConfig: { diarization: true, wordTimestamp: true } },
    });
  });

  it('混んでいれば待って頼み直し、それでもだめなら、そう伝える', async () => {
    const heard = await transcriber(429, 503, answer).transcribe(new Uint8Array(), options);
    expect(heard.words).toHaveLength(2);
    await expect(
      transcriber(429, 429, 429).transcribe(new Uint8Array(), options),
    ).rejects.toMatchObject({ problem: 'busy' });
    await expect(transcriber(403).transcribe(new Uint8Array(), options)).rejects.toMatchObject({
      problem: 'unavailable',
    });
    expect(requests).toHaveLength(1);
  });

  it('途中で切れた文字起こしは、使わない', async () => {
    const cut = {
      ...answer,
      candidates: [{ ...answer.candidates[0], finishReason: 'MAX_TOKENS' }],
    };
    await expect(transcriber(cut).transcribe(new Uint8Array(), options)).rejects.toMatchObject({
      problem: 'too_long',
    });
  });
});
