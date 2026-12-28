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
