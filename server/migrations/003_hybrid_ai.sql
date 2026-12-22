ALTER TABLE balls ADD COLUMN commentary_model text;

-- Before this migration the single daily counter covered Gemma only.
ALTER TABLE ai_usage ADD COLUMN model text NOT NULL DEFAULT 'gemma-4-26b-a4b-it';
ALTER TABLE ai_usage ALTER COLUMN model DROP DEFAULT;
ALTER TABLE ai_usage DROP CONSTRAINT ai_usage_pkey;
ALTER TABLE ai_usage ADD PRIMARY KEY (day, model);
