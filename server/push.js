import webpush from 'web-push';
import { pool } from './db.js';
import { requireAuth } from './auth.js';
import { handle, limit } from './http.js';
import { validate } from './schemas.js';
import { z } from 'zod';

// Web Push for wickets and innings end. Sending runs after the ball is broadcast and is never awaited.
const COOLDOWN = "interval '5 minutes'";
const HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

export const vapid = (env = process.env) => {
  const [publicKey, privateKey, subject] = ['PUBLIC_KEY', 'PRIVATE_KEY', 'SUBJECT'].map(k => env['VAPID_' + k]?.trim());
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
};

export function allowedEndpoint(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && HOSTS.some(re => re.test(url.hostname));
  } catch {
    return false;
  }
}

const sub = z.strictObject({
  endpoint: z.string().max(1000).refine(allowedEndpoint),
  expirationTime: z.number().nullish(), // browsers always put this key in toJSON(), usually null
  keys: z.strictObject({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
const unsub = z.strictObject({ endpoint: z.string().max(1000) });

export function pushRoutes(app) {
  app.get('/api/push/key', validate(), (_req, res) => res.json({ publicKey: vapid()?.publicKey ?? null }));
  const guard = (req, res, next) => (vapid() ? next() : res.status(404).json({ error: 'Not found' }));
  app.post('/api/push/subscribe', guard, requireAuth, limit(), validate(sub), handle(async (req, res) => {
    const { endpoint, keys } = req.body;
    // A shared device takes over its endpoint when someone else logs in on it.
    await pool.query(`
      INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth) VALUES ($1,$2,$3,$4)
      ON CONFLICT (endpoint) DO UPDATE SET user_id=$2, p256dh=$3, auth=$4`,
    [endpoint, req.user.id, keys.p256dh, keys.auth]);
    res.status(201).json({ subscribed: true });
  }));
  app.post('/api/push/unsubscribe', requireAuth, limit(), validate(unsub), handle(async (req, res) => {
    await pool.query('DELETE FROM push_subscriptions WHERE endpoint=$1 AND user_id=$2', [req.body.endpoint, req.user.id]);
    res.json({ subscribed: false });
  }));
}

let send = (subscription, payload, keys) =>
  webpush.sendNotification(subscription, payload, { vapidDetails: keys, TTL: 300, timeout: 5000 });
export const setSender = fn => { send = fn; };

function message(ball, scoreboard, result, inningsEnded, teams) {
  const bat = teams[ball.batting_team_id] ?? '';
  const score = `${bat} ${scoreboard.runs}/${scoreboard.wickets} (${scoreboard.overs})`.trim();
  if (result) {
    const outcome = result.winner ? `${teams[result.winner] ?? ''} ${result.result}`.trim() : 'Match tied';
    return { title: 'Match over', body: `${outcome}. ${score}.` };
  }
  if (inningsEnded) return { title: 'Innings over', body: score };
  if (ball.is_wicket) return { title: 'Wicket', body: `${ball.batter} is out. ${score}` };
  return null;
}

// Claim every user who has not been notified for 5 minutes in one statement, so two
// events close together send one push per user.
async function deliver(matchId, { ball, scoreboard, result, inningsEnded }, keys) {
  const teams = Object.fromEntries((await pool.query('SELECT id, name FROM teams')).rows.map(t => [t.id, t.name]));
  const note = message(ball, scoreboard, result, inningsEnded, teams);
  const { rows } = await pool.query(`
    WITH due AS (
      SELECT user_id FROM push_subscriptions GROUP BY user_id
      HAVING coalesce(max(last_sent_at), '-infinity') < now() - ${COOLDOWN})
    UPDATE push_subscriptions s SET last_sent_at=now() FROM due WHERE s.user_id=due.user_id
    RETURNING s.endpoint, s.p256dh, s.auth`);
  const payload = JSON.stringify({ ...note, url: `/#/match/${encodeURIComponent(matchId)}` });
  await Promise.allSettled(rows.map(async row => {
    try {
      await send({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, payload, keys);
    } catch (error) {
      if ([404, 410].includes(error?.statusCode)) await pool.query('DELETE FROM push_subscriptions WHERE endpoint=$1', [row.endpoint]);
    }
  }));
}

// Call without await: a slow push service must never hold up the feed.
export function notifyEvent(matchId, { ball, scoreboard, result, inningsEnded }) {
  const keys = vapid();
  if (!keys || !(result || inningsEnded || ball.is_wicket)) return;
  deliver(matchId, { ball, scoreboard, result, inningsEnded }, keys).catch(() => console.error('Push delivery failed'));
}
