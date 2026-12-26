import { WebSocket, WebSocketServer } from 'ws';
import { redisBus } from './bus.js';
import { origins } from './network.js';
import { pool } from './db.js';
import { subscription } from './schemas.js';
import { requiredRate, runRate } from './score.js';

const rooms = new Map();
let bus = null;

export function hasClients(matchId) {
  return Boolean(rooms.get(matchId)?.size);
}

export const messages = {
  ball(row, batter, bowler, scoreboard) {
    const { cycle, innings, over_no, ball_in_over, batter_runs, extra_type, extra_runs,
      is_wicket, legal } = row;
    return {
      type: 'ball', seq: Number(row.seq), cycle, innings, over_no, ball_in_over, batter, bowler,
      batter_runs, extra_type, extra_runs, is_wicket, legal, scoreboard,
    };
  },
  commentary: (seq, text, source) => ({ type: 'commentary', seq, text, source }),
  overScored: (cycle, innings, over_no, runs, bucket) =>
    ({ type: 'over_scored', cycle, innings, over_no, runs, bucket }),
  leaderboard: (cycle, rows) => ({ type: 'leaderboard', cycle, rows }),
  chat: (id, user, text, created_at) => ({ type: 'chat', id: Number(id), user, text, created_at }),
  matchEnd: (cycle, { winner, result }) => ({ type: 'match_end', cycle, winner, result }),
  replayTruncated: next_since => ({ type: 'replay_truncated', next_since }),
  error: code => ({ type: 'error', code }),
};

function deliverLocal(matchId, message, afterSeq) {
  const room = rooms.get(matchId);
  if (!room) return 0;
  for (const deliver of room) deliver(message, afterSeq);
  return room.size;
}

// With Redis every instance, this one included, delivers from the bus, so each client gets one copy.
export function broadcast(matchId, message, afterSeq) {
  if (!bus) return deliverLocal(matchId, message, afterSeq);
  bus.publish({ matchId, message, afterSeq }).catch(() => deliverLocal(matchId, message, afterSeq));
  return 0;
}

function replayBall(row) {
  const { score_after: runs, wickets_after: wickets, overs_after: overs, target } = row;
  const [completed, partial] = overs.split('.').map(Number);
  const legal = completed * 6 + partial;
  return messages.ball(row, row.batter, row.bowler, {
    runs, wickets, overs, run_rate: runRate(runs, legal), target,
    required_rate: requiredRate(target, runs, legal),
  });
}

async function replay(matchId, since) {
  // Read the page and its overflow flag from one snapshot. Older cycles no
  // longer have a target in matches, so use their final first-innings score.
  const { rows } = await pool.query(`
    SELECT b.*, batter.name AS batter, bowler.name AS bowler,
      CASE WHEN b.innings=2 THEN
        CASE WHEN b.cycle=m.cycle THEN m.target ELSE (
          SELECT score_after + 1 FROM balls
          WHERE match_id=b.match_id AND cycle=b.cycle AND innings=1
          ORDER BY seq DESC LIMIT 1
        ) END
      END AS target,
      EXISTS (SELECT 1 FROM balls WHERE match_id=$1 AND seq>$2 OFFSET 1000) AS more
    FROM balls b
    JOIN matches m ON m.id=b.match_id
    JOIN players batter ON batter.id=b.batter_id
    JOIN players bowler ON bowler.id=b.bowler_id
    WHERE b.match_id=$1 AND b.seq>$2 ORDER BY b.seq LIMIT 1000`, [matchId, since]);
  return rows;
}

async function subscribe(socket, url) {
  const params = new URL(url, 'http://localhost').searchParams;
  const input = subscription.safeParse(Object.fromEntries(params));
  if (!input.success || params.size !== 2) return socket.close(1008);
  const { matchId, since } = input.data;
  const match = await pool.query('SELECT 1 FROM matches WHERE id=$1', [matchId]);
  if (socket.readyState !== WebSocket.OPEN) return;
  if (!match.rowCount) return socket.close(1008);

  let cursor = since;
  let buffer = [];
  const pending = new Map();
  const afterBall = new Map();
  const send = message => socket.send(JSON.stringify(message));

  function deliver(message, afterSeq) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (buffer) {
      buffer.push([message, afterSeq]);
      return;
    }
    if (message.type !== 'ball') {
      if (afterSeq > cursor) {
        if (!afterBall.has(afterSeq)) afterBall.set(afterSeq, []);
        afterBall.get(afterSeq).push(message);
      } else send(message);
      return;
    }
    // Separate PostgreSQL connections can acknowledge commits out of order.
    if (message.seq <= cursor) return;
    pending.set(message.seq, message);
    while (pending.has(cursor + 1)) {
      cursor++;
      send(pending.get(cursor));
      pending.delete(cursor);
      for (const event of afterBall.get(cursor) ?? []) send(event);
      afterBall.delete(cursor);
    }
  }

  const room = rooms.get(matchId) ?? new Set();
  rooms.set(matchId, room);
  room.add(deliver);
  socket.once('close', () => {
    room.delete(deliver);
    if (!room.size) rooms.delete(matchId);
  });

  const rows = await replay(matchId, since);
  if (socket.readyState !== WebSocket.OPEN) return;
  for (const row of rows) {
    if (Number(row.seq) !== cursor + 1) {
      send(messages.error('replay_gap'));
      return socket.close(1011);
    }
    send(replayBall(row));
    cursor = Number(row.seq);
  }
  if (rows[0]?.more) {
    send(messages.replayTruncated(cursor));
    return socket.close(1000, 'Resume after paging via REST');
  }
  const queued = buffer;
  buffer = null;
  for (const [message, afterSeq] of queued) deliver(message, afterSeq);
}

export function attachHub(server, options = {}) {
  bus = options.bus ?? (process.env.REDIS_URL ? redisBus(process.env.REDIS_URL) : null);
  const allowed = origins();
  const hub = new WebSocketServer({
    server, path: '/ws',
    verifyClient: ({ origin, req }) => !origin || allowed.includes(origin) ||
      (process.env.NODE_ENV !== 'production' && origin === 'http://' + req.headers.host),
  });
  const awaitingPong = new Set();
  hub.on('connection', (socket, request) => {
    socket.on('error', () => socket.terminate());
    socket.on('pong', () => awaitingPong.delete(socket));
    socket.once('close', () => awaitingPong.delete(socket));
    subscribe(socket, request.url).catch(error => {
      console.error('WebSocket replay failed', error);
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(messages.error('replay_failed')));
        socket.close(1011);
      }
    });
  });
  const timer = setInterval(() => {
    for (const socket of hub.clients) {
      if (awaitingPong.has(socket)) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) {
        awaitingPong.add(socket);
        socket.ping();
      }
    }
  }, 15000);
  bus?.onMessage(({ matchId, message, afterSeq }) => deliverLocal(matchId, message, afterSeq));
  bus?.onReconnect(() => { for (const socket of hub.clients) socket.close(1012); });
  hub.once('close', () => {
    clearInterval(timer);
    bus?.close();
    bus = null;
  });
  return hub;
}
