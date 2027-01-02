/** どの製品でも使う、1つのログイン。アドレスとcookieのことは、呼ぶ側が受け持つ。 */

export { describeDevice } from './device.ts';
export {
  challengeOf,
  endAllLogins,
  endEveryLogin,
  endLogin,
  endOtherLogins,
  findAlive,
  findLogin,
  type Identity,
  issuePass,
  LOGIN_DAYS,
  type Login,
  listLogins,
  openLogin,
  type Purpose,
  purgeLogins,
  renewLogin,
  startSession,
  usePass,
} from './logins.ts';
export { cutLogins } from './signing-out.ts';
