import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { migrate, pool } from '../server/db.js';
import { seed } from '../server/seed/players.js';

// Exercise a fresh install without touching the local demo's progress.
export const schema = 'db_test_' + randomUUID().replaceAll('-', '');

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
