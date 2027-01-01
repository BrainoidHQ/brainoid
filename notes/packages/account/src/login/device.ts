/** 端末を、本人が見分けられるように呼ぶ。ブラウザの名乗り方は変わるので、わからなくても困らない使い方だけをする。 */
export function describeDevice(userAgent: string | undefined): string {
  const has = (pattern: RegExp) => pattern.test(userAgent ?? '');
  const find = (names: [RegExp, string][]) => names.find(([pattern]) => has(pattern))?.[1];
  const machine = find([
    [/iPhone/, 'iPhone'],
    [/iPad/, 'iPad'],
    [/Android/, 'Android'],
    [/Windows/, 'Windows'],
    [/CrOS/, 'Chromebook'],
    [/Macintosh/, 'Mac'],
    [/Linux/, 'Linux'],
  ]);
  const browser = find([
    [/Edg(?:e|A|iOS)?\//, 'Edge'],
    [/Firefox\/|FxiOS\//, 'Firefox'],
    [/Chrome\/|CriOS\//, 'Chrome'],
    [/Safari\//, 'Safari'],
  ]);
  return [machine, browser].filter(Boolean).join('の') || 'わからない端末';
}
