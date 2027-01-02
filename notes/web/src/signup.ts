let inviteOnly = true;

/** 招待かクーポンがないと登録できないサーバーかは、起動したときに受け取る。 */
export function prepareSignup(value: boolean): void {
  inviteOnly = value;
}
export const isInviteOnly = () => inviteOnly;
