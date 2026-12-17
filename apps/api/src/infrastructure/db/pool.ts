import { Pool } from 'pg';

export function createPool(connectionString: string, onIdleError: (err: Error) => void = () => undefined): Pool {
  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 3_000,
  });
  // pg emits 'error' when PostgreSQL drops an idle connection. Without a listener Node.js ends the whole process;
  // the pool already discards the dead client and reconnects on the next query.
  pool.on('error', onIdleError);
  return pool;
}

export async function checkDatabaseHealth(pool: Pool): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
