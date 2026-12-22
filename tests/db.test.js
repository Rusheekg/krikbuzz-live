import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate, pool } from '../server/db.js';
import { seed } from '../server/seed/players.js';

// Exercise a fresh install without touching the local demo's progress.
const schema = 'db_test_' + randomUUID().replaceAll('-', '');

beforeAll(async () => {
  pool.options.options = `-c search_path=${schema}`;
  await pool.query(`CREATE SCHEMA ${schema}`);
  expect((await pool.query('SELECT current_schema()')).rows[0].current_schema).toBe(schema);
  await migrate();
  await seed();
});

afterAll(async () => {
  try {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  } finally {
    await pool.end();
  }
});

it('creates the section 4 tables and indexes and applies the migration once', async () => {
  await migrate();
  const migrations = await pool.query('SELECT name FROM schema_migrations');
  expect(migrations.rows).toEqual([{ name: '001_init.sql' }]);
  const tables = await pool.query('SELECT tablename FROM pg_tables WHERE schemaname = current_schema()');
  expect(tables.rows.map(row => row.tablename).sort()).toEqual([
    'ai_usage', 'balls', 'chat_messages', 'matches', 'players',
    'predictions', 'schema_migrations', 'teams', 'users',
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
    striker_team: 'tigers', bowler_team: 'lions',
  }]);
  await seed();
  expect(await demo()).toEqual(initial);
  const squads = await pool.query(`
    SELECT t.id, count(p.id)::int AS players FROM teams t
    LEFT JOIN players p ON p.team_id = t.id GROUP BY t.id ORDER BY t.id
  `);
  expect(squads.rows).toEqual([{ id: 'lions', players: 11 }, { id: 'tigers', players: 11 }]);
});
