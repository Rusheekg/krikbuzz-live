import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { migrate, pool, poolConfig } from '../server/db.js';
import { seed } from '../server/seed/players.js';
import './testSchema.js';

it('builds the pool settings for Railway and for Supabase over TLS', () => {
  const url = 'postgres://postgres.ref:pw@aws-0-eu.pooler.supabase.com:5432/postgres';
  expect(poolConfig({ DATABASE_URL: url })).toEqual({ connectionString: url });
  expect(poolConfig({ DATABASE_URL: url, DATABASE_SSL: 'no-verify', DATABASE_POOL_MAX: '5' }))
    .toEqual({ connectionString: url, max: 5, ssl: { rejectUnauthorized: false } });
  expect(poolConfig({ DATABASE_URL: url, DATABASE_SSL: 'verify' }).ssl).toEqual({ rejectUnauthorized: true });
  expect(poolConfig({ DATABASE_URL: url, DATABASE_SSL: 'verify', DATABASE_CA_CERT: 'A\\nB' }).ssl)
    .toEqual({ rejectUnauthorized: true, ca: 'A\nB' });
  expect(() => poolConfig({})).toThrow('DATABASE_URL');
  expect(() => poolConfig({ DATABASE_URL: url, DATABASE_SSL: 'true' })).toThrow('DATABASE_SSL');
  expect(() => poolConfig({ DATABASE_URL: url, DATABASE_SSL: 'verify', DATABASE_POOL_MAX: '0' })).toThrow('DATABASE_POOL_MAX');
  expect(() => poolConfig({ DATABASE_URL: url + '?sslmode=require', DATABASE_SSL: 'verify' })).toThrow('sslmode');
});

it('requires a password for a missing user and leaves existing accounts untouched', async () => {
  const users = async () => (await pool.query('SELECT * FROM users ORDER BY email')).rows;
  const original = await users();
  const email = process.env.SEED_ADMIN_EMAIL;
  vi.stubEnv('SEED_ADMIN_EMAIL', 'new@example.test');
  vi.stubEnv('SEED_ADMIN_PASSWORD', undefined);
  await expect(seed()).rejects.toThrow('SEED_ADMIN_PASSWORD');
  vi.stubEnv('SEED_ADMIN_EMAIL', email);
  await seed();
  vi.stubEnv('SEED_ADMIN_PASSWORD', 'A1' + randomUUID());
  await seed();
  expect(await users()).toEqual(original);
});

it('creates the section 4 tables and indexes and applies the migration once', async () => {
  await migrate();
  const migrations = await pool.query('SELECT name FROM schema_migrations ORDER BY name');
  expect(migrations.rows.map(row => row.name)).toEqual([
    '001_init.sql', '002_non_striker.sql', '003_hybrid_ai.sql', '004_push.sql',
  ]);
  const tables = await pool.query('SELECT tablename FROM pg_tables WHERE schemaname = current_schema()');
  expect(tables.rows.map(row => row.tablename).sort()).toEqual([
    'ai_usage', 'balls', 'chat_messages', 'matches', 'players',
    'predictions', 'push_subscriptions', 'schema_migrations', 'teams', 'users',
  ]);
  const indexes = await pool.query('SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema()');
  for (const suffix of [
    'balls USING btree (match_id, seq)',
    'balls USING btree (match_id, cycle, innings, over_no)',
    'predictions USING btree (match_id, cycle, over_no)',
    'predictions USING btree (match_id, cycle, user_id)',
    'chat_messages USING btree (match_id, created_at)',
  ]) {
    expect(indexes.rows.some(row => row.indexdef.endsWith('.' + suffix))).toBe(true);
  }
});

it('seeds both elevens and the live demo without changing them on repeat', async () => {
  const demo = async () => (await pool.query(`
    SELECT m.*, s.team_id AS striker_team, b.team_id AS bowler_team
    FROM matches m JOIN players s ON s.id = m.striker_id
    JOIN players b ON b.id = m.bowler_id WHERE m.id = 'demo'
  `)).rows;
  const initial = await demo();
  expect(initial).toMatchObject([{
    status: 'live', cycle: 1, innings: 1, over_no: 1, ball_in_over: 0,
    runs: 0, wickets: 0, legal_balls: 0, target: null, next_seq: '1',
    batting_team_id: 'tigers', bowling_team_id: 'lions',
    striker_team: 'tigers', non_striker_id: 'tigers-2', bowler_team: 'lions',
  }]);
  await seed();
  expect(await demo()).toEqual(initial);
  const users = await pool.query('SELECT role FROM users ORDER BY role');
  expect(users.rows).toEqual([{ role: 'admin' }, { role: 'fan' }]);
  const squads = await pool.query(`
    SELECT t.id, count(p.id)::int AS players FROM teams t
    LEFT JOIN players p ON p.team_id = t.id GROUP BY t.id ORDER BY t.id
  `);
  expect(squads.rows).toEqual([{ id: 'lions', players: 11 }, { id: 'tigers', players: 11 }]);
});
