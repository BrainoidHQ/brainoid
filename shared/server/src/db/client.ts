import type { Connector } from '@google-cloud/cloud-sql-connector';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { DatabaseEnv } from '../env.ts';
import { log } from '../log.ts';
import * as schema from './schema.ts';

export type Database = NodePgDatabase<typeof schema>;
/** トランザクションの中でも外でも使える、問い合わせの窓口。 */
export type Queryable = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

export interface DatabaseHandle {
  db: Database;
  pool: pg.Pool;
  /** 連絡を待ち続けるための、専用の接続。使い終えたら呼んだ側が閉じる。 */
  openClient(): Promise<pg.Client>;
  close(): Promise<void>;
}

const POOL_OPTIONS = {
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  statement_timeout: 15_000,
} satisfies pg.PoolConfig;

export async function openDatabase(
  env: DatabaseEnv,
  options: Pick<pg.PoolConfig, 'statement_timeout'> = {},
): Promise<DatabaseHandle> {
  let connector: Connector | undefined;
  let connection: pg.PoolConfig;

  if ('DATABASE_URL' in env) {
    connection = { connectionString: env.DATABASE_URL };
  } else {
    // 暗号化、接続先の確認、ログイン用トークンの更新は、公式のコネクターに任せる。
    const { AuthTypes, Connector, IpAddressTypes } = await import(
      '@google-cloud/cloud-sql-connector'
    );
    connector = new Connector();
    const socket = await connector.getOptions({
      instanceConnectionName: env.CLOUD_SQL_INSTANCE,
      ipType: IpAddressTypes.PRIVATE,
      authType: AuthTypes.IAM,
    });
    connection = { ...socket, user: env.DB_USER, database: env.DB_NAME };
  }

  const pool = new pg.Pool({ ...POOL_OPTIONS, max: env.DB_POOL_MAX, ...options, ...connection });
  // 待機中の接続が切れただけでプロセスを落とさない。次の問い合わせで作り直される。
  pool.on('error', (err) => log.warn({ err }, 'データベースの待機中の接続が切れました'));

  return {
    db: drizzle(pool, { schema, casing: 'snake_case' }),
    pool,
    async openClient() {
      const client = new pg.Client({ ...connection, keepAlive: true });
      await client.connect();
      return client;
    },
    async close() {
      await pool.end();
      connector?.close();
    },
  };
}

/** PostgreSQLの一意制約違反か。drizzleは元のエラーをcauseに包む。 */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ('code' in current && current.code === '23505') {
      return 'constraint' in current && current.constraint === constraint;
    }
  }
  return false;
}
