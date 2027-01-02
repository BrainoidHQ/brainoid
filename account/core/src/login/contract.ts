import { z } from 'zod';

/** ログインについて、APIと画面が共有する約束。 */

/** ログインに使えるサービス。画面にも、この順に並ぶ。 */
export const SIGN_IN_PROVIDERS = ['google', 'github'] as const;
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];

/** ログインを分けて持つ場所。アドレスごとに1つ。足したら、そのアドレスも決める（apps/api の http/places.ts）。 */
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

/** Accountの画面が、ログインのサービスを開くために使う。 */
export interface SignInServices {
  apiKey: string;
  authDomain: string;
  projectId: string;
  /** ログインの画面に出すサービス。1つはある。 */
  providers: SignInProvider[];
  /** 手元の開発でだけ入る。本番のAPIは、この値があると起動しない。 */
  emulatorUrl: string | null;
}

/** サービスでのログインが済んだことを示す、Identity Platformの通行証。 */
export const signInTokenSchema = z.object({ token: z.string().min(1).max(8_000) });

/** ログインしている端末。 */
export interface LoginDevice {
  id: string;
  /** 「iPhoneのSafari」など。 */
  name: string;
  signedInAt: string;
  seenAt: string;
  /** いま見ている端末か。 */
  isCurrent: boolean;
}

/** 同期サーバーにつなぐための、1回だけ使える引換券。 */
export interface SyncTicket {
  ticket: string;
}
