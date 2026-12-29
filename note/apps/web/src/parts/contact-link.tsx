/** 問題を知らせる窓口。メールの道具がない人も書き写せるように、アドレスをそのまま見せる。 */
export function ContactLink({ email, about }: { email: string; about: string }) {
  const query = `subject=${encodeURIComponent(about)}&body=${encodeURIComponent(`${location.href}\n\n`)}`;
  return <a href={`mailto:${email}?${query}`}>{email}</a>;
}
