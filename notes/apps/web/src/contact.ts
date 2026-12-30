let contactEmail: string | null = null;

/** 問題を知らせる窓口は、起動したときに受け取る。 */
export function prepareContact(value: string | null): void {
  contactEmail = value;
}
/** 決めていなければnull。そのときは、窓口の案内を画面に何も出さない。 */
export const getContactEmail = () => contactEmail;
