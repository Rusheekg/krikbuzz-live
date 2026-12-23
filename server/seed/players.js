import { transaction } from '../db.js';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { login } from '../schemas.js';

const teams = [
  {
    id: 'tigers',
    name: 'Tigers',
    players: [
      'Arin Vale', 'Niko Thorne', 'Savi Quill', 'Ravi Fenwick', 'Oren Flint',
      'Dev Lark', 'Ilan Moss', 'Kavi Brook', 'Rian Voss', 'Ash Orwin', 'Tavi Gale',
    ],
  },
  {
    id: 'lions',
    name: 'Lions',
    players: [
      'Zev Alder', 'Remy Finch', 'Soren Pike', 'Kian Hollow', 'Avi Wilder',
      'Jori Reed', 'Milo Crest', 'Rune Frost', 'Dax Marlow', 'Neel Sky', 'Taro Glen',
    ],
  },
];

const roles = [
  'batter', 'batter', 'batter', 'batter', 'wicketkeeper', 'all-rounder',
  'all-rounder', 'bowler', 'bowler', 'bowler', 'bowler',
];

export async function seed() {
  await transaction(async client => {
    const emails = new Set();
    for (const role of ['admin', 'fan']) {
      const prefix = 'SEED_' + role.toUpperCase();
      const { data: email } = login.shape.email.safeParse(process.env[prefix + '_EMAIL']);
      if (!email) throw new Error(`Set a valid ${prefix}_EMAIL`);
      if (emails.has(email)) throw new Error('Use distinct seed emails');
      emails.add(email);
      if ((await client.query('SELECT 1 FROM users WHERE email=$1', [email])).rowCount) continue;
      const password = login.shape.password.safeParse(process.env[prefix + '_PASSWORD']);
      if (!password.success) throw new Error(`Set a valid ${prefix}_PASSWORD for first creation`);
      const hash = await bcrypt.hash(password.data, 10);
      await client.query(`
        INSERT INTO users (id, email, name, password_hash, role, created_at)
        VALUES ($1,$2,$3,$4,$5,now()) ON CONFLICT (email) DO NOTHING`,
      [randomUUID(), email, role === 'admin' ? 'Demo Admin' : 'Demo Fan', hash, role]);
    }
    for (const team of teams) {
      await client.query(
        'INSERT INTO teams (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
        [team.id, team.name],
      );
      for (const [index, name] of team.players.entries()) {
        await client.query(
          `INSERT INTO players (id, team_id, name, role)
           VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING`,
          [`${team.id}-${index + 1}`, team.id, name, roles[index]],
        );
      }
    }

    await client.query(`
      INSERT INTO matches (
        id, status, cycle, batting_team_id, bowling_team_id, innings,
        over_no, ball_in_over, runs, wickets, legal_balls, target,
        striker_id, non_striker_id, bowler_id, next_seq, updated_at
      ) VALUES (
        'demo', 'live', 1, 'tigers', 'lions', 1,
        1, 0, 0, 0, 0, NULL,
        'tigers-1', 'tigers-2', 'lions-8', 1, now()
      ) ON CONFLICT (id) DO NOTHING
    `);
  });
}
