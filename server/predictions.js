import { bucketOf, buckets, pointsFor } from './score.js';

export async function leaderboard(db, matchId) {
  const { rows } = await db.query(`
    SELECT u.name, coalesce(sum(p.points),0)::int AS points
    FROM predictions p JOIN users u ON u.id=p.user_id
    JOIN matches m ON m.id=p.match_id AND m.cycle=p.cycle
    WHERE m.id=$1 GROUP BY u.id ORDER BY points DESC, u.name`, [matchId]);
  return rows;
}

// Use the stored ball's position even when the match has advanced to the chase.
export async function scoreOver(client, ball, inningsEnded) {
  const over = [ball.match_id, ball.cycle, ball.innings, ball.over_no];
  const { rows: [{ runs }] } = await client.query(`
    SELECT sum(batter_runs + extra_runs)::int AS runs FROM balls
    WHERE match_id=$1 AND cycle=$2 AND innings=$3 AND over_no=$4`, over);
  const bucket = bucketOf(runs);
  const points = buckets.map(predicted => pointsFor(predicted, bucket));
  await client.query(`
    UPDATE predictions p
    SET status='scored', actual_runs=$5, points=award.points, scored_at=now()
    FROM unnest($6::text[], $7::int[]) AS award(bucket, points)
    WHERE p.match_id=$1 AND p.cycle=$2 AND p.innings=$3 AND p.over_no=$4
      AND p.status='locked' AND p.bucket=award.bucket`, [...over, runs, buckets, points]);

  if (inningsEnded) {
    await client.query(`
      UPDATE predictions SET status='scored', actual_runs=NULL, points=0, scored_at=now()
      WHERE match_id=$1 AND cycle=$2 AND innings=$3 AND over_no>$4 AND status='open'`, over);
  }
  return { runs, bucket, rows: await leaderboard(client, ball.match_id) };
}
