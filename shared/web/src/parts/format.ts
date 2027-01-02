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

const longTimeFormat = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** 例：1月3日 9:05。今年でなければ、2026年1月3日 9:05。1年近く前のものも並ぶところで使う。 */
export const formatPastTime = (iso: string) =>
  new Date(iso).getFullYear() === new Date().getFullYear()
    ? formatTime(iso)
    : longTimeFormat.format(new Date(iso));

const dayFormat = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'long' });

/** 例：2027年1月3日。何か月も先の日に使う。 */
export const formatDay = (iso: string) => dayFormat.format(new Date(iso));

/** 例：52分、1時間5分。1分に満たなければ、秒で書く。 */
export function formatLength(seconds: number): string {
  if (seconds < 60) return `${Math.floor(seconds)}秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = minutes % 60;
  if (minutes < 60) return `${minutes}分`;
  return `${Math.floor(minutes / 60)}時間${rest ? `${rest}分` : ''}`;
}

/** 例：3:05、1:02:03。録音の中の場所。 */
export function formatPosition(seconds: number): string {
  const [hours, minutes, rest] = [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    Math.floor(seconds % 60),
  ];
  const tail = String(rest).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${tail}` : `${minutes}:${tail}`;
}

const dollarFormat = new Intl.NumberFormat('ja-JP', {
  style: 'currency',
  currency: 'USD',
  currencyDisplay: 'narrowSymbol',
});

/** 例：$3.20 */
export const formatDollars = (dollars: number) => dollarFormat.format(dollars);

const yenFormat = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 0 });
const smallYenFormat = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 });

/** 例：1,280円、0.4円。少しでもあれば、0とは書かない。 */
export function formatYen(yen: number): string {
  if (yen > 0 && yen < 0.1) return '0.1円未満';
  return `${(yen < 10 ? smallYenFormat : yenFormat).format(yen)}円`;
}

const megabyteFormat = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 });

/** 例：12.3MB。少しでもあれば、0とは書かない。 */
export function formatMegabytes(bytes: number): string {
  const megabytes = bytes / 1024 / 1024;
  return megabytes > 0 && megabytes < 0.1 ? '0.1MB未満' : `${megabyteFormat.format(megabytes)}MB`;
}

const GB = 1024 ** 3;
const gigabyteFormat = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 });

/** 例：12.3MB、1.5GB */
export const formatBytes = (bytes: number) =>
  bytes >= GB ? `${gigabyteFormat.format(bytes / GB)}GB` : formatMegabytes(bytes);
