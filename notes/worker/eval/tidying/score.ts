import { noteKey } from '@brainoid/notes-contract';
import { namesIn, type TidySource } from '@brainoid/notes-core';
import { type Tidied, TOPIC_NAME } from '../../../core/src/ai/tidying.ts';
import type { Sample } from './samples.ts';
import { CLASSES, NAMES } from './world.ts';

/** 見本を、本番と同じ形で渡す。 */
export const sourceOf = (sample: Sample): TidySource => ({
  title: sample.title,
  text: sample.text,
  facts: { type: sample.typed ?? null, properties: [] },
  writtenOn: sample.writtenOn ?? '2027-01-05',
  classes: CLASSES,
  ...namesIn(sample, NAMES),
  decided: sample.decided ?? [],
});

export interface Score {
  /** 入れて、正しかったもの。 */
  right: string[];
  /** 入れて、間違っていたもの。 */
  wrong: string[];
  /** 入れてほしかったのに、入らなかったもの。 */
  missed: string[];
}

const includes = (values: readonly string[] | undefined, value: string) =>
  values?.some((one) => noteKey(one) === noteKey(value)) ?? false;

export function scoreOf(sample: Sample, { type, values }: Tidied): Score {
  const score: Score = { right: [], wrong: [], missed: [] };
  if (type) {
    const isRight = type.title === sample.type || type.title === sample.orType;
    score[isRight ? 'right' : 'wrong'].push(`型＝${type.title}`);
  } else if (sample.type) score.missed.push(`型＝${sample.type}`);

  for (const { name, value } of values) {
    const isRight =
      name === TOPIC_NAME
        ? includes(
            sample.topics?.map((topic) => `[[${topic}]]`),
            value,
          )
        : includes(sample.values?.[name], value) || includes(sample.allowed?.[name], value);
    score[isRight ? 'right' : 'wrong'].push(`${name}＝${value}`);
  }
  for (const [name, wanted] of Object.entries(sample.values ?? {})) {
    for (const value of wanted) {
      const isFound = values.some(
        (one) => one.name === name && noteKey(one.value) === noteKey(value),
      );
      if (!isFound) score.missed.push(`${name}＝${value}`);
    }
  }
  return score;
}
