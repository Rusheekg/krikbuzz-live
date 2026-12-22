ALTER TABLE matches ADD COLUMN non_striker_id text REFERENCES players(id);

UPDATE matches
SET non_striker_id = batting_team_id || '-2'
WHERE id = 'demo';
