CREATE TABLE users (
  id uuid PRIMARY KEY,
  email text unique,
  name text,
  password_hash text,
  role text check (role in ('fan','admin')),
  created_at timestamptz
);

CREATE TABLE teams (
  id text PRIMARY KEY,
  name text
);

CREATE TABLE players (
  id text PRIMARY KEY,
  team_id text REFERENCES teams(id),
  name text,
  role text
);

CREATE TABLE matches (
  id text PRIMARY KEY,
  status text check (status in ('live','intermission')),
  cycle int not null,
  batting_team_id text REFERENCES teams(id),
  bowling_team_id text REFERENCES teams(id),
  innings int check (innings in (1,2)),
  over_no int,
  ball_in_over int,
  runs int,
  wickets int,
  legal_balls int,
  target int null,
  striker_id text REFERENCES players(id),
  bowler_id text REFERENCES players(id),
  next_seq bigint not null,
  updated_at timestamptz
);

CREATE TABLE balls (
  id bigserial PRIMARY KEY,
  match_id text REFERENCES matches(id),
  cycle int,
  seq bigint,
  innings int,
  over_no int,
  ball_in_over int,
  batter_id text REFERENCES players(id),
  bowler_id text REFERENCES players(id),
  batting_team_id text REFERENCES teams(id),
  batter_runs int,
  extra_type text null,
  extra_runs int,
  is_wicket bool,
  legal bool,
  score_after int,
  wickets_after int,
  overs_after text,
  commentary text null,
  commentary_source text null,
  created_at timestamptz,
  unique (match_id, seq)
);

CREATE TABLE predictions (
  id bigserial PRIMARY KEY,
  match_id text REFERENCES matches(id),
  cycle int,
  user_id uuid REFERENCES users(id),
  innings int,
  over_no int,
  bucket text check (bucket in ('0-5','6-10','11+')),
  status text check (status in ('open','locked','scored')),
  actual_runs int null,
  points int null,
  scored_at timestamptz null,
  created_at timestamptz,
  unique (match_id, cycle, user_id, innings, over_no)
);

CREATE TABLE chat_messages (
  id bigserial PRIMARY KEY,
  match_id text REFERENCES matches(id),
  user_id uuid REFERENCES users(id),
  text text,
  created_at timestamptz
);

CREATE TABLE ai_usage (
  day date PRIMARY KEY,
  llm_calls int
);

-- UNIQUE (match_id, seq) already indexes balls in replay order.
CREATE INDEX balls_over_idx ON balls (match_id, cycle, innings, over_no);
CREATE INDEX predictions_over_idx ON predictions (match_id, cycle, over_no);
CREATE INDEX predictions_leaderboard_idx ON predictions (match_id, cycle, user_id);
CREATE INDEX chat_messages_time_idx ON chat_messages (match_id, created_at);
