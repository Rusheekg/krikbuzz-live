import { migrate, pool } from '../server/db.js';
import { seed } from '../server/seed/players.js';

try {
  await migrate();
  await seed();
} finally {
  await pool.end();
}
