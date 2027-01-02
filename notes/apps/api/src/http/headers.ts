import type { MiddlewareHandler } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import type { ServerEnv } from '../env.ts';

/** その画面だけに許すもの。省いたものは、どれも許さない。 */
export interface Allowed {
  scripts?: string[];
  connections?: string[];
  media?: string[];
  frames?: string[];
  /** ログインの小窓のように、自分で開いた窓と話すか。 */
  talksToPopups?: boolean;
}

/** 画面で動いてよいものと、つないでよい相手。 */
export function protectPage(
  { NODE_ENV }: Pick<ServerEnv, 'NODE_ENV'>,
  {
    scripts = [],
    connections = [],
    media = ["'none'"],
    frames = ["'none'"],
    talksToPopups = false,
  }: Allowed = {},
): MiddlewareHandler {
  return secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      scriptSrc: ["'self'", ...scripts],
      styleSrc: ["'self'"],
      // 本文に貼られた画像は、どこにあるか決められない。httpsだけを許す。
      // blob:は、送り終える前の画像を、先に見せるため。
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      fontSrc: ["'self'"],
      manifestSrc: ["'self'"],
      connectSrc: ["'self'", ...connections],
      mediaSrc: media,
      frameSrc: frames,
    },
    // ほかのサイトからは、どちらも切り離す。
    crossOriginOpenerPolicy: talksToPopups ? 'same-origin-allow-popups' : 'same-origin',
    referrerPolicy: 'strict-origin-when-cross-origin',
    strictTransportSecurity:
      NODE_ENV === 'production' ? 'max-age=31536000; includeSubDomains' : false,
    xFrameOptions: 'DENY',
  });
}
