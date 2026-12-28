import { DrizzleQueryError } from 'drizzle-orm';
import pino from 'pino';

const SEVERITY: Record<string, string> = {
  trace: 'DEBUG',
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARNING',
  error: 'ERROR',
  fatal: 'CRITICAL',
};

/**
 * drizzleとPostgreSQLのエラーは、問い合わせに渡した値（メールアドレスなど）を
 * 文章に含む。ログには、原因を調べるのに要るものだけを残す。
 */
export function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { message: String(error) };
  if (error instanceof DrizzleQueryError) {
    return { ...describeError(error.cause), query: error.query };
  }
  return {
    type: error.name,
    message: error.message,
    stack: error.stack,
    ...('code' in error ? { code: error.code } : {}),
    ...('constraint' in error ? { constraint: error.constraint } : {}),
    ...(error.cause ? { cause: describeError(error.cause) } : {}),
  };
}

/** Cloud Loggingがそのまま読める形で出す。 */
export const log = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  messageKey: 'message',
  base: null,
  timestamp: pino.stdTimeFunctions.isoTime,
  serializers: { err: describeError },
  formatters: { level: (label) => ({ severity: SEVERITY[label] ?? 'DEFAULT' }) },
});

/** 起動やジョブの失敗を、1件のログにまとめて終わる。 */
export function run(main: () => Promise<void>): void {
  main().catch((err: unknown) => {
    log.fatal({ err }, '続けられないので終わります');
    process.exitCode = 1;
    // 開いたままの接続が残っていても、確実に終わらせる。
    setTimeout(() => process.exit(1), 1_000).unref();
  });
}
