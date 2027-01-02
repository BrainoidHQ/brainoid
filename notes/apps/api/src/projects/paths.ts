/** Notesの画面のURLの、住所より後ろ。画面の側は shared/web の links.ts にあり、同じ形にする。 */
export const notePath = (slug: string, title: string) =>
  `/projects/${slug}/notes/${encodeURIComponent(title)}`;
