import { Pool } from 'pg';
import { getSecretJson } from './secrets';

interface DbSecret {
  host: string;
  port: number;
  username: string;
  password: string;
  dbname: string;
}

let poolPromise: Promise<Pool> | undefined;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS tasks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title       TEXT NOT NULL,
  description TEXT,
  status      TEXT NOT NULL DEFAULT 'TODO' CHECK (status IN ('TODO','IN_PROGRESS','DONE')),
  owner       TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tasks_status_created_idx ON tasks (status, created_at DESC);
`;

/**
 * Lazily creates one small pool per warm container and makes sure the schema exists.
 * The advisory lock stops concurrent cold starts from racing on CREATE TABLE.
 */
export function getPool(): Promise<Pool> {
  if (!poolPromise) {
    poolPromise = (async () => {
      const arn = process.env.DB_SECRET_ARN;
      if (!arn) throw new Error('DB_SECRET_ARN is not set');
      const s = await getSecretJson<DbSecret>(arn);
      const pool = new Pool({
        host: s.host,
        port: s.port,
        user: s.username,
        password: s.password,
        database: s.dbname,
        max: 2, // many Lambda containers x small pool keeps total connections bounded
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
        // RDS enforces TLS (rds.force_ssl). Traffic never leaves private subnets.
        // To verify the server cert too, bundle the RDS CA and set rejectUnauthorized: true.
        ssl: { rejectUnauthorized: false },
      });
      const c = await pool.connect();
      try {
        await c.query('SELECT pg_advisory_lock(727274)');
        await c.query(SCHEMA_SQL);
        await c.query('SELECT pg_advisory_unlock(727274)');
      } finally {
        c.release();
      }
      return pool;
    })().catch((e) => {
      poolPromise = undefined; // retry on next invocation
      throw e;
    });
  }
  return poolPromise;
}
