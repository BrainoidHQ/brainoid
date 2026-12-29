/**
 * 100万トークンあたりの、ドルでの料金。1トークンあたりの100万分の1ドルと同じ数になる。
 *
 * 2026年12月に https://platform.claude.com/docs/en/about-claude/pricing で確かめた値。
 * Google Cloudでつなぐときの正しい額は、Google Cloudの料金表で決まる。
 * 上限の計算に使うので、モデルを足すときは、ここに料金も足す。
 */
export interface Price {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  /** Web検索1回あたり。100万分の1ドル。 */
  search: number;
}

/** Web検索は、どのモデルでも1,000回で10ドル。 */
const search = 10_000;
const PRICES: Record<string, Price> = {
  'claude-sonnet-5-6': { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10, search },
  'claude-opus-5-6': { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20, search },
  // 10万トークンを超えると5倍になる。最初に渡す量は必ずそれより少ないが、Webの記事を続けて読むと超えることがあり、
  // その分は数えていない。
  'claude-haiku-5-5': { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5, search },
};

/** 世界のどこかで動かすglobalが基準。地域を決めると、1割高い。 */
const REGIONAL_PREMIUM = 1.1;

export function priceOf(model: string, location: string): Price {
  const price = PRICES[model];
  if (!price) {
    const known = Object.keys(PRICES).join('、');
    throw new Error(`${model} の料金がわかりません。使えるモデル：${known}`);
  }
  const rate = location === 'global' ? 1 : REGIONAL_PREMIUM;
  return {
    input: price.input * rate,
    cacheWrite: price.cacheWrite * rate,
    cacheRead: price.cacheRead * rate,
    output: price.output * rate,
    search: price.search,
  };
}

export interface Usage {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  searches: number;
}
export const NO_USAGE: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, searches: 0 };

/** 100万分の1ドル単位の費用。端数は切り上げる。 */
export const costOf = (usage: Usage, price: Price): number =>
  Math.ceil(
    usage.input * price.input +
      usage.cacheWrite * price.cacheWrite +
      usage.cacheRead * price.cacheRead +
      usage.output * price.output +
      usage.searches * price.search,
  );
