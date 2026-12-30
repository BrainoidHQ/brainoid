const dateFormat = new Intl.DateTimeFormat('ja-JP', { month: 'long', day: 'numeric' });

/** 例：1月3日 */
export const formatDate = (iso: string) => dateFormat.format(new Date(iso));

const timeFormat = new Intl.DateTimeFormat('ja-JP', {
  month: 'long',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** 例：1月3日 9:05 */
export const formatTime = (iso: string) => timeFormat.format(new Date(iso));

const dayFormat = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'long' });

/** 例：2027年1月3日。何か月も先の日に使う。 */
export const formatDay = (iso: string) => dayFormat.format(new Date(iso));

const dollarFormat = new Intl.NumberFormat('ja-JP', {
  style: 'currency',
  currency: 'USD',
  currencyDisplay: 'narrowSymbol',
});

/** 例：$3.20 */
export const formatDollars = (dollars: number) => dollarFormat.format(dollars);

const yenFormat = new Intl.NumberFormat('ja-JP');

/** 例：1,280円 */
export const formatYen = (yen: number) => `${yenFormat.format(yen)}円`;

const megabyteFormat = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 });

/** 例：12.3MB。少しでもあれば、0とは書かない。 */
export function formatMegabytes(bytes: number): string {
  const megabytes = bytes / 1024 / 1024;
  return megabytes > 0 && megabytes < 0.1 ? '0.1MB未満' : `${megabyteFormat.format(megabytes)}MB`;
}

/** 例：3か月、1年 */
export const formatMonths = (months: number) =>
  months % 12 === 0 ? `${months / 12}年` : `${months}か月`;
