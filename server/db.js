import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

// Unset DATABASE_SSL keeps the driver's own behaviour (Railway's private network needs no TLS).
// Supabase needs TLS: `no-verify` encrypts without checking the server certificate, `verify`
// checks it against DATABASE_CA_CERT (PEM text) or the system roots.
export function poolConfig(env = process.env) {
  const connectionString = env.DATABASE_URL?.trim();
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const config = { connectionString };
  const max = env.DATABASE_POOL_MAX?.trim();
  if (max) {
    if (!/^[1-9]\d?$/.test(max)) throw new Error('DATABASE_POOL_MAX must be a whole number from 1 to 99');
    config.max = Number(max);
  }
  const mode = env.DATABASE_SSL?.trim();
  if (!mode) return config;
  if (!['verify', 'no-verify'].includes(mode)) throw new Error('DATABASE_SSL must be verify or no-verify');
  // The driver lets an sslmode in the URL override this setting, so refuse to guess.
  if (/[?&]sslmode=/i.test(connectionString)) throw new Error('Remove sslmode from DATABASE_URL when DATABASE_SSL is set');
  const ca = env.DATABASE_CA_CERT?.trim().replaceAll('\\n', '\n');
  config.ssl = mode === 'no-verify' ? { rejectUnauthorized: false } : { rejectUnauthorized: true, ...(ca && { ca }) };
  return config;
}

export const pool = new pg.Pool(poolConfig());
// A pooler can drop an idle connection. Without a listener that error would stop the process.
pool.on('error', () => console.error('Database connection error'));

export async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate() {
  const directory = new URL('./migrations/', import.meta.url);
  const files = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
  await transaction(async client => {
    // Serialize runners even on first boot, before the tracking table exists.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('krikbuzz.migrations'))");
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
    const { rows } = await client.query('SELECT name FROM schema_migrations');
    const applied = new Set(rows.map(row => row.name));
    for (const name of files) {
      if (applied.has(name)) continue;
      await client.query(await readFile(new URL(name, directory), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    }
  });
}
