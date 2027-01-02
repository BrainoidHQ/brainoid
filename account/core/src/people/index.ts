/** 利用者。登録、名前、規約への同意、利用の停止、退会。 */

export { ensureAccount, getAiAccount, listOwnUses, policyOf, readUseCursor } from './balance.ts';
export { applyCoupon, makeCoupon, showCoupon, showCoupons, withdrawCoupon } from './coupons.ts';
export { eraseUser } from './erasing.ts';
export {
  findPeople,
  giveBalance,
  type ProductWork,
  restorePerson,
  stopPerson,
  sumByPerson,
} from './people.ts';
// 製品の表が、外部キーで利用者を指し、表示名を一緒に読むための、ただ1つの表。ほかの表は見せない。
export { users } from './schema.ts';
export { recordAgreement, requireAgreement, type TermsPolicy, termsOf } from './terms.ts';
export { changeUsername, findUsernames, usernamesOf } from './usernames.ts';
export {
  displayNamesOf,
  findOperator,
  findUser,
  holdUser,
  isAdmin,
  openSession,
  registerUser,
  requireFreshSignIn,
  toMe,
  type User,
  updateProfile,
} from './users.ts';
