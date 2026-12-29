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

/** 例：3か月、1年 */
export const formatMonths = (months: number) =>
  months % 12 === 0 ? `${months / 12}年` : `${months}か月`;
