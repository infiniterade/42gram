-- Disposable simulation only: isolated from the v2 and Indexer tables.
CREATE TABLE cawdbp_trial_generations_v3 (
  generation_id TEXT PRIMARY KEY NOT NULL,
  mode TEXT NOT NULL CHECK(mode='SIMULATED'),
  chain_id TEXT NOT NULL CHECK(chain_id='31337'),
  fingerprint TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  block_hash TEXT NOT NULL,
  expected_chunks INTEGER NOT NULL,
  expected_rows INTEGER NOT NULL,
  next_chunk INTEGER NOT NULL DEFAULT 0,
  written_rows INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('STAGING','ACTIVE','RETIRED'))
);
CREATE TABLE cawdbp_trial_active_v3 (
  id INTEGER PRIMARY KEY CHECK(id=1),
  generation_id TEXT NOT NULL REFERENCES cawdbp_trial_generations_v3(generation_id)
);
CREATE TABLE cawdbp_trial_chunks_v3 (
  generation_id TEXT NOT NULL REFERENCES cawdbp_trial_generations_v3(generation_id),
  chunk_number INTEGER NOT NULL,
  PRIMARY KEY(generation_id,chunk_number)
);
CREATE TABLE cawdbp_trial_posts_v3 (
  generation_id TEXT NOT NULL REFERENCES cawdbp_trial_generations_v3(generation_id),
  account_ref TEXT NOT NULL,
  post_id TEXT NOT NULL,
  deleted INTEGER NOT NULL CHECK(deleted IN (0,1)),
  data TEXT NOT NULL,
  PRIMARY KEY(generation_id,account_ref,post_id)
);
CREATE TABLE cawdbp_trial_commits_v3 (
  generation_id TEXT NOT NULL UNIQUE REFERENCES cawdbp_trial_generations_v3(generation_id)
);

