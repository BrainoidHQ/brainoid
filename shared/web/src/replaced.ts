/** いま動いている画面のファイル。組み立てるたびに、名前が変わる。 */
const own = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src ?? '';

/** 開き直すと、いまと違う版の画面になるか。サーバーに聞けなければ例外にする。 */
export async function isReplaced(): Promise<boolean> {
  const reply = await fetch('/', { cache: 'no-store' });
  if (!reply.ok) throw new Error(`画面を確かめられません: ${reply.status}`);
  return !(await reply.text()).includes(new URL(own, location.href).pathname);
}
