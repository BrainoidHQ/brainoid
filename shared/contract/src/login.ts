/** 製品と、そこに来た人。どの製品の画面とサーバーも、同じように読む。 */

/** ログインに使えるサービス。画面にも、この順に並ぶ。 */
export const SIGN_IN_PROVIDERS = ['google', 'github'] as const;
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];

/** ログインを分けて持つ場所。アドレスごとに1つ。足したら、そのアドレスも決める（account/core/src/http/places.ts）。 */
export const PRODUCTS = ['account', 'notes', 'drive'] as const;
export type Product = (typeof PRODUCTS)[number];
/** Accountにログインを頼む製品。 */
export type Service = Exclude<Product, 'account'>;

/** 画面が、だれの画面かを名乗るヘッダー。ほかのタブで別の人に入れ替わったあとの、前の人の画面を断るために使う。 */
export const PERSON_HEADER = 'Brainoid-Person';
/** ログインを終えられずに戻ったときに、元のページのURLに付ける印。 */
export const LOGIN_FAILED = 'login-failed';

/** ログインしている人。登録しているとは限らない。 */
export interface Person {
  uid: string;
  /** ログインに使ったサービス。 */
  provider: SignInProvider;
  /** 本人のものと確かめられたメールアドレス。なければnull。 */
  email: string | null;
  displayName: string;
  photoUrl: string | null;
}

export interface LoginState {
  /** ログインしていなければnull。 */
  person: Person | null;
}
